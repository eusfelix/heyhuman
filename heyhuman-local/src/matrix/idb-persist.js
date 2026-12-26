/**
 * Persistență pentru IndexedDB-ul în memorie (fake-indexeddb) folosit de
 * matrix-sdk-crypto-wasm în Node: store-ul criptografic al botului (chei de
 * device, sesiuni Olm/Megolm) scrie în `indexedDB`, care în Node nu există —
 * îl furnizează `fake-indexeddb`, dar acela ține totul doar în RAM.
 *
 * Aici facem snapshot-ul întregului IndexedDB într-un fișier (v8.serialize,
 * scriere atomică, permisiuni 0600) și îl restaurăm la pornire. Valorile
 * sensibile din store sunt deja criptate de wasm cu parola store-ului
 * (StoreCipher), deci fișierul nu conține chei în clar.
 */

import { serialize, deserialize } from 'node:v8';
import fs from 'node:fs';
import path from 'node:path';

const FORMAT = 1;

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

/** Snapshot al tuturor bazelor din `idb` (obiectul global indexedDB). */
export async function dumpIdb(idb, prefix = '') {
  const out = { format: FORMAT, databases: [] };
  const infos = typeof idb.databases === 'function' ? await idb.databases() : [];
  for (const info of infos) {
    if (!info?.name || !info.name.startsWith(prefix)) continue;
    const db = await new Promise((resolve, reject) => {
      const r = idb.open(info.name);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('blocked'));
    });
    try {
      const names = [...db.objectStoreNames];
      const entry = { name: info.name, version: db.version, stores: [] };
      if (names.length > 0) {
        const tx = db.transaction(names, 'readonly');
        for (const name of names) {
          const store = tx.objectStore(name);
          const meta = {
            name,
            keyPath: store.keyPath ?? null,
            autoIncrement: store.autoIncrement,
            indexes: [...store.indexNames].map((n) => {
              const ix = store.index(n);
              return { name: n, keyPath: ix.keyPath, unique: ix.unique, multiEntry: ix.multiEntry };
            }),
            records: [],
          };
          const keys = await req(store.getAllKeys());
          const values = await req(store.getAll());
          for (let i = 0; i < keys.length; i += 1) meta.records.push([keys[i], values[i]]);
          entry.stores.push(meta);
        }
      }
      out.databases.push(entry);
    } finally {
      db.close();
    }
  }
  return serialize(out);
}

/** Recreează bazele din snapshot (apelat ÎNAINTE ca wasm să deschidă store-ul). */
export async function restoreIdb(idb, buffer) {
  const snap = deserialize(buffer);
  if (snap && typeof snap.format === 'number' && snap.format > FORMAT) {
    const e = new Error('The saved Matrix keys were written by a newer HeyHuman version. Update HeyHuman again (the keys are kept untouched).');
    e.code = 'HH_NEWER_FORMAT';
    throw e;
  }
  if (!snap || snap.format !== FORMAT) throw new Error('Unsupported crypto store snapshot');
  for (const entry of snap.databases) {
    await new Promise((resolve, reject) => {
      const r = idb.open(entry.name, entry.version);
      r.onupgradeneeded = () => {
        const db = r.result;
        const tx = r.transaction;
        for (const s of entry.stores) {
          const opts = { autoIncrement: s.autoIncrement };
          if (s.keyPath !== null && s.keyPath !== undefined) opts.keyPath = s.keyPath;
          const store = db.createObjectStore(s.name, opts);
          for (const ix of s.indexes) {
            store.createIndex(ix.name, ix.keyPath, { unique: ix.unique, multiEntry: ix.multiEntry });
          }
          for (const [key, value] of s.records) {
            if (store.keyPath !== null) store.put(value);
            else store.put(value, key);
          }
        }
        tx.onerror = () => reject(tx.error);
      };
      r.onsuccess = () => {
        r.result.close();
        resolve();
      };
      r.onerror = () => reject(r.error);
    });
  }
}

/** Scriere atomică (tmp + rename) cu permisiuni restrictive. */
export function writeFileAtomic(file, data, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, mode); } catch { /* Windows */ }
}
