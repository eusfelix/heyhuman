/**
 * Aplică un update: descarcă → verifică SHA-256 (din SHA256SUMS.txt al aceluiași release) → test de pornire
 * (`--version` trebuie să dea versiunea așteptată) → înlocuire atomică (rename) → repornire → health check →
 * rollback automat dacă noua versiune nu răspunde. Pe Windows exe-ul în uz nu se poate suprascrie, dar se poate
 * REDENUMI, deci folosim doar rename (target → target.old, nou → target).
 */

import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { binaryAssetName, downloadTo, fetchLatestRelease, parseSums, secureFetch, compareVersions, updateConfig } from './release.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Ce fișier se înlocuiește și cum se pornește. null = instalare din surse/npm (nu se auto-actualizează). */
export function detectTarget({ isSea, execPath, entry }) {
  if (isSea) return { kind: 'sea', file: execPath, cmd: execPath, args: [], asset: binaryAssetName() };
  if (entry && entry.endsWith('.mjs')) return { kind: 'mjs', file: entry, cmd: execPath, args: [entry], asset: 'heyhuman-local.mjs' };
  return null;
}

export function isDocker(env = process.env) {
  if (env.HEYHUMAN_DOCKER === '0') return false; // override explicit (teste care rulează într-un container CI)
  return env.HEYHUMAN_DOCKER === '1' || fs.existsSync('/.dockerenv');
}

function smokeVersion(target, file) {
  const cmd = target.kind === 'sea' ? file : target.cmd;
  const args = target.kind === 'sea' ? ['--version'] : [file, '--version'];
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

function rmQuiet(p) { try { fs.rmSync(p, { force: true }); } catch {} }

/** Înlocuire atomică; întoarce funcția de rollback. */
export function swapFiles(file, newFile) {
  const old = `${file}.old`;
  rmQuiet(old);
  if (fs.existsSync(old)) fs.renameSync(old, `${old}.${Date.now()}`); // blocat (Windows) → îl mutăm
  fs.renameSync(file, old);
  try {
    fs.renameSync(newFile, file);
  } catch (e) {
    fs.renameSync(old, file);
    throw e;
  }
  return function rollback() {
    const bad = `${file}.bad`;
    rmQuiet(bad);
    try { fs.renameSync(file, bad); } catch { rmQuiet(file); }
    fs.renameSync(old, file);
  };
}

/**
 * @param {object} o
 * @param {{kind,file,cmd,args,asset}} o.target
 * @param {string} o.current  versiunea curentă
 * @param {object} [o.release]  rezultat fetchLatestRelease (altfel se caută)
 * @param {{ restart: () => Promise<void>|void }|null} o.restarter
 * @param {(v: string) => Promise<boolean>} [o.health]  true dacă noua versiune răspunde
 * @param {(phase: string, extra?: object) => void} [o.progress]
 */
export async function applyUpdate({ target, current, release, restarter, health, progress = () => {}, fetchImpl = fetch, env = process.env }) {
  const cfg = updateConfig(env);
  progress('checking');
  const rel = release ?? (await fetchLatestRelease({ cfg, fetchImpl, version: current }));
  if (compareVersions(rel.version, current) <= 0) {
    progress('uptodate', { version: current });
    return { updated: false, version: current };
  }
  const asset = rel.assets.get(target.asset);
  const sums = rel.assets.get('SHA256SUMS.txt');
  if (!asset || !sums) throw new Error(`release ${rel.tag} nu conține ${!asset ? target.asset : 'SHA256SUMS.txt'}`);

  const newFile = `${target.file}.new`;
  rmQuiet(newFile);
  try {
    progress('downloading', { version: rel.version });
    const sumsText = await (await secureFetch(sums.url, cfg, { fetchImpl, version: current })).text();
    const expected = parseSums(sumsText).get(target.asset);
    if (!expected) throw new Error(`SHA256SUMS.txt nu conține ${target.asset}`);
    const { sha256 } = await downloadTo(asset.url, newFile, cfg, { fetchImpl, version: current });

    progress('verifying');
    if (sha256 !== expected) throw new Error('SHA-256 nu corespunde — fișier respins');
    fs.chmodSync(newFile, 0o755);
    const got = smokeVersion(target, newFile);
    if (got !== rel.version) throw new Error(`noua versiune nu pornește corect (a raportat "${got ?? 'eroare'}", aștept "${rel.version}")`);
  } catch (e) {
    rmQuiet(newFile);
    progress('failed', { error: e.message });
    throw e;
  }

  progress('swapping');
  const rollback = swapFiles(target.file, newFile);

  if (!restarter) {
    progress('done', { version: rel.version, restarted: false });
    return { updated: true, version: rel.version, restarted: false };
  }
  try {
    progress('restarting');
    await restarter.restart();
    progress('health');
    if (health && !(await health(rel.version))) throw new Error('noua versiune nu răspunde după repornire');
  } catch (e) {
    progress('rollback', { error: e.message });
    rollback();
    try { await restarter.restart(); } catch {}
    progress('rolledback', { version: current, error: e.message });
    const err = new Error(`update eșuat, am revenit la ${current}: ${e.message}`);
    err.rolledBack = true;
    throw err;
  }
  progress('done', { version: rel.version, restarted: true });
  return { updated: true, version: rel.version, restarted: true };
}

/** Așteaptă /health să raporteze versiunea așteptată (orice cod 200/503). */
export function makeHealthCheck({ port, host = '127.0.0.1', timeoutMs = 30000 }) {
  return async (expected) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      try {
        const r = await fetch(`http://${host.includes(':') ? `[${host}]` : host}:${port}/health`, { signal: AbortSignal.timeout(3000) });
        const j = await r.json().catch(() => ({}));
        if (j.version === expected) return true;
      } catch {}
      await sleep(1000);
    }
    return false;
  };
}
