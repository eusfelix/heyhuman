/**
 * Update din GitHub Releases — partea de rețea: găsește ultima versiune stabilă și îi alege fișierele.
 * Reguli de securitate: DOAR https (excepție: loopback, doar când HEYHUMAN_UPDATE_API e setat explicit, pentru teste),
 * fără redirect către http, fără credențiale trimise, mărime limitată.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';

export const DEFAULT_REPO = 'eusfelix/heyhuman';
export const MAX_ASSET_BYTES = 300 * 1024 * 1024;

export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** >0 dacă a > b. */
export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) throw new Error(`versiune invalidă: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

const isLoopback = (h) => ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(h);

export function assertSecureUrl(url, { allowLoopback = false } = {}) {
  let u;
  try { u = new URL(url); } catch { throw new Error('URL invalid'); }
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && allowLoopback && isLoopback(u.hostname)) return u;
  throw new Error(`refuz URL ne-HTTPS: ${u.protocol}//${u.host}`);
}

export function updateConfig(env = process.env) {
  const api = (env.HEYHUMAN_UPDATE_API ?? '').trim().replace(/\/+$/, '');
  return {
    repo: (env.HEYHUMAN_UPDATE_REPO ?? '').trim() || DEFAULT_REPO,
    apiRoot: api || 'https://api.github.com',
    allowLoopback: Boolean(api), // http://127.0.0.1 doar dacă API-ul a fost setat explicit (teste)
  };
}

export async function secureFetch(url, cfg, { fetchImpl = fetch, accept = '*/*', timeoutMs = 30000, version = '0' } = {}) {
  assertSecureUrl(url, cfg);
  const res = await fetchImpl(url, {
    redirect: 'follow',
    headers: { 'User-Agent': `heyhuman-local/${version}`, Accept: accept },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.url) assertSecureUrl(res.url, cfg); // redirect-ul final trebuie să fie tot https
  if (!res.ok) throw new Error(`HTTP ${res.status} la ${new URL(url).host}`);
  return res;
}

/** Numele asset-ului binar pentru platforma curentă. */
export function binaryAssetName({ platform = process.platform, arch = process.arch } = {}) {
  const os = { linux: 'linux', darwin: 'macos', win32: 'windows' }[platform];
  if (!os) throw new Error(`platformă nesuportată: ${platform}`);
  return `heyhuman-local-${os}-${arch}${platform === 'win32' ? '.exe' : ''}`;
}

/**
 * Ultima versiune stabilă (fără draft/prerelease).
 * @returns {{ version, tag, url, notes, assets: Map<string,{url,size}> }}
 */
export async function fetchLatestRelease({ cfg = updateConfig(), fetchImpl = fetch, version = '0' } = {}) {
  const res = await secureFetch(`${cfg.apiRoot}/repos/${cfg.repo}/releases/latest`, cfg, {
    fetchImpl, accept: 'application/vnd.github+json', version, timeoutMs: 15000,
  });
  const j = await res.json();
  if (j.draft || j.prerelease) throw new Error('release nestabil');
  if (!parseVersion(j.tag_name)) throw new Error(`tag neașteptat: ${j.tag_name}`);
  const assets = new Map();
  for (const a of j.assets ?? []) assets.set(a.name, { url: a.browser_download_url, size: a.size });
  return { version: String(j.tag_name).replace(/^v/, ''), tag: j.tag_name, url: j.html_url, notes: String(j.body ?? '').slice(0, 4000), assets };
}

/** `<sha256>  <nume>` pe linie → Map(nume → hash). */
export function parseSums(text) {
  const map = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(\S+)\s*$/.exec(line);
    if (m) map.set(m[2], m[1].toLowerCase());
  }
  return map;
}

/** Descarcă în `dest`, cu limită de mărime; întoarce sha256. */
export async function downloadTo(url, dest, cfg, { fetchImpl = fetch, version = '0', maxBytes = MAX_ASSET_BYTES, timeoutMs = 120000 } = {}) {
  const res = await secureFetch(url, cfg, { fetchImpl, version, timeoutMs });
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new Error('fișier prea mare');
  const hash = createHash('sha256');
  const out = fs.createWriteStream(dest, { mode: 0o755 });
  let size = 0;
  try {
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > maxBytes) throw new Error('fișier prea mare');
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    }
  } catch (e) {
    out.destroy();
    fs.rmSync(dest, { force: true });
    throw e;
  }
  await new Promise((r, j) => out.end((err) => (err ? j(err) : r())));
  return { sha256: hash.digest('hex'), size };
}
