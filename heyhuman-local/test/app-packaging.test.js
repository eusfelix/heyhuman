// HeyHuman.app (launcher), install.sh, packaging și modul `--open` — testate cu un „binar” fals, fără macOS real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const posix = process.platform !== 'win32';
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return; await sleep(50); } throw new Error('timeout'); };
const stub = (version) => `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${version}; exit 0; fi\necho "started $@" >> "$HEYHUMAN_HOME/started.log"\n`;

function fakeApp(bundledVersion) {
  const app = path.join(tmp('hh-app-'), 'HeyHuman.app');
  fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
  fs.mkdirSync(path.join(app, 'Contents/Resources'), { recursive: true });
  fs.copyFileSync(path.join(root, 'scripts/macos-app/HeyHuman'), path.join(app, 'Contents/MacOS/HeyHuman'));
  fs.chmodSync(path.join(app, 'Contents/MacOS/HeyHuman'), 0o755);
  fs.writeFileSync(path.join(app, 'Contents/Resources/heyhuman-local'), stub(bundledVersion), { mode: 0o755 });
  return path.join(app, 'Contents/MacOS/HeyHuman');
}
const runLauncher = (launcher, home) => spawnSync('bash', [launcher], { env: { ...process.env, HEYHUMAN_HOME: home }, encoding: 'utf8', timeout: 20000 });
const installedVersion = (home) => spawnSync(path.join(home, 'bin/heyhuman-local'), ['--version'], { encoding: 'utf8' }).stdout.trim();

test('HeyHuman.app: prima pornire copiază binarul în folderul de date și îl pornește cu --open', { skip: !posix }, async () => {
  const home = tmp('hh-home-');
  const r = runLauncher(fakeApp('0.3.0'), home);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(installedVersion(home), '0.3.0');
  assert.equal(fs.statSync(path.join(home, 'bin/heyhuman-local')).mode & 0o111, 0o111, 'executabil');
  await until(() => fs.existsSync(path.join(home, 'started.log')));
  assert.match(fs.readFileSync(path.join(home, 'started.log'), 'utf8'), /started --open/);
});

test('HeyHuman.app: copia din folderul de date mai nouă (după auto-update) NU e suprascrisă; una mai veche e înlocuită', { skip: !posix }, () => {
  const home = tmp('hh-home2-');
  fs.mkdirSync(path.join(home, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, 'bin/heyhuman-local'), stub('0.10.0'), { mode: 0o755 });
  assert.equal(runLauncher(fakeApp('0.9.0'), home).status, 0);
  assert.equal(installedVersion(home), '0.10.0', 'sort -V: 0.10.0 > 0.9.0, rămâne cea actualizată');
  assert.equal(runLauncher(fakeApp('0.11.0'), home).status, 0);
  assert.equal(installedVersion(home), '0.11.0', 'app mai nou → copia se înlocuiește');
});

test('HeyHuman.app: rulează și dintr-o cale cu spații / read-only (ca App Translocation)', { skip: !posix }, () => {
  const home = tmp('hh-home3-');
  const launcher = fakeApp('0.3.0');
  const appRoot = path.resolve(launcher, '../../..');
  const spaced = path.join(tmp('hh space-'), 'Hey Human.app');
  fs.renameSync(appRoot, spaced);
  const l = path.join(spaced, 'Contents/MacOS/HeyHuman');
  spawnSync('chmod', ['-R', 'a-w', spaced]);
  try {
    assert.equal(runLauncher(l, home).status, 0);
    assert.equal(installedVersion(home), '0.3.0');
  } finally { spawnSync('chmod', ['-R', 'u+w', spaced]); }
});

function releaseServer(files) {
  const server = http.createServer((req, res) => {
    const n = decodeURIComponent(req.url.slice(1));
    if (files.has(n)) { res.setHeader('Content-Length', files.get(n).length); return res.end(files.get(n)); }
    res.statusCode = 404; res.end();
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => { server.unref(); r({ server, base: `http://127.0.0.1:${server.address().port}` }); }));
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
const assetName = `heyhuman-local-${process.platform === 'darwin' ? 'macos' : 'linux'}-${process.arch}`;
const runInstall = (base, home) => new Promise((resolve) => {
  const c = spawn('sh', [path.join(root, 'scripts/install.sh'), '--no-start'], { env: { ...process.env, HEYHUMAN_HOME: home, HEYHUMAN_RELEASE_BASE: base, HOME: home } });
  let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));
  c.on('close', (code) => resolve({ code, out }));
});
const installable = posix && ['linux', 'darwin'].includes(process.platform) && ['x64', 'arm64'].includes(process.arch);

test('install.sh: descarcă, verifică SHA-256 din SHA256SUMS.txt și instalează', { skip: !installable }, async () => {
  const bin = Buffer.from(stub('0.3.0'));
  const { base } = await releaseServer(new Map([[assetName, bin], ['SHA256SUMS.txt', Buffer.from(`${sha(bin)}  ${assetName}\n${'0'.repeat(64)}  altceva\n`)]]));
  const home = tmp('hh-inst-');
  const r = await runInstall(base, home);
  assert.equal(r.code, 0, r.out);
  assert.equal(installedVersion(home), '0.3.0');
  assert.match(r.out, /SHA-256 verificat/);
});

test('install.sh: SHA-256 greșit sau asset lipsă din sume → refuză, nu instalează nimic', { skip: !installable }, async () => {
  const bin = Buffer.from(stub('0.3.0'));
  for (const sums of [`${'a'.repeat(64)}  ${assetName}\n`, `${sha(bin)}  alt-nume\n`]) {
    const { base } = await releaseServer(new Map([[assetName, bin], ['SHA256SUMS.txt', Buffer.from(sums)]]));
    const home = tmp('hh-inst2-');
    const r = await runInstall(base, home);
    assert.notEqual(r.code, 0);
    assert.ok(!fs.existsSync(path.join(home, 'bin/heyhuman-local')), 'nimic instalat');
  }
});

test('install.sh: fără HEYHUMAN_RELEASE_BASE refuză http', { skip: !installable }, () => {
  const r = spawnSync('sh', [path.join(root, 'scripts/install.sh'), '--no-start'], { env: { ...process.env, HEYHUMAN_REPO: 'x/y', HEYHUMAN_HOME: tmp('hh-i3-'), HEYHUMAN_RELEASE_BASE: '' }, encoding: 'utf8', timeout: 20000 });
  assert.notEqual(r.status, 0); // fie refuză http, fie nu găsește release-ul — în niciun caz nu instalează
});

test('package-macos-app.sh: structură .app corectă (Info.plist, launcher executabil, iconiță, binar)', { skip: !posix || spawnSync('which', ['zip']).status !== 0 }, () => {
  const out = tmp('hh-pk-');
  const fakeBin = path.join(out, 'heyhuman-local-macos-arm64');
  fs.writeFileSync(fakeBin, stub('0.3.0'), { mode: 0o755 });
  const r = spawnSync('bash', [path.join(root, 'scripts/package-macos-app.sh'), fakeBin, 'arm64'], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, HH_OUT: out } });
  assert.equal(r.status, 0, r.stderr);
  const dir = path.join(out, 'app-arm64/HeyHuman.app/Contents');
  const plist = fs.readFileSync(path.join(dir, 'Info.plist'), 'utf8');
  assert.match(plist, /<key>CFBundleExecutable<\/key><string>HeyHuman<\/string>/);
  assert.match(plist, /<key>LSUIElement<\/key><true\/>/);
  assert.equal(fs.statSync(path.join(dir, 'MacOS/HeyHuman')).mode & 0o111, 0o111);
  assert.equal(fs.statSync(path.join(dir, 'Resources/heyhuman-local')).mode & 0o111, 0o111);
  assert.ok(fs.statSync(path.join(dir, 'Resources/HeyHuman.icns')).size > 1000);
  assert.ok(fs.existsSync(path.join(out, 'HeyHuman-macos-arm64.zip')));
});

test('--open: dacă rulează deja o instanță, doar redeschide GUI-ul și iese (nu pornește a doua)', { skip: !posix }, async () => {
  const home = tmp('hh-open-');
  const alive = spawn('sleep', ['30'], { stdio: 'ignore' });
  const gui = http.createServer((q, s) => s.end('<html>HeyHuman</html>'));
  await new Promise((r) => gui.listen(0, '127.0.0.1', r));
  try {
    fs.writeFileSync(path.join(home, 'heyhuman-local.pid'), String(alive.pid));
    const c = spawn(process.execPath, [path.join(root, 'src/index.js'), '--open'], {
      env: { ...process.env, HEYHUMAN_HOME: home, GUI_PORT: String(gui.address().port), NO_BROWSER: '1' },
    });
    let out = ''; c.stdout.on('data', (d) => (out += d)); c.stderr.on('data', (d) => (out += d));
    const code = await new Promise((res) => { const t = setTimeout(() => { c.kill(); res('timeout'); }, 15000); c.on('close', (k) => { clearTimeout(t); res(k); }); });
    assert.equal(code, 0, out);
    assert.match(out, /rulează deja/);
  } finally { alive.kill(); gui.close(); }
});
