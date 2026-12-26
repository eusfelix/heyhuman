/**
 * Media pentru Matrix: descărcare sigură a URL-urilor https date de agenți
 * (cu protecție SSRF), recunoașterea dimensiunilor de imagine și tipul MIME.
 */

import dns from 'node:dns/promises';
import net from 'node:net';

export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    if (l.startsWith('fe8') || l.startsWith('fe9') || l.startsWith('fea') || l.startsWith('feb')) return true;
    if (l.startsWith('fc') || l.startsWith('fd')) return true;
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l);
    if (m) return isPrivateIp(m[1]);
    return false;
  }
  return true;
}

/** Aruncă dacă hostul URL-ului pointează spre rețele private/loopback. */
export async function assertPublicHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  for (const a of addrs) {
    if (isPrivateIp(a.address)) throw new Error('URL points to a private or loopback address');
  }
}

/**
 * Descarcă un URL https într-un Buffer (limită de mărime, timeout, redirect-uri
 * verificate manual). `allowPrivate` doar pentru varianta self-hosted.
 */
export async function fetchRemoteFile(url, { maxBytes = MAX_MEDIA_BYTES, allowPrivate = false, fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  let current = url;
  for (let hop = 0; hop < 4; hop += 1) {
    const u = new URL(current);
    if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) {
      throw new Error('Only https URLs are allowed');
    }
    if (!allowPrivate) await assertPublicHost(u.hostname);
    const res = await fetchImpl(u, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), u).toString();
      continue;
    }
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > maxBytes) throw new Error('File too large');
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > maxBytes) throw new Error('File too large');
      chunks.push(chunk);
    }
    const name = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '') || 'file';
    return {
      bytes: Buffer.concat(chunks),
      mimeType: (res.headers.get('content-type') ?? '').split(';')[0].trim() || null,
      fileName: name,
    };
  }
  throw new Error('Too many redirects');
}

/** Tipul MIME după magic bytes (imagini uzuale); null dacă nu se recunoaște. */
export function sniffMime(bytes) {
  const b = bytes;
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 6 && b.toString('latin1', 0, 3) === 'GIF') return 'image/gif';
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Dimensiuni (w,h) pentru PNG/GIF/JPEG/WebP; null dacă nu se pot citi. */
export function imageSize(bytes) {
  const b = bytes;
  try {
    const mime = sniffMime(b);
    if (mime === 'image/png') return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (mime === 'image/gif') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
    if (mime === 'image/jpeg') {
      let i = 2;
      while (i < b.length) {
        if (b[i] !== 0xff) { i += 1; continue; }
        const marker = b[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
        }
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
    if (mime === 'image/webp') {
      const kind = b.toString('latin1', 12, 16);
      if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L') {
        const v = b.readUInt32LE(21);
        return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 };
      }
      if (kind === 'VP8X') return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
    }
  } catch { /* ignorăm */ }
  return null;
}
