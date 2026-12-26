import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { parseVersion, compareVersions, parseSums, binaryAssetName, assertSecureUrl, secureFetch, downloadTo, fetchLatestRelease, updateConfig } from '../src/update/release.js';
import { applyUpdate, detectTarget, swapFiles } from '../src/update/apply.js';
import { createUpdateNotifier } from '../src/update/notifier.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const logger = { info() {}, warn() {}, error() {}, debug() {} };

/** Server GitHub fals: /repos/<repo>/releases/latest + /dl/<nume>. */
async function fakeGithub({ version = '9.9.9', asset = 'heyhuman-local.mjs', body = `console.log(${JSON.stringify('9.9.9')});`, sums, prerelease = false } = {}) {
  const files = new Map([[asset, Buffer.from(body)]]);
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/repos/eusfelix/heyhuman/releases/latest') {
      const sumsText = sums ?? `${sha(files.get(asset))}  ${asset}\n`;
      files.set('SHA256SUMS.txt', Buffer.from(sumsText));
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ tag_name: `v${version}`, html_url: `${base}/rel`, body: 'notes', draft: false, prerelease,
        assets: [...files.keys()].map((n) => ({ name: n, browser_download_url: `${base}/dl/${n}`, size: files.get(n).length })) }));
    }
    const m = req.url.match(/^\/dl\/(.+)$/);
    if (m && files.has(m[1])) { res.setHeader('Content-Length', files.get(m[1]).length); return res.end(files.get(m[1])); }
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref(); // un test picat înainte de close() nu mai ține procesul în viață
  const root = `http://127.0.0.1:${server.address().port}`;
  return { root, env: { HEYHUMAN_UPDATE_API: root }, close: () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }) };
}

function tmpApp(content = 'console.log("0.2.0");') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-upd-'));
  const file = path.join(dir, 'heyhuman-local.mjs');
  fs.writeFileSync(file, content);
  return { dir, file, target: { kind: 'mjs', file, cmd: process.execPath, args: [file], asset: 'heyhuman-local.mjs' } };
}

test('versiuni: parse/compare', () => {
  assert.deepEqual(parseVersion('v1.2.3'), [1, 2, 3]);
  assert.equal(parseVersion('1.2'), null);
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
  assert.ok(compareVersions('0.2.0', '0.2.0') === 0);
  assert.ok(compareVersions('0.2.1', '0.3.0') < 0);
  assert.throws(() => compareVersions('x', '1.0.0'));
});

test('SHA256SUMS: parse + nume asset per platformă', () => {
  const h = 'a'.repeat(64), g = 'B'.repeat(64);
  const m = parseSums(`${h}  heyhuman-local.mjs\n${g} *heyhuman-local-windows-x64.exe\nnoise\n`);
  assert.equal(m.get('heyhuman-local.mjs'), h);
  assert.equal(m.get('heyhuman-local-windows-x64.exe'), 'b'.repeat(64));
  assert.equal(binaryAssetName({ platform: 'win32', arch: 'x64' }), 'heyhuman-local-windows-x64.exe');
  assert.equal(binaryAssetName({ platform: 'darwin', arch: 'arm64' }), 'heyhuman-local-macos-arm64');
  assert.equal(binaryAssetName({ platform: 'linux', arch: 'arm64' }), 'heyhuman-local-linux-arm64');
  assert.throws(() => binaryAssetName({ platform: 'freebsd', arch: 'x64' }));
});

test('doar HTTPS (loopback http doar în modul de test explicit)', async () => {
  assert.ok(assertSecureUrl('https://api.github.com/x'));
  assert.throws(() => assertSecureUrl('http://api.github.com/x'), /ne-HTTPS/);
  assert.throws(() => assertSecureUrl('http://127.0.0.1:1/x'), /ne-HTTPS/);
  assert.ok(assertSecureUrl('http://127.0.0.1:1/x', { allowLoopback: true }));
  assert.throws(() => assertSecureUrl('http://evil.example/x', { allowLoopback: true }), /ne-HTTPS/);
  assert.equal(updateConfig({}).allowLoopback, false);
  assert.equal(updateConfig({ HEYHUMAN_UPDATE_API: 'http://127.0.0.1:5' }).allowLoopback, true);
  // redirect final către http → respins
  const stub = async () => ({ ok: true, status: 200, url: 'http://evil.example/payload', headers: new Headers(), json: async () => ({}) });
  await assert.rejects(secureFetch('https://api.github.com/x', { allowLoopback: false }, { fetchImpl: stub }), /ne-HTTPS/);
});

test('release: prerelease/draft respinse', async () => {
  const gh = await fakeGithub({ prerelease: true });
  await assert.rejects(fetchLatestRelease({ cfg: updateConfig(gh.env) }), /nestabil/);
  await gh.close();
});

test('update reușit: fișier înlocuit, .old păstrat, fără .new', async () => {
  const gh = await fakeGithub();
  const app = tmpApp();
  const phases = [];
  const r = await applyUpdate({ target: app.target, current: '0.2.0', restarter: null, env: gh.env, progress: (p) => phases.push(p) });
  assert.equal(r.updated, true);
  assert.equal(r.version, '9.9.9');
  assert.match(fs.readFileSync(app.file, 'utf8'), /9\.9\.9/);
  assert.match(fs.readFileSync(app.file + '.old', 'utf8'), /0\.2\.0/);
  assert.ok(!fs.existsSync(app.file + '.new'));
  assert.deepEqual(phases.filter((p) => ['downloading', 'verifying', 'swapping', 'done'].includes(p)), ['downloading', 'verifying', 'swapping', 'done']);
  await gh.close();
});

test('checksum greșit → respins, nimic schimbat', async () => {
  const gh = await fakeGithub({ sums: `${'0'.repeat(64)}  heyhuman-local.mjs\n` });
  const app = tmpApp();
  await assert.rejects(applyUpdate({ target: app.target, current: '0.2.0', restarter: null, env: gh.env }), /SHA-256/);
  assert.match(fs.readFileSync(app.file, 'utf8'), /0\.2\.0/);
  assert.ok(!fs.existsSync(app.file + '.new') && !fs.existsSync(app.file + '.old'));
  await gh.close();
});

test('asset lipsă din SHA256SUMS → respins', async () => {
  const gh = await fakeGithub({ sums: `${'1'.repeat(64)}  altceva.exe\n` });
  const app = tmpApp();
  await assert.rejects(applyUpdate({ target: app.target, current: '0.2.0', restarter: null, env: gh.env }), /nu conține heyhuman-local\.mjs/);
  assert.match(fs.readFileSync(app.file, 'utf8'), /0\.2\.0/);
  await gh.close();
});

test('noua versiune nu pornește / raportează altă versiune → respinsă înainte de swap', async () => {
  for (const body of ['throw new Error("boom");', 'console.log("1.2.3");']) {
    const gh = await fakeGithub({ body });
    const app = tmpApp();
    await assert.rejects(applyUpdate({ target: app.target, current: '0.2.0', restarter: null, env: gh.env }), /nu pornește corect/);
    assert.match(fs.readFileSync(app.file, 'utf8'), /0\.2\.0/);
    assert.ok(!fs.existsSync(app.file + '.new'));
    await gh.close();
  }
});

test('health check eșuat după repornire → rollback + repornire a versiunii vechi', async () => {
  const gh = await fakeGithub();
  const app = tmpApp();
  let restarts = 0;
  const phases = [];
  await assert.rejects(
    applyUpdate({ target: app.target, current: '0.2.0', env: gh.env, restarter: { restart: async () => { restarts++; } }, health: async () => false, progress: (p) => phases.push(p) }),
    (e) => e.rolledBack === true && /am revenit la 0\.2\.0/.test(e.message),
  );
  assert.match(fs.readFileSync(app.file, 'utf8'), /0\.2\.0/, 'fișierul vechi e înapoi');
  assert.equal(restarts, 2, 'repornit pe noua versiune, apoi pe cea veche');
  assert.ok(phases.includes('rollback') && phases.includes('rolledback'));
  await gh.close();
});

test('repornire eșuată (excepție) → rollback', async () => {
  const gh = await fakeGithub();
  const app = tmpApp();
  let n = 0;
  await assert.rejects(applyUpdate({ target: app.target, current: '0.2.0', env: gh.env, restarter: { restart: async () => { if (n++ === 0) throw new Error('systemctl a eșuat'); } }, health: async () => true }), /am revenit/);
  assert.match(fs.readFileSync(app.file, 'utf8'), /0\.2\.0/);
  await gh.close();
});

test('health ok → update confirmat', async () => {
  const gh = await fakeGithub();
  const app = tmpApp();
  const r = await applyUpdate({ target: app.target, current: '0.2.0', env: gh.env, restarter: { restart: async () => {} }, health: async (v) => v === '9.9.9' });
  assert.equal(r.restarted, true);
  assert.match(fs.readFileSync(app.file, 'utf8'), /9\.9\.9/);
  await gh.close();
});

test('aceeași versiune sau mai veche → nimic de făcut (fără downgrade)', async () => {
  const gh = await fakeGithub({ version: '0.2.0' });
  const app = tmpApp();
  assert.equal((await applyUpdate({ target: app.target, current: '0.2.0', restarter: null, env: gh.env })).updated, false);
  assert.equal((await applyUpdate({ target: app.target, current: '0.3.0', restarter: null, env: gh.env })).updated, false);
  assert.match(fs.readFileSync(app.file, 'utf8'), /0\.2\.0/);
  await gh.close();
});

test('descărcare peste limită → respinsă, fără fișier rămas', async () => {
  const gh = await fakeGithub({ body: 'x'.repeat(5000) });
  const dest = path.join(os.tmpdir(), `hh-big-${Date.now()}`);
  await assert.rejects(downloadTo(`${gh.root}/dl/heyhuman-local.mjs`, dest, updateConfig(gh.env), { maxBytes: 1000 }), /prea mare/);
  assert.ok(!fs.existsSync(dest));
  await gh.close();
});

test('swapFiles: rollback manual restaurează fișierul', () => {
  const app = tmpApp('V1');
  fs.writeFileSync(app.file + '.new', 'V2');
  const rollback = swapFiles(app.file, app.file + '.new');
  assert.equal(fs.readFileSync(app.file, 'utf8'), 'V2');
  rollback();
  assert.equal(fs.readFileSync(app.file, 'utf8'), 'V1');
});

test('detectTarget: din surse nu se auto-actualizează', () => {
  assert.equal(detectTarget({ isSea: false, execPath: '/usr/bin/node', entry: '/repo/src/index.js' }), null);
  assert.equal(detectTarget({ isSea: false, execPath: '/usr/bin/node', entry: '/x/heyhuman-local.mjs' }).kind, 'mjs');
  assert.equal(detectTarget({ isSea: true, execPath: '/x/heyhuman-local', entry: '' }).kind, 'sea');
});

test('notifier: doar anunță (starea), nu instalează; UPDATE_CHECK=off', async () => {
  const gh = await fakeGithub();
  const n = createUpdateNotifier({ logger, current: '0.2.0', env: { ...gh.env, HEYHUMAN_DOCKER: '0' }, entry: '/x/heyhuman-local.mjs' });
  const st = await n.check();
  assert.equal(st.available, true);
  assert.equal(st.latest, '9.9.9');
  assert.equal(st.canSelfUpdate, true);
  const off = createUpdateNotifier({ logger, current: '0.2.0', env: { ...gh.env, HEYHUMAN_DOCKER: '0', UPDATE_CHECK: 'off' } });
  assert.equal(off.state().enabled, false);
  const src = createUpdateNotifier({ logger, current: '0.2.0', env: { ...gh.env, HEYHUMAN_DOCKER: '0' }, entry: '/repo/src/index.js' });
  assert.equal(src.state().canSelfUpdate, false);
  await gh.close();
});
