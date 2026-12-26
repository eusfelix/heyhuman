import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGuiServer } from '../src/gui/server.js';
import { POSES, ALT } from '../src/gui/mascot.js';
import { ASSETS } from '../src/gui/assets.js';
import { tokenHint, isValidTokenFormat } from '../src/runtime.js';

const SECRET = '123456789:SUPERSECRETtokenVALUE';
function fakeRuntime() {
  return {
    status: () => ({ state: 'running', tokenSet: true, tokenHint: tokenHint(SECRET), bot: { username: 'b' }, transport: 'http', port: 3000 }),
    apiKey: () => 'k'.repeat(48),
    setToken: async () => { throw new Error('unauthorized'); },
    restart: async () => {}, sendTest: async () => { throw new Error('no_destination'); },
  };
}
const logger = { info() {}, warn() {}, error() {}, debug() {} };

async function boot() {
  const gui = createGuiServer({ runtime: fakeRuntime(), logger, autostart: { state: async () => ({ installed: false, platform: 'linux' }), apply: async () => {} } });
  const port = await gui.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const page = await (await fetch(base + '/')).text();
  return { gui, port, base, page, csrf: page.match(/const CSRF="([a-f0-9]+)"/)[1] };
}

test('GUI: pagina se servește, cu CSP și fără token', async () => {
  const { gui, base } = await boot();
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.doesNotMatch(await r.text(), /SUPERSECRET/);
  await gui.close();
});

test('GUI: Host străin (DNS rebinding) → 421', async () => {
  const { gui, port } = await boot();
  const { request } = await import('node:http');
  const status = await new Promise((resolve) => {
    request({ host: '127.0.0.1', port, path: '/', headers: { Host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).end();
  });
  assert.equal(status, 421);
  await gui.close();
});

test('GUI: API cere token CSRF, JSON și Origin corect', async () => {
  const { gui, base, csrf } = await boot();
  assert.equal((await fetch(base + '/api/status')).status, 403);
  assert.equal((await fetch(base + '/api/status', { headers: { 'X-HH-Token': 'x'.repeat(48) } })).status, 403);
  const ok = await fetch(base + '/api/status', { headers: { 'X-HH-Token': csrf } });
  assert.equal(ok.status, 200);
  const body = await ok.text();
  assert.doesNotMatch(body, /SUPERSECRET/);
  assert.match(body, /123456789:••••/);
  const h = { 'X-HH-Token': csrf };
  assert.equal((await fetch(base + '/api/restart', { method: 'POST', headers: { ...h, 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal((await fetch(base + '/api/restart', { method: 'POST', headers: { ...h, 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' })).status, 403);
  assert.equal((await fetch(base + '/api/restart', { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: '{}' })).status, 200);
  await gui.close();
});

test('GUI: token invalid → eroare fără a-l ecoua', async () => {
  const { gui, base, csrf } = await boot();
  const h = { 'X-HH-Token': csrf, 'Content-Type': 'application/json' };
  const bad = await fetch(base + '/api/token', { method: 'POST', headers: h, body: JSON.stringify({ token: 'nope' }) });
  assert.equal(bad.status, 400);
  const rej = await fetch(base + '/api/token', { method: 'POST', headers: h, body: JSON.stringify({ token: SECRET }) });
  assert.equal(rej.status, 401);
  assert.doesNotMatch(await rej.text(), /SUPERSECRET/);
  await gui.close();
});

test('GUI: cheia se dă doar pe POST', async () => {
  const { gui, base, csrf } = await boot();
  assert.equal((await fetch(base + '/api/key', { headers: { 'X-HH-Token': csrf } })).status, 404);
  const r = await fetch(base + '/api/key', { method: 'POST', headers: { 'X-HH-Token': csrf, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal((await r.json()).key.length, 48);
  await gui.close();
});

test('mascota: 6 ipostaze pictate, încorporate și servite', async () => {
  assert.deepEqual([...POSES].sort(), ['confetti', 'craciun', 'curious', 'hello', 'oops', 'sleeping']);
  for (const n of POSES) {
    assert.ok(ASSETS[`${n}.webp`]?.data.length > 1000, `${n}.webp lipsește`);
    assert.equal(ASSETS[`${n}.webp`].data.subarray(0, 4).toString(), 'RIFF');
    assert.ok(ALT.en[n] && ALT.ro[n]);
  }
  assert.ok(ASSETS['avatar-hello.webp'] && ASSETS['avatar-craciun.webp'] && ASSETS['favicon.png']);
  const total = Object.values(ASSETS).reduce((a, x) => a + x.data.length, 0);
  assert.ok(total < 300 * 1024, `imaginile pesc ${total} B — păstrează-le mici`);
});

test('token: format și hint mascat', () => {
  assert.ok(isValidTokenFormat('123456:ABCDEFGHIJKL'));
  assert.ok(!isValidTokenFormat('abc'));
  assert.equal(tokenHint(SECRET), '123456789:••••••••');
});

import { hostAllowed, isLoopbackHost } from '../src/gui/server.js';

test('hostAllowed: loopback ok; DNS străin respins; IP literal doar cu auth', () => {
  const o = { port: 3939, authRequired: false };
  assert.ok(hostAllowed('127.0.0.1:3939', o));
  assert.ok(hostAllowed('localhost:3939', o));
  assert.ok(hostAllowed('[::1]:3939', o));
  assert.ok(!hostAllowed('127.0.0.1:1', o));
  assert.ok(!hostAllowed('evil.example:3939', o));
  assert.ok(!hostAllowed('10.8.0.1:3939', o));
  const a = { port: 3939, authRequired: true };
  assert.ok(hostAllowed('10.8.0.1:3939', a));
  assert.ok(!hostAllowed('evil.example:3939', a), 'nume DNS rămâne respins chiar și cu auth');
  assert.ok(hostAllowed('gui.vpn.lan:3939', { ...a, extra: ['gui.vpn.lan'] }));
  assert.ok(isLoopbackHost('127.0.0.1') && !isLoopbackHost('0.0.0.0'));
});

test('GUI exposed (non-loopback): cere login cu cheia, cookie HttpOnly+Strict, fără sesiune → 401/login', async () => {
  const gui = createGuiServer({ runtime: fakeRuntime(), logger, autostart: { state: async () => ({ installed: false, platform: 'linux' }), apply: async () => {} } });
  const port = await gui.listen(0, '0.0.0.0');
  assert.equal(gui.authRequired, true);
  const base = `http://127.0.0.1:${port}`;
  const page = await (await fetch(base + '/')).text();
  assert.match(page, /login_title/);
  assert.doesNotMatch(page, /const CSRF=/, 'pagina de login nu conține token CSRF');
  assert.equal((await fetch(base + '/api/status')).status, 401);
  const bad = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'x'.repeat(48) }) });
  assert.equal(bad.status, 401);
  const ok = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'k'.repeat(48) }) });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const sess = cookie.split(';')[0];
  const page2 = await (await fetch(base + '/', { headers: { Cookie: sess } })).text();
  const csrf = page2.match(/const CSRF="([a-f0-9]+)"/)[1];
  assert.equal((await fetch(base + '/api/status', { headers: { Cookie: sess } })).status, 403, 'sesiunea singură nu ajunge: trebuie și CSRF');
  assert.equal((await fetch(base + '/api/status', { headers: { Cookie: sess, 'X-HH-Token': csrf } })).status, 200);
  await gui.close();
});

test('GUI exposed: rate-limit pe login', async () => {
  const gui = createGuiServer({ runtime: fakeRuntime(), logger, autostart: { state: async () => ({}), apply: async () => {} } });
  const port = await gui.listen(0, '0.0.0.0');
  let last = 0;
  for (let i = 0; i < 7; i++) {
    last = (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'nope' }) })).status;
  }
  assert.equal(last, 429);
  await gui.close();
});

test('GUI update: apply refuzat pe Docker / fără versiune nouă / din surse', async () => {
  const mk = (st) => createGuiServer({ runtime: fakeRuntime(), logger, autostart: { state: async () => ({}), apply: async () => {} },
    updater: { state: () => st, check: async () => st, spawnApply: () => { mk.spawned = (mk.spawned ?? 0) + 1; } } });
  const call = async (st) => {
    const gui = mk(st); const port = await gui.listen(0);
    const base = `http://127.0.0.1:${port}`;
    const csrf = (await (await fetch(base + '/')).text()).match(/const CSRF="([a-f0-9]+)"/)[1];
    const r = await fetch(base + '/api/update/apply', { method: 'POST', headers: { 'X-HH-Token': csrf, 'Content-Type': 'application/json' }, body: '{}' });
    await gui.close();
    return r.status;
  };
  assert.equal(await call({ docker: true, canSelfUpdate: false, available: true }), 409);
  assert.equal(await call({ docker: false, canSelfUpdate: true, available: false }), 409);
  assert.equal(await call({ docker: false, canSelfUpdate: false, available: true }), 409);
  assert.equal(mk.spawned, undefined);
  assert.equal(await call({ docker: false, canSelfUpdate: true, available: true }), 202);
  assert.equal(mk.spawned, 1);
});

test('GUI: imaginile se servesc din /assets, doar cele cunoscute', async () => {
  const { gui, port } = await boot();
  try {
    const ok = await fetch(`http://127.0.0.1:${port}/assets/hello.webp`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'image/webp');
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await fetch(`http://127.0.0.1:${port}/assets/nu-exista.webp`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/assets/constructor.png`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/favicon.ico`)).status, 200);
  } finally { await gui.close(); }
});

test('GUI: scriptul clientului e JavaScript valid (nu doar pagina servită)', async () => {
  const { gui, page } = await boot();
  try {
    const scripts = [...page.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.ok(scripts.length >= 2);
    for (const code of scripts) assert.doesNotThrow(() => new Function(code), SyntaxError);
  } finally { await gui.close(); }
});
