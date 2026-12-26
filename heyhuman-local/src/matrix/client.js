/**
 * Client Matrix minimal pentru HeyHuman (fără matrix-js-sdk): login cu parolă,
 * /sync, trimitere/primire de mesaje, reacții, media, camere DM + E2EE complet
 * (Olm/Megolm prin matrix-sdk-crypto-wasm), sesiune + chei persistate pe disc.
 *
 * Folosit identic de botul găzduit (bot/) și de varianta locală (heyhuman-local/).
 * Fișier comun — păstrează cele două copii identice (vezi scripts/sync-matrix.sh).
 *
 * Securitate:
 * - parola se folosește DOAR pentru m.login.password; pe disc ajunge numai
 *   sesiunea (access token + device id), în fișiere 0600;
 * - HTTPS obligatoriu spre homeserver (excepție loopback / allowHttp explicit);
 * - cheile de device sunt în store-ul wasm (criptat cu o parolă locală generată);
 * - același device la restart (nu se creează un device nou la fiecare pornire).
 */

import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { loadWasm } from './wasm.js';
import { dumpIdb, restoreIdb, writeFileAtomic } from './idb-persist.js';
import { buildTextContent, stripReplyFallback } from './format.js';
import { imageSize } from './media.js';

export class MatrixError extends Error {
  constructor(message, { status = 0, errcode = null, retryAfterMs = null, data = null } = {}) {
    super(message);
    this.data = data;
    this.name = 'MatrixError';
    this.status = status;
    this.errcode = errcode;
    this.retryAfterMs = retryAfterMs;
  }
}

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener?.('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });

function isLoopbackHost(host) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || (net.isIPv4(h) && h.startsWith('127.'));
}

function createMutex() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}

const enc = encodeURIComponent;

/** Normalizează „@bot:server" / „bot" → { localpart, server|null }. */
export function parseUserId(input) {
  const s = String(input ?? '').trim();
  const m = /^@?([^:\s]+)(?::(\S+))?$/.exec(s);
  if (!m) return null;
  return { localpart: m[1], server: m[2] ?? null, full: m[2] ? `@${m[1]}:${m[2]}` : null };
}

/**
 * Găsește URL-ul de bază al homeserverului: URL explicit, sau nume de server cu
 * descoperire prin /.well-known/matrix/client. HTTPS obligatoriu (excepție loopback).
 */
export async function resolveHomeserver(input, { fetchImpl = fetch, allowHttp = false } = {}) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new MatrixError('Homeserver is required.', { errcode: 'HH_NO_HOMESERVER' });

  const check = (base) => {
    const u = new URL(base);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (allowHttp || isLoopbackHost(u.hostname)))) {
      throw new MatrixError(
        'The homeserver must use https:// (plain http is only allowed for localhost).',
        { errcode: 'HH_INSECURE' }
      );
    }
    return u.toString().replace(/\/+$/, '');
  };
  const probe = async (base) => {
    try {
      const res = await fetchImpl(`${base}/_matrix/client/versions`, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) return false;
      const j = await res.json();
      return Array.isArray(j?.versions);
    } catch {
      return false;
    }
  };
  const wellKnown = async (origin) => {
    try {
      const res = await fetchImpl(`${origin}/.well-known/matrix/client`, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) return null;
      const j = await res.json();
      const b = j?.['m.homeserver']?.base_url;
      return typeof b === 'string' ? b : null;
    } catch {
      return null;
    }
  };

  const hasScheme = /^https?:\/\//i.test(raw);
  const origin = hasScheme ? raw.replace(/\/+$/, '') : `https://${raw.replace(/\/+$/, '')}`;
  if (hasScheme) check(origin); // refuză http:// înainte de orice cerere
  // 1) numele de server poate delega prin .well-known (cazul tipic: example.org → matrix.example.org)
  if (!hasScheme || !(await probe(origin))) {
    const delegated = await wellKnown(origin);
    if (delegated) {
      const base = check(delegated);
      if (await probe(base)) return base;
    }
  }
  const base = check(origin);
  if (await probe(base)) return base;
  throw new MatrixError(`Could not reach a Matrix homeserver at ${origin}.`, { errcode: 'HH_UNREACHABLE' });
}

/**
 * @param {object} opts
 * @param {string} opts.homeserver  URL sau nume de server
 * @param {string} opts.user        localpart sau @user:server
 * @param {string} [opts.password]  folosit doar pentru login (nu se persistă)
 * @param {string} opts.stateDir    director cu sesiunea + cheile (0700)
 * @param {object} [opts.logger]
 * @param {boolean} [opts.encryption=true]
 * @param {boolean} [opts.allowHttp=false]
 * @param {string} [opts.storeKey]  parola store-ului criptografic (altfel generată în stateDir)
 */
export function createMatrixClient(opts) {
  const {
    homeserver, user, password = null, stateDir, logger = console, encryption = true,
    allowHttp = false, storeKey = null, storeName = 'heyhuman-crypto', deviceDisplayName = 'HeyHuman', fetchImpl = fetch,
    syncTimeoutMs = 30000, maxEventAgeMs = 10 * 60 * 1000, displayName = null, resetCrossSigning = false, autoCrossSigning = true,
  } = opts;

  const events = new EventEmitter();
  events.setMaxListeners(50);
  const lock = createMutex();
  const roomLocks = new Map();

  let session = null; // { homeserverInput, userInput, baseUrl, userId, deviceId, accessToken }
  let status = 'stopped'; // stopped | starting | running | error | needs_password
  let lastError = null;
  let abort = null;
  let loopPromise = null;
  let nextBatch = null;
  let dmMap = {};
  const rooms = new Map();
  const seen = [];
  const seenSet = new Set();
  let txnCounter = 0;
  let wasm = null;
  let machine = null;
  let storeHandle = null;
  let idbDirty = false;
  let saveTimer = null;
  let idbTimer = null;
  let crossSigning = { state: encryption ? 'unknown' : 'off', deviceTrusted: false };
  let pending = []; // evenimente nedecriptate încă
  const undecryptNotified = new Map();

  const f = {
    session: () => path.join(stateDir, 'session.json'),
    sync: () => path.join(stateDir, 'sync.json'),
    idb: () => path.join(stateDir, 'crypto.idb'),
    key: () => path.join(stateDir, 'store.key'),
  };

  function setStatus(s, err = null) {
    if (status === s && lastError === err) return;
    status = s;
    lastError = err;
    events.emit('status', { status, error: err });
  }

  // ── fișiere de stare ─────────────────────────────────────────────────────
  function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  }
  function writeJson(file, obj) { writeFileAtomic(file, JSON.stringify(obj), 0o600); }

  function saveSyncState() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const r = {};
    for (const [id, room] of rooms) {
      r[id] = {
        name: room.name, alias: room.alias, encrypted: room.encrypted, enc: room.enc,
        history: room.history, members: Object.fromEntries(room.members), directInvite: room.directInvite,
        inviter: room.inviter,
      };
    }
    try { writeJson(f.sync(), { v: 1, userId: session?.userId, nextBatch, rooms: r, dm: dmMap, seen: seen.slice(-500) }); }
    catch (err) { logger.warn?.('Matrix: nu am putut salva starea sync:', err.message); }
  }
  function scheduleSave() {
    if (!saveTimer) saveTimer = setTimeout(saveSyncState, 1500);
    saveTimer.unref?.();
  }

  async function flushCrypto() {
    clearTimeout(idbTimer);
    idbTimer = null;
    if (!idbDirty || !machine) return;
    idbDirty = false;
    try {
      writeFileAtomic(f.idb(), await dumpIdb(globalThis.indexedDB, storeName), 0o600);
    } catch (err) {
      idbDirty = true;
      logger.warn?.('Matrix: nu am putut salva cheile criptografice:', err.message);
    }
  }
  function markCryptoDirty() {
    idbDirty = true;
    if (!idbTimer) idbTimer = setTimeout(() => { flushCrypto(); }, 1000);
    idbTimer.unref?.();
  }

  // ── HTTP ─────────────────────────────────────────────────────────────────
  async function api(method, apiPath, { body, query, auth = true, signal, timeoutMs = 60000, raw = false, headers = {}, retries = 3 } = {}) {
    const url = new URL(`${session.baseUrl}${apiPath}`);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const h = { ...headers };
    if (auth) h.Authorization = `Bearer ${session.accessToken}`;
    let payload;
    if (body !== undefined) {
      if (raw) payload = body;
      else { payload = typeof body === 'string' ? body : JSON.stringify(body); h['Content-Type'] = h['Content-Type'] ?? 'application/json'; }
    }
    for (let attempt = 0; ; attempt += 1) {
      const res = await fetchImpl(url, {
        method, headers: h, body: payload,
        signal: signal ?? AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (res.ok) return text;
      let j = null;
      try { j = JSON.parse(text); } catch { /* corp non-JSON */ }
      const err = new MatrixError(j?.error ?? `HTTP ${res.status}`, {
        status: res.status, errcode: j?.errcode ?? null, retryAfterMs: j?.retry_after_ms ?? null, data: j,
      });
      if (res.status === 429 && attempt < retries) {
        await sleep(Math.min(err.retryAfterMs ?? 1000, 20000) + 50, signal);
        continue;
      }
      throw err;
    }
  }
  const json = async (method, p, o) => JSON.parse((await api(method, p, o)) || '{}');

  // ── login / sesiune ──────────────────────────────────────────────────────
  async function login(baseUrl, previousDeviceId = null) {
    if (!password) {
      throw new MatrixError('A password is required to sign in.', { errcode: 'HH_NO_PASSWORD' });
    }
    const flowsRes = await fetchImpl(`${baseUrl}/_matrix/client/v3/login`, { signal: AbortSignal.timeout(15000) });
    const flows = (await flowsRes.json().catch(() => ({})))?.flows ?? [];
    if (flows.length > 0 && !flows.some((x) => x.type === 'm.login.password')) {
      throw new MatrixError(
        'This homeserver does not allow password login (SSO only). Create a dedicated bot account with a password.',
        { errcode: 'HH_NO_PASSWORD_LOGIN' }
      );
    }
    const p = parseUserId(user);
    if (!p) throw new MatrixError('Invalid Matrix user.', { errcode: 'HH_BAD_USER' });
    const body = {
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: p.full ?? p.localpart },
      password,
      initial_device_display_name: deviceDisplayName,
    };
    if (previousDeviceId) body.device_id = previousDeviceId;
    for (let attempt = 0; ; attempt += 1) {
      const res = await fetchImpl(`${baseUrl}/_matrix/client/v3/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.access_token) return j;
      if (res.status === 429 && attempt < 3) { await sleep(Math.min(j.retry_after_ms ?? 1000, 15000)); continue; }
      const msg = j.errcode === 'M_FORBIDDEN' ? 'Wrong username or password.' : (j.error ?? `Login failed (HTTP ${res.status}).`);
      throw new MatrixError(msg, { status: res.status, errcode: j.errcode ?? null });
    }
  }

  async function ensureSession() {
    const saved = readJson(f.session());
    if (saved && typeof saved.v === 'number' && saved.v > 1) {
      throw new MatrixError('The saved Matrix login was written by a newer HeyHuman version. Update HeyHuman again (nothing was deleted).', { errcode: 'HH_NEWER_FORMAT' });
    }
    const sameConfig = saved && saved.homeserverInput === homeserver && saved.userInput === user && saved.accessToken;
    if (sameConfig) {
      session = { v: 1, ...saved };
      try {
        const me = await json('GET', '/_matrix/client/v3/account/whoami');
        if (me.user_id === session.userId) {
          if (me.device_id && me.device_id !== session.deviceId) session.deviceId = me.device_id;
          return;
        }
      } catch (err) {
        if (err.status !== 401 && err.status !== 403) throw err; // rețea etc. → eroare, nu relogin
      }
      // token expirat/revocat
      if (!password) {
        setStatus('needs_password', 'The Matrix session expired. Enter the password again.');
        throw new MatrixError('The Matrix session expired. Enter the password again.', { errcode: 'HH_SESSION_EXPIRED' });
      }
      logger.info?.('Matrix: sesiunea a expirat, mă autentific din nou (același device).');
      const base = session.baseUrl;
      const j = await login(base, session.deviceId);
      session = { ...session, accessToken: j.access_token, userId: j.user_id, deviceId: j.device_id };
      writeJson(f.session(), session);
      return;
    }
    // configurare nouă / prima pornire: altă identitate ⇒ stare criptografică nouă.
    // Întâi ne autentificăm; abia după un login reușit mutăm starea veche deoparte (ca .old), ca o parolă
    // greșită la schimbarea contului să nu strice sesiunea care funcționa.
    const baseUrl = await resolveHomeserver(homeserver, { fetchImpl, allowHttp });
    const j = await login(baseUrl);
    for (const file of [f.session(), f.sync(), f.idb()]) {
      try { if (fs.existsSync(file)) fs.renameSync(file, `${file}.old`); } catch { /* ok */ }
    }
    session = {
      homeserverInput: homeserver, userInput: user, baseUrl,
      userId: j.user_id, deviceId: j.device_id, accessToken: j.access_token,
    };
    session.v = 1;
    writeJson(f.session(), session);
  }

  // ── cripto ───────────────────────────────────────────────────────────────
  function storePassphrase() {
    if (storeKey) return storeKey;
    try { return fs.readFileSync(f.key(), 'utf8').trim(); } catch { /* generăm */ }
    const k = crypto.randomBytes(32).toString('hex');
    writeFileAtomic(f.key(), k, 0o600);
    return k;
  }

  async function initCrypto() {
    wasm = await loadWasm();
    await import('fake-indexeddb/auto');
    const pass = storePassphrase();
    const open = async () => {
      storeHandle = await wasm.StoreHandle.open(storeName, pass);
      machine = await wasm.OlmMachine.initFromStore(
        new wasm.UserId(session.userId), new wasm.DeviceId(session.deviceId), storeHandle
      );
    };
    if (fs.existsSync(f.idb())) {
      try { await restoreIdb(globalThis.indexedDB, fs.readFileSync(f.idb())); }
      catch (err) {
        // Format mai nou (după un rollback): NU atingem cheile, oprim cu mesaj clar.
        if (err.code === 'HH_NEWER_FORMAT') throw new MatrixError(err.message, { errcode: 'HH_NEWER_FORMAT' });
        // Altfel: păstrăm fișierul ca .corrupt (nu-l ștergem) și pornim curat.
        logger.warn?.('Matrix: store criptografic ilizibil, îl pun deoparte și refac:', err.message);
        try { fs.renameSync(f.idb(), `${f.idb()}.corrupt-${Date.now()}`); } catch { /* ok */ }
      }
    }
    try {
      await open();
    } catch (err) {
      // Store creat pentru alt user/device: pornim curat (device nou).
      logger.warn?.('Matrix: store-ul criptografic nu corespunde sesiunii, îl refac:', err.message ?? err);
      await new Promise((resolve) => {
        const r = globalThis.indexedDB.deleteDatabase(`${storeName}::matrix-sdk-crypto`);
        r.onsuccess = r.onerror = r.onblocked = () => resolve();
      });
      fs.rmSync(f.idb(), { force: true });
      await open();
    }
    markCryptoDirty();
  }

  async function sendCryptoRequest(r) {
    const T = wasm.RequestType;
    let p; let method = 'POST'; let body = r.body;
    switch (r.type) {
      case T.KeysUpload: p = '/_matrix/client/v3/keys/upload'; break;
      case T.KeysQuery: p = '/_matrix/client/v3/keys/query'; break;
      case T.KeysClaim: p = '/_matrix/client/v3/keys/claim'; break;
      case T.SignatureUpload: p = '/_matrix/client/v3/keys/signatures/upload'; break;
      case T.ToDevice:
        method = 'PUT';
        p = `/_matrix/client/v3/sendToDevice/${enc(r.event_type)}/${enc(r.txn_id)}`;
        break;
      case T.RoomMessage: // verificare interactivă în cameră (evenimentele de verificare nu se criptează)
        method = 'PUT';
        p = `/_matrix/client/v3/rooms/${enc(r.room_id)}/send/${enc(r.event_type)}/${enc(r.txn_id)}`;
        break;
      default: return false; // KeysBackup: nefolosit de bot
    }
    const text = await api(method, p, { body });
    await machine.markRequestAsSent(r.id, r.type, text);
    return true;
  }

  async function pumpOutgoing() {
    const done = new Set();
    for (let round = 0; round < 4; round += 1) {
      const reqs = (await machine.outgoingRequests()).filter((r) => !done.has(r.id));
      if (reqs.length === 0) break;
      for (const r of reqs) {
        done.add(r.id);
        try { await sendCryptoRequest(r); } catch (err) { logger.warn?.(`Matrix: cerere cripto eșuată (${err.message}).`); }
      }
    }
    markCryptoDirty();
  }


  // ── cross-signing (device „verificat" fără pași pentru om) ────────────────
  // Stări: ok | needs_password | foreign (contul are deja o identitate pe care nu o deținem; nu o resetăm fără acord)
  //        | error | off | unknown
  function setCrossSigning(state, extra = {}) {
    crossSigning = { state, deviceTrusted: false, ...extra };
    events.emit('crosssigning', crossSigning);
  }

  /** Încarcă cheile de semnare cu autentificare interactivă (parola) doar dacă serverul o cere. */
  async function uploadSigningKeys(bodyText) {
    const body = JSON.parse(bodyText);
    const url = '/_matrix/client/v3/keys/device_signing/upload';
    try { await api('POST', url, { body }); return; } catch (err) {
      if (err.status !== 401 || !err.data?.session) throw err;
      if (!password) throw new MatrixError('Password needed to finish encryption setup.', { errcode: 'HH_NEEDS_PASSWORD', status: 401 });
      if (!(err.data.flows ?? []).some((fl) => (fl.stages ?? []).every((st) => st === 'm.login.password'))) {
        throw new MatrixError('This account needs an extra login step that HeyHuman cannot do.', { errcode: 'HH_UIA_UNSUPPORTED' });
      }
      const p = parseUserId(user);
      body.auth = { type: 'm.login.password', identifier: { type: 'm.id.user', user: session.userId ?? p?.full }, password, session: err.data.session };
      await api('POST', url, { body });
    }
  }

  async function refreshCrossSigningState() {
    const dev = await machine.getDevice(new wasm.UserId(session.userId), new wasm.DeviceId(session.deviceId));
    const st = await machine.crossSigningStatus();
    const trusted = Boolean(dev?.isCrossSigningTrusted());
    crossSigning = { state: crossSigning.state, deviceTrusted: trusted, hasKeys: Boolean(st.hasMaster && st.hasSelfSigning) };
    return { dev, st, trusted };
  }

  /**
   * Creează (prima oară) identitatea cross-signing a botului și își semnează singur device-ul, ca Element să nu mai
   * arate „neverificat". Nu resetează niciodată o identitate existentă fără `reset: true` (acordul explicit al omului).
   */
  async function ensureCrossSigning({ reset = false } = {}) {
    if (!machine || !encryption) return crossSigning;
    try {
      await lock(async () => {
        const ownId = () => new wasm.UserId(session.userId); // obiectele wasm se consumă la folosire
        await machine.updateTrackedUsers([ownId()]);
        await pumpOutgoing();
        let { dev, st, trusted } = await refreshCrossSigningState();
        const identity = await machine.getIdentity(ownId());
        const haveLocal = st.hasMaster && st.hasSelfSigning;
        if (reset && !haveLocal) { // acordul se consumă: odată ce deținem cheile, nu mai resetăm la fiecare pornire
          const r = await machine.resetCrossSigning();
          await uploadSigningKeys(r.uploadSigningKeysRequest.body);
          const sigs = await r.commit();
          await api('POST', '/_matrix/client/v3/keys/signatures/upload', { body: sigs.body });
          await pumpOutgoing();
        } else if (haveLocal) {
          if (!trusted && dev) {
            const sig = await dev.verify();
            await api('POST', '/_matrix/client/v3/keys/signatures/upload', { body: sig.body });
            await pumpOutgoing();
          }
        } else if (identity) {
          setCrossSigning('foreign');
          return;
        } else {
          const b = await machine.bootstrapCrossSigning(false);
          if (b.uploadKeysRequest) await sendCryptoRequest(b.uploadKeysRequest);
          await uploadSigningKeys(b.uploadSigningKeysRequest.body);
          await api('POST', '/_matrix/client/v3/keys/signatures/upload', { body: b.uploadSignaturesRequest.body });
          await pumpOutgoing();
        }
        markCryptoDirty();
        // marchează propriul user schimbat, ca să recitim cheile cross-signing de pe server
        await machine.receiveSyncChanges('[]', new wasm.DeviceLists([ownId()], []), new Map(), undefined);
        await pumpOutgoing();
        const after = await refreshCrossSigningState();
        setCrossSigning(after.trusted ? 'ok' : 'error', { deviceTrusted: after.trusted, hasKeys: after.st.hasMaster });
      });
    } catch (err) {
      if (err.errcode === 'HH_NEEDS_PASSWORD') setCrossSigning('needs_password');
      else {
        logger.warn?.(`Matrix: nu am putut configura verificarea cross-signing (${err.message}).`);
        setCrossSigning('error', { error: err.message });
      }
    }
    return crossSigning;
  }

  // ── verificare interactivă (SAS / emoji), opțională ──────────────────────
  // Pornită de om din Element. Clientul doar expune starea; aplicația decide dacă acceptă și cine confirmă.
  // Stări: requested → ready → sas (emoji de comparat) → done | cancelled.
  const verifTracked = new Map(); // flowId -> { userId, roomId, state, emojis, reason }
  const verifSasAccepted = new Set();

  function verifInfo(flowId) {
    const v = verifTracked.get(flowId);
    return v ? { flowId, userId: v.userId, roomId: v.roomId, state: v.state, emojis: v.emojis, reason: v.reason ?? null, at: v.at ?? 0 } : null;
  }

  async function sendOutgoingVerification(out) {
    if (!out) return;
    await lock(async () => { await sendCryptoRequest(out); });
  }

  async function refreshVerification(userId, flowId) {
    const req = machine.getVerificationRequest(new wasm.UserId(userId), flowId);
    if (!req) return;
    const v = verifTracked.get(flowId) ?? { userId, roomId: req.roomId?.toString?.() ?? null, state: 'requested', emojis: null };
    let state = v.state; let emojis = v.emojis; let reason = v.reason ?? null;
    const phase = req.phase();
    const P = wasm.VerificationRequestPhase;
    if (req.isCancelled()) { state = 'cancelled'; reason = req.cancelInfo?.reason ?? reason; }
    else if (req.isDone()) state = 'done';
    else if (phase === P.Requested) state = 'requested';
    else if (phase === P.Ready) {
      state = 'ready';
      if (req.weStarted() && !verifSasAccepted.has(`start:${flowId}`) && (req.theirSupportedMethods ?? []).length > 0) {
        verifSasAccepted.add(`start:${flowId}`); // cine a cerut verificarea pornește și SAS-ul după „ready"
        const started = await req.startSas();
        if (started) await sendOutgoingVerification(started[1]);
      }
    }
    else if (phase === P.Transitioned) {
      const sas = req.getVerification();
      if (sas && typeof sas.emoji === 'function') {
        if (sas.isCancelled()) { state = 'cancelled'; reason = sas.cancelInfo()?.reason ?? reason; }
        else if (sas.isDone()) state = 'done';
        else {
          if (!sas.hasBeenAccepted() && !sas.weStarted() && !verifSasAccepted.has(flowId)) {
            verifSasAccepted.add(flowId);
            await sendOutgoingVerification(sas.accept());
          }
          if (sas.canBePresented()) {
            const e = sas.emoji();
            if (e) { state = 'sas'; emojis = e.map((x) => ({ symbol: x.symbol, description: x.description })); }
          }
        }
      }
    }
    const changed = !verifTracked.has(flowId) || v.state !== state || v.reason !== reason || JSON.stringify(v.emojis) !== JSON.stringify(emojis);
    verifTracked.set(flowId, { ...v, state, emojis, reason, at: changed ? Date.now() : (v.at ?? Date.now()) });
    if (changed) events.emit('verification', verifInfo(flowId));
  }

  /** Alimentează cripto cu un eveniment de verificare (în cameră) și urmărește cererea. */
  async function feedVerificationEvent(roomId, ev) {
    if (!machine) return;
    try {
      await lock(async () => {
        await machine.receiveVerificationEvent(JSON.stringify({ ...ev, room_id: roomId }), new wasm.RoomId(roomId));
        await pumpOutgoing();
      });
      const other = ev.sender;
      for (const req of machine.getVerificationRequests(new wasm.UserId(other))) {
        const flowId = req.flowId;
        if (!verifTracked.has(flowId) || !['done', 'cancelled'].includes(verifTracked.get(flowId).state)) {
          if (!verifTracked.has(flowId)) {
            verifTracked.set(flowId, { userId: other, roomId, state: 'new', emojis: null });
            const cb = async () => { try { await refreshVerification(other, flowId); } catch (e) { logger.warn?.(`Matrix: verificare: ${e.message}`); } };
            req.registerChangesCallback(cb);
          }
          await refreshVerification(other, flowId);
        }
      }
    } catch (err) {
      logger.warn?.(`Matrix: eveniment de verificare ignorat (${err.message ?? err}).`);
    }
  }

  const isVerificationEvent = (ev) => typeof ev?.type === 'string'
    && (ev.type.startsWith('m.key.verification.') || (ev.type === 'm.room.message' && ev.content?.msgtype === 'm.key.verification.request'));

  const verification = {
    list: () => [...verifTracked.keys()].map(verifInfo),
    get: verifInfo,
    async accept(flowId) {
      const v = verifTracked.get(flowId);
      if (!v) return false;
      const req = machine.getVerificationRequest(new wasm.UserId(v.userId), flowId);
      if (!req) return false;
      await sendOutgoingVerification(req.acceptWithMethods([wasm.VerificationMethod.SasV1])); // doar emoji (fără QR)
      await refreshVerification(v.userId, flowId);
      return true;
    },
    /** Refuz sau „emoji-urile nu se potrivesc". */
    async cancel(flowId) {
      const v = verifTracked.get(flowId);
      if (!v) return false;
      const req = machine.getVerificationRequest(new wasm.UserId(v.userId), flowId);
      if (!req) return false;
      await sendOutgoingVerification(req.cancel());
      await refreshVerification(v.userId, flowId);
      return true;
    },
    /** Omul a comparat emoji-urile și se potrivesc. */
    async confirm(flowId) {
      const v = verifTracked.get(flowId);
      if (!v) return false;
      const req = machine.getVerificationRequest(new wasm.UserId(v.userId), flowId);
      const sas = req?.getVerification();
      if (!sas || typeof sas.confirm !== 'function') return false;
      for (const out of await sas.confirm()) await sendOutgoingVerification(out);
      await lock(() => pumpOutgoing());
      await refreshVerification(v.userId, flowId);
      return true;
    },
    /** Pornește noi o verificare (în camera dată) — folosit în teste și de uneltele viitoare. */
    async request(userId, roomId) {
      await machine.updateTrackedUsers([new wasm.UserId(userId)]);
      await lock(() => pumpOutgoing());
      const identity = await machine.getIdentity(new wasm.UserId(userId));
      if (!identity) throw new MatrixError('Unknown user identity.', { errcode: 'HH_NO_IDENTITY' });
      const methods = [wasm.VerificationMethod.SasV1];
      const content = JSON.parse(identity.verificationRequestContent(methods));
      const eventId = await sendEvent(roomId, 'm.room.message', content);
      const req = identity.requestVerification(new wasm.RoomId(roomId), new wasm.EventId(eventId), methods);
      const flowId = req.flowId;
      verifTracked.set(flowId, { userId, roomId, state: 'new', emojis: null });
      req.registerChangesCallback(async () => { try { await refreshVerification(userId, flowId); } catch { /* ok */ } });
      await refreshVerification(userId, flowId);
      return flowId;
    },
  };

  function memberList(room, states = ['join', 'invite']) {
    return [...room.members].filter(([, m]) => states.includes(m)).map(([u]) => u);
  }

  async function trackRoomUsers(room) {
    if (!machine || !room.encrypted) return;
    const users = memberList(room).map((u) => new wasm.UserId(u));
    if (users.length > 0) await machine.updateTrackedUsers(users);
  }

  async function encryptContent(roomId, type, content) {
    const room = rooms.get(roomId);
    if (!machine) throw new MatrixError('This room is encrypted but encryption is not available.', { errcode: 'HH_NO_CRYPTO' });
    return lock(async () => {
      // Obiectele wasm sunt „mutate" la fiecare apel: creăm o listă nouă de fiecare dată.
      const users = () => memberList(room).map((u) => new wasm.UserId(u));
      await machine.updateTrackedUsers(users());
      await pumpOutgoing();
      const claim = await machine.getMissingSessions(users());
      if (claim) {
        try {
          const text = await api('POST', '/_matrix/client/v3/keys/claim', { body: claim.body });
          await machine.markRequestAsSent(claim.id, claim.type, text);
        } catch (err) { logger.warn?.(`Matrix: keys/claim eșuat (${err.message}).`); }
      }
      const settings = new wasm.EncryptionSettings();
      if (room.enc?.rotationMs) settings.rotationPeriod = BigInt(room.enc.rotationMs);
      if (room.enc?.rotationMsgs) settings.rotationPeriodMessages = BigInt(room.enc.rotationMsgs);
      if (room.history && wasm.HistoryVisibility) {
        const hv = { invited: wasm.HistoryVisibility.Invited, joined: wasm.HistoryVisibility.Joined, shared: wasm.HistoryVisibility.Shared, world_readable: wasm.HistoryVisibility.WorldReadable }[room.history];
        if (hv !== undefined) settings.historyVisibility = hv;
      }
      const shares = await machine.shareRoomKey(new wasm.RoomId(roomId), users(), settings);
      for (const s of shares) {
        try {
          const text = await api('PUT', `/_matrix/client/v3/sendToDevice/${enc(s.event_type)}/${enc(s.txn_id)}`, { body: s.body });
          await machine.markRequestAsSent(s.id, s.type, text);
        } catch (err) { logger.warn?.(`Matrix: partajarea cheii camerei a eșuat (${err.message}).`); }
      }
      const out = JSON.parse(await machine.encryptRoomEvent(new wasm.RoomId(roomId), type, JSON.stringify(content)));
      if (content['m.relates_to']) out['m.relates_to'] = content['m.relates_to'];
      markCryptoDirty();
      return out;
    });
  }

  async function decryptEvent(roomId, event) {
    const settings = new wasm.DecryptionSettings(wasm.TrustRequirement.Untrusted);
    const dec = await machine.decryptRoomEvent(JSON.stringify(event), new wasm.RoomId(roomId), settings);
    const inner = JSON.parse(dec.event);
    markCryptoDirty();
    return { ...event, type: inner.type, content: inner.content };
  }

  // ── stare camere ─────────────────────────────────────────────────────────
  function getOrCreateRoom(roomId) {
    let room = rooms.get(roomId);
    if (!room) {
      room = { id: roomId, name: null, alias: null, encrypted: false, enc: null, history: null, members: new Map(), directInvite: false, inviter: null };
      rooms.set(roomId, room);
    }
    return room;
  }

  function applyState(room, ev) {
    const c = ev.content ?? {};
    switch (ev.type) {
      case 'm.room.member':
        if (ev.state_key) {
          room.members.set(ev.state_key, c.membership ?? 'leave');
          if (ev.state_key === session.userId && c.membership === 'invite') {
            room.directInvite = c.is_direct === true;
            room.inviter = ev.sender;
          }
        }
        break;
      case 'm.room.encryption':
        if (c.algorithm === 'm.megolm.v1.aes-sha2') {
          room.encrypted = true;
          room.enc = { rotationMs: c.rotation_period_ms ?? null, rotationMsgs: c.rotation_period_msgs ?? null };
        }
        break;
      case 'm.room.name': room.name = c.name || null; break;
      case 'm.room.canonical_alias': room.alias = c.alias || null; break;
      case 'm.room.history_visibility': room.history = c.history_visibility ?? null; break;
      default: break;
    }
  }

  function roomInfo(roomId) {
    const room = rooms.get(roomId);
    if (!room) return null;
    const joined = memberList(room, ['join']);
    const invited = memberList(room, ['invite']);
    const others = [...joined, ...invited].filter((u) => u !== session.userId);
    return {
      id: roomId,
      name: room.name ?? room.alias ?? null,
      encrypted: room.encrypted,
      joined, invited, others,
      direct: joined.length + invited.length <= 2,
    };
  }

  // ── procesarea sync-ului ─────────────────────────────────────────────────
  function remember(eventId) {
    if (!eventId) return false;
    if (seenSet.has(eventId)) return true;
    seenSet.add(eventId);
    seen.push(eventId);
    if (seen.length > 1000) seenSet.delete(seen.shift());
    return false;
  }

  function normalize(roomId, ev, decrypted) {
    const c = ev.content ?? {};
    const rel = c['m.relates_to'] ?? {};
    if (ev.type === 'm.reaction') {
      if (rel.rel_type !== 'm.annotation' || !rel.event_id) return null;
      return { kind: 'reaction', roomId, eventId: ev.event_id, targetEventId: rel.event_id, key: rel.key ?? '', sender: ev.sender, ts: ev.origin_server_ts };
    }
    if (ev.type !== 'm.room.message') return null;
    if (rel.rel_type === 'm.replace') return null; // editări: ignorate
    if (c.msgtype === 'm.notice') return null; // convenția boturilor Matrix: nu răspundem la notice-uri
    const type = c.msgtype ?? '';
    const isMedia = ['m.image', 'm.file', 'm.video', 'm.audio'].includes(type);
    let text = null;
    if (!isMedia) {
      text = typeof c.body === 'string' ? c.body : null;
      if (rel['m.in_reply_to'] && text) text = stripReplyFallback(text);
    } else if (typeof c.filename === 'string' && typeof c.body === 'string' && c.body !== c.filename) {
      text = c.body; // MSC2530: body = descriere când `filename` e separat
    }
    return {
      kind: 'message', roomId, eventId: ev.event_id, sender: ev.sender, ts: ev.origin_server_ts,
      msgtype: type, text,
      contentType: type === 'm.text' || type === 'm.emote' ? 'text' : type === 'm.image' ? 'photo' : isMedia ? 'document' : 'other',
      replyToEventId: rel['m.in_reply_to']?.event_id ?? null,
      encrypted: decrypted,
    };
  }

  async function dispatch(roomId, ev, decrypted, initial) {
    if (ev.sender === session.userId) return;
    if (remember(ev.event_id)) return;
    if (initial) return;
    if (Date.now() - (ev.origin_server_ts ?? Date.now()) > maxEventAgeMs) return;
    const n = normalize(roomId, ev, decrypted);
    if (!n) return;
    try {
      const info = roomInfo(roomId);
      // Listenerii async sunt așteptați pe rând: păstrăm ordinea comenzilor/mesajelor.
      for (const l of events.listeners(n.kind)) await l(n, info);
    } catch (err) {
      logger.warn?.(`Matrix: handler ${n.kind} a aruncat: ${err.message}`);
    }
  }

  async function handleTimelineEvent(roomId, ev, initial) {
    if (ev.state_key !== undefined) {
      const room = getOrCreateRoom(roomId);
      const wasEncrypted = room.encrypted;
      applyState(room, ev);
      if (room.encrypted && (ev.type === 'm.room.member' || !wasEncrypted)) await trackRoomUsers(room);
      return;
    }
    if (isVerificationEvent(ev)) { await feedVerificationEvent(roomId, ev); if (!ev.event_id || ev.sender !== session.userId) { remember(ev.event_id); return; } }
    if (ev.sender === session.userId) { remember(ev.event_id); return; }
    if (ev.type === 'm.room.encrypted') {
      if (!machine) return;
      try {
        const d = await decryptEvent(roomId, ev);
        if (isVerificationEvent(d)) { await feedVerificationEvent(roomId, d); remember(ev.event_id); return; }
        await dispatch(roomId, d, true, initial);
      } catch (err) {
        if (!initial && Date.now() - (ev.origin_server_ts ?? 0) < maxEventAgeMs) {
          pending.push({ roomId, ev, since: Date.now(), reason: err.message ?? String(err) });
        }
      }
      return;
    }
    await dispatch(roomId, ev, false, initial);
  }

  async function retryPending() {
    if (pending.length === 0 || !machine) return;
    const keep = [];
    for (const p of pending) {
      try {
        const d = await decryptEvent(p.roomId, p.ev);
        await dispatch(p.roomId, d, true, false);
      } catch {
        if (Date.now() - p.since < 45000) keep.push(p);
        else if (!remember(`undec:${p.ev.event_id}`)) {
          const last = undecryptNotified.get(p.roomId) ?? 0;
          if (Date.now() - last > 10 * 60 * 1000) {
            undecryptNotified.set(p.roomId, Date.now());
            events.emit('undecryptable', { roomId: p.roomId, eventId: p.ev.event_id, sender: p.ev.sender });
          }
        }
      }
    }
    pending = keep.slice(-200);
  }

  async function processSync(resp) {
    const initial = nextBatch === null;
    // 1) cripto: to-device, device lists, contoare de chei
    if (machine) {
      await lock(async () => {
        const dl = resp.device_lists ?? {};
        const lists = new wasm.DeviceLists(
          (dl.changed ?? []).map((u) => new wasm.UserId(u)), (dl.left ?? []).map((u) => new wasm.UserId(u))
        );
        const otk = new Map(Object.entries(resp.device_one_time_keys_count ?? {}));
        const fallback = resp.device_unused_fallback_key_types ? new Set(resp.device_unused_fallback_key_types) : undefined;
        await machine.receiveSyncChanges(JSON.stringify(resp.to_device?.events ?? []), lists, otk, fallback);
        await pumpOutgoing();
      });
    }
    // 2) account data (m.direct)
    for (const ev of resp.account_data?.events ?? []) if (ev.type === 'm.direct') dmMap = ev.content ?? {};
    // 3) camere
    const rj = resp.rooms ?? {};
    for (const [roomId, data] of Object.entries(rj.invite ?? {})) {
      const room = getOrCreateRoom(roomId);
      for (const ev of data.invite_state?.events ?? []) applyState(room, ev);
      for (const l of events.listeners('invite')) { try { await l({ roomId, inviter: room.inviter, direct: room.directInvite, name: room.name ?? room.alias ?? null }); } catch (e) { logger.warn?.(`Matrix: handler invite: ${e.message}`); } }
      if (room.members.get(session.userId) === 'invite') rooms.delete(roomId); // nerăspuns: nu îl ținem în stare
    }
    for (const [roomId, data] of Object.entries(rj.join ?? {})) {
      const room = getOrCreateRoom(roomId);
      for (const ev of data.state?.events ?? []) applyState(room, ev);
      if (room.encrypted) await trackRoomUsers(room);
      let membershipChanged = false;
      for (const ev of data.timeline?.events ?? []) {
        if (!ev.event_id && ev.state_key === undefined) continue;
        // „Abandonat" = cineva ALTCINEVA a plecat și n-a rămas nimeni (nu și camera DM abia creată de noi,
        // în care invitatul n-a intrat încă).
        if (ev.type === 'm.room.member' && ev.state_key !== session.userId && ['leave', 'ban'].includes(ev.content?.membership)) membershipChanged = true;
        await handleTimelineEvent(roomId, ev, initial);
      }
      if (membershipChanged && !initial) {
        const info = roomInfo(roomId);
        if (info && info.others.length === 0) events.emit('abandoned', { roomId });
      }
    }
    for (const roomId of Object.keys(rj.leave ?? {})) {
      rooms.delete(roomId);
      events.emit('left', { roomId });
    }
    // 4) cereri cripto generate (keys/query pentru useri noi) + decriptări amânate
    if (machine) {
      await lock(() => pumpOutgoing());
      await retryPending();
    }
  }

  async function syncLoop(signal) {
    let backoff = 1000;
    const filter = JSON.stringify({
      presence: { types: [] },
      account_data: { types: ['m.direct'] },
      room: { ephemeral: { types: [] }, account_data: { types: [] }, timeline: { limit: 50 } },
    });
    while (!signal.aborted) {
      try {
        const resp = await json('GET', '/_matrix/client/v3/sync', {
          query: { since: nextBatch ?? undefined, timeout: nextBatch ? syncTimeoutMs : 0, filter, set_presence: 'offline' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(syncTimeoutMs + 40000)]),
        });
        await processSync(resp);
        const hadEvents = Boolean(Object.keys(resp.rooms?.join ?? {}).length || resp.to_device?.events?.length || Object.keys(resp.rooms?.invite ?? {}).length);
        nextBatch = resp.next_batch;
        if (status !== 'running') setStatus('running');
        if (hadEvents) scheduleSave();
        else if (!saveTimer) saveTimer = setTimeout(saveSyncState, 30000);
        backoff = 1000;
      } catch (err) {
        if (signal.aborted) break;
        if (err.status === 401 || err.errcode === 'M_UNKNOWN_TOKEN') {
          if (password) {
            try {
              const j = await login(session.baseUrl, session.deviceId);
              session = { ...session, accessToken: j.access_token, userId: j.user_id, deviceId: j.device_id };
              writeJson(f.session(), session);
              logger.info?.('Matrix: sesiune reînnoită.');
              continue;
            } catch (e) { logger.error?.(`Matrix: reautentificare eșuată: ${e.message}`); setStatus('error', e.message); }
          } else {
            setStatus('needs_password', 'The Matrix session expired. Enter the password again.');
          }
          break;
        }
        if (err.name === 'TimeoutError' || err.name === 'AbortError') { /* long-poll fără răspuns */ }
        else logger.warn?.(`Matrix: sync eșuat (${err.message ?? err}); reîncerc în ${Math.round(backoff / 1000)}s`);
        await sleep(backoff, signal);
        backoff = Math.min(backoff * 2, 30000);
      }
    }
  }

  // ── API public ───────────────────────────────────────────────────────────
  function restoreSyncState() {
    const s = readJson(f.sync());
    if (!s || s.userId !== session.userId) return;
    nextBatch = s.nextBatch ?? null;
    dmMap = s.dm ?? {};
    for (const id of s.seen ?? []) { seen.push(id); seenSet.add(id); }
    for (const [id, r] of Object.entries(s.rooms ?? {})) {
      rooms.set(id, {
        id, name: r.name ?? null, alias: r.alias ?? null, encrypted: Boolean(r.encrypted), enc: r.enc ?? null,
        history: r.history ?? null, members: new Map(Object.entries(r.members ?? {})), directInvite: Boolean(r.directInvite), inviter: r.inviter ?? null,
      });
    }
  }

  async function start() {
    if (status === 'running' || status === 'starting') return { userId: session?.userId, deviceId: session?.deviceId };
    setStatus('starting');
    try {
      fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(stateDir, 0o700); } catch { /* Windows */ }
      await ensureSession();
      restoreSyncState();
      if (encryption) {
        await initCrypto();
        await lock(async () => {
          for (const room of rooms.values()) if (room.encrypted) await trackRoomUsers(room);
          await pumpOutgoing();
        });
        if (autoCrossSigning) await ensureCrossSigning({ reset: resetCrossSigning });
      }
    } catch (err) {
      if (status !== 'needs_password') setStatus('error', err.message ?? String(err));
      throw err;
    }
    abort = new AbortController();
    loopPromise = syncLoop(abort.signal).catch((err) => { logger.error?.(`Matrix: bucla sync a căzut: ${err.message}`); setStatus('error', err.message); });
    // display name (best-effort)
    if (displayName) {
      json('GET', `/_matrix/client/v3/profile/${enc(session.userId)}`).then((p) => {
        if (p.displayname !== displayName) return api('PUT', `/_matrix/client/v3/profile/${enc(session.userId)}/displayname`, { body: { displayname: displayName } });
        return null;
      }).catch(() => {});
    }
    return { userId: session.userId, deviceId: session.deviceId };
  }

  async function stop() {
    abort?.abort();
    try { await loopPromise; } catch { /* ok */ }
    loopPromise = null;
    if (session) saveSyncState();
    await flushCrypto();
    try { machine?.free?.(); } catch { /* ok */ }
    try { storeHandle?.free?.(); } catch { /* ok */ }
    machine = null;
    storeHandle = null;
    // Curățăm IndexedDB-ul din RAM: la următorul start se restaurează din fișier
    // (același comportament ca după un restart de proces).
    if (encryption && globalThis.indexedDB?.databases) {
      try {
        for (const info of await globalThis.indexedDB.databases()) {
          if (info.name?.startsWith(storeName)) {
            await new Promise((resolve) => {
              const r = globalThis.indexedDB.deleteDatabase(info.name);
              r.onsuccess = r.onerror = r.onblocked = () => resolve();
            });
          }
        }
      } catch { /* ok */ }
    }
    setStatus('stopped');
  }

  function nextTxn() { txnCounter += 1; return `hh${Date.now()}.${process.pid}.${txnCounter}`; }

  function withRoomLock(roomId, fn) {
    let l = roomLocks.get(roomId);
    if (!l) { l = createMutex(); roomLocks.set(roomId, l); }
    return l(fn);
  }

  async function sendEvent(roomId, type, content) {
    const room = rooms.get(roomId);
    if (!room) throw new MatrixError('I am not in that room.', { errcode: 'HH_NOT_IN_ROOM' });
    return withRoomLock(roomId, async () => {
      let t = type; let body = content;
      if (room.encrypted && !isVerificationEvent({ type, content })) { body = await encryptContent(roomId, type, content); t = 'm.room.encrypted'; }
      const r = await json('PUT', `/_matrix/client/v3/rooms/${enc(roomId)}/send/${enc(t)}/${enc(nextTxn())}`, { body });
      return r.event_id;
    });
  }

  const client = {
    get userId() { return session?.userId ?? null; },
    get deviceId() { return session?.deviceId ?? null; },
    get status() { return status; },
    get lastError() { return lastError; },
    get homeserverUrl() { return session?.baseUrl ?? null; },
    get encryptionAvailable() { return Boolean(machine); },
    get crossSigning() { return crossSigning; },
    verification,
    /** Cum vede acest client un device (ex. al botului): semnat de proprietarul lui cu cross-signing? */
    async deviceTrust(userId, deviceId) {
      if (!machine) return null;
      await machine.updateTrackedUsers([new wasm.UserId(userId)]);
      await lock(() => pumpOutgoing());
      const d = await machine.getDevice(new wasm.UserId(userId), new wasm.DeviceId(deviceId));
      if (!d) return null;
      return { crossSignedByOwner: d.isCrossSignedByOwner(), crossSigningTrusted: d.isCrossSigningTrusted(), verified: d.isVerified() };
    },
    /** Reia configurarea cross-signing (ex. după ce omul a dat parola). `reset: true` = acord explicit pentru identitate nouă. */
    ensureCrossSigning,
    on: (...a) => events.on(...a),
    off: (...a) => events.off(...a),
    once: (...a) => events.once(...a),
    start, stop, roomInfo, rooms: () => [...rooms.keys()],
    flush: async () => { saveSyncState(); await flushCrypto(); },

    /** Trimite text (cu parse_mode Telegram-style) sau conținut deja pregătit. */
    async sendText(roomId, text, { parseMode, replyTo = null, content = null } = {}) {
      const c = content ?? buildTextContent(text, parseMode);
      if (replyTo) c['m.relates_to'] = { 'm.in_reply_to': { event_id: replyTo } };
      return sendEvent(roomId, 'm.room.message', c);
    },

    async sendFile(roomId, { bytes, mimeType = 'application/octet-stream', fileName = 'file', caption = null, parseMode, image = false, replyTo = null }) {
      const room = rooms.get(roomId);
      if (!room) throw new MatrixError('I am not in that room.', { errcode: 'HH_NOT_IN_ROOM' });
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      const info = { mimetype: mimeType, size: buf.length };
      if (image) { const d = imageSize(buf); if (d) { info.w = d.w; info.h = d.h; } }
      let uploadBytes = buf;
      let fileField = null;
      if (room.encrypted) {
        if (!machine) throw new MatrixError('This room is encrypted but encryption is not available.', { errcode: 'HH_NO_CRYPTO' });
        const att = wasm.Attachment.encrypt(new Uint8Array(buf));
        uploadBytes = Buffer.from(att.encryptedData);
        fileField = JSON.parse(att.mediaEncryptionInfo);
      }
      const up = await json('POST', '/_matrix/media/v3/upload', {
        query: { filename: room.encrypted ? undefined : fileName },
        body: uploadBytes, raw: true, timeoutMs: 120000,
        headers: { 'Content-Type': room.encrypted ? 'application/octet-stream' : mimeType },
      });
      const base = caption ? buildTextContent(caption, parseMode) : null;
      const content = {
        msgtype: image ? 'm.image' : 'm.file',
        body: base?.body ?? fileName,
        info,
      };
      if (base) {
        content.filename = fileName;
        if (base.formatted_body) { content.format = base.format; content.formatted_body = base.formatted_body; }
      }
      if (fileField) content.file = fileField, content.file.url = up.content_uri;
      else content.url = up.content_uri;
      if (replyTo) content['m.relates_to'] = { 'm.in_reply_to': { event_id: replyTo } };
      return sendEvent(roomId, 'm.room.message', content);
    },

    react: (roomId, eventId, key) =>
      sendEvent(roomId, 'm.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: eventId, key } }),

    async edit(roomId, eventId, text, { parseMode } = {}) {
      const nc = buildTextContent(text, parseMode);
      const content = {
        msgtype: 'm.text',
        body: `* ${nc.body}`,
        'm.new_content': nc,
        'm.relates_to': { rel_type: 'm.replace', event_id: eventId },
      };
      if (nc.formatted_body) { content.format = nc.format; content.formatted_body = `* ${nc.formatted_body}`; }
      return sendEvent(roomId, 'm.room.message', content);
    },

    async redact(roomId, eventId, reason) {
      const r = await json('PUT', `/_matrix/client/v3/rooms/${enc(roomId)}/redact/${enc(eventId)}/${enc(nextTxn())}`, { body: reason ? { reason } : {} });
      return r.event_id;
    },

    async joinRoom(roomIdOrAlias) {
      const r = await json('POST', `/_matrix/client/v3/join/${enc(roomIdOrAlias)}`, { body: {} });
      const roomId = r.room_id;
      // hidratăm starea imediat (următorul /sync o aduce oricum), ca să putem scrie în cameră
      const state = await json('GET', `/_matrix/client/v3/rooms/${enc(roomId)}/state`);
      const room = getOrCreateRoom(roomId);
      room.inviter = room.inviter ?? null;
      for (const ev of state) applyState(room, ev);
      if (room.encrypted) await lock(() => trackRoomUsers(room));
      scheduleSave();
      return roomId;
    },

    async leaveRoom(roomId) {
      try { await api('POST', `/_matrix/client/v3/rooms/${enc(roomId)}/leave`, { body: {} }); } catch { /* deja ieșit */ }
      try { await api('POST', `/_matrix/client/v3/rooms/${enc(roomId)}/forget`, { body: {} }); } catch { /* ok */ }
      rooms.delete(roomId);
      scheduleSave();
    },

    /** Camera DM (criptată) cu `userId`: o reutilizează pe cea existentă sau creează una nouă. */
    async ensureDirectRoom(userId, { forceNew = false } = {}) {
      for (const room of forceNew ? [] : rooms.values()) {
        const info = roomInfo(room.id);
        if (info && info.direct && info.others.length === 1 && info.others[0] === userId && room.members.get(session.userId) === 'join') {
          return room.id;
        }
      }
      const body = {
        invite: [userId], is_direct: true, preset: 'trusted_private_chat',
        initial_state: encryption ? [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }] : [],
      };
      const r = await json('POST', '/_matrix/client/v3/createRoom', { body });
      const room = getOrCreateRoom(r.room_id);
      room.members.set(session.userId, 'join');
      room.members.set(userId, 'invite');
      if (encryption) { room.encrypted = true; room.enc = {}; }
      scheduleSave();
      return r.room_id;
    },

    async profile() {
      try {
        const p = await json('GET', `/_matrix/client/v3/profile/${enc(session.userId)}`);
        return { displayname: p.displayname ?? null };
      } catch { return { displayname: null }; }
    },
  };
  return client;
}
