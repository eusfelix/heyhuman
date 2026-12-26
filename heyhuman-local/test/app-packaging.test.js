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
import { isAppBundleExec, launchFromApp } from '../src/app-launcher.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const posix = process.platform !== 'win32';
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return; await sleep(50); } throw new Error('timeout'); };
const stub = (version) => `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${version}; exit 0; fi\necho "started $@" >> "$HEYHUMAN_HOME/started.log"\n`;

function fakeAppExec(version) {
  const dir = path.join(tmp('hh-app-'), 'Hey Human.app', 'Contents', 'MacOS'); // cu spațiu, ca în Applications
  fs.mkdirSync(dir, { recursive: true });
  const exec = path.join(dir, 'HeyHuman');
  fs.writeFileSync(exec, stub(version), { mode: 0o755 });
  return exec;
}
const installedVersion = (home) => spawnSync(path.join(home, 'bin/heyhuman-local'), ['--version'], { encoding: 'utf8' }).stdout.trim();
const launch = (exec, home, version) => launchFromApp({ execPath: exec, version, dataDir: home, env: { ...process.env, HEYHUMAN_HOME: home } });

test('isAppBundleExec: recunoaște executabilul dintr-un .app, nu un binar obișnuit', () => {
  assert.ok(isAppBundleExec('/Applications/HeyHuman.app/Contents/MacOS/HeyHuman'));
  assert.ok(isAppBundleExec('/private/var/folders/x/AppTranslocation/ABC/d/HeyHuman.app/Contents/MacOS/HeyHuman'));
  assert.ok(isAppBundleExec('/Users/a b/Hey Human.app/Contents/MacOS/HeyHuman'));
  assert.ok(!isAppBundleExec('/Users/me/.heyhuman-local/bin/heyhuman-local'));
  assert.ok(!isAppBundleExec('/usr/local/bin/node'));
});

test('HeyHuman.app: prima pornire copiază binarul în folderul de date și îl pornește cu --open', { skip: !posix }, async () => {
  const home = tmp('hh-home-');
  const r = await launch(fakeAppExec('0.3.0'), home, '0.3.0');
  assert.equal(r.installed, true);
  assert.equal(installedVersion(home), '0.3.0');
  assert.equal(fs.statSync(path.join(home, 'bin/heyhuman-local')).mode & 0o111, 0o111, 'executabil');
  assert.ok(!fs.existsSync(path.join(home, 'bin/heyhuman-local.new')), 'fără fișier temporar rămas');
  await until(() => fs.existsSync(path.join(home, 'started.log')));
  assert.match(fs.readFileSync(path.join(home, 'started.log'), 'utf8'), /started --open/);
});

test('HeyHuman.app: a doua pornire nu mai copiază; copia mai nouă (după auto-update) nu e suprascrisă; una mai veche e înlocuită', { skip: !posix }, async () => {
  const home = tmp('hh-home2-');
  assert.equal((await launch(fakeAppExec('0.3.0'), home, '0.3.0')).installed, true);
  assert.equal((await launch(fakeAppExec('0.3.0'), home, '0.3.0')).installed, false, 'aceeași versiune: nu copiază');
  fs.writeFileSync(path.join(home, 'bin/heyhuman-local'), stub('0.10.0'), { mode: 0o755 });
  assert.equal((await launch(fakeAppExec('0.9.0'), home, '0.9.0')).installed, false);
  assert.equal(installedVersion(home), '0.10.0', '0.10.0 > 0.9.0: rămâne cea actualizată');
  assert.equal((await launch(fakeAppExec('0.11.0'), home, '0.11.0')).installed, true);
  assert.equal(installedVersion(home), '0.11.0', 'app mai nou → copia se înlocuiește');
});

test('HeyHuman.app: copie care nu pornește (stricată) → se înlocuiește', { skip: !posix }, async () => {
  const home = tmp('hh-home3-');
  fs.mkdirSync(path.join(home, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, 'bin/heyhuman-local'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.equal((await launch(fakeAppExec('0.3.0'), home, '0.3.0')).installed, true);
  assert.equal(installedVersion(home), '0.3.0');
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

test('package-macos-app.sh: structură .app corectă (Info.plist, executabil = binarul SEA, iconiță, zip)', { skip: !posix || spawnSync('which', ['zip']).status !== 0 }, () => {
  const out = tmp('hh-pk-');
  const fakeBin = path.join(out, 'heyhuman-local-macos-arm64');
  fs.writeFileSync(fakeBin, stub('0.3.0'), { mode: 0o755 });
  const r = spawnSync('bash', [path.join(root, 'scripts/package-macos-app.sh'), fakeBin, 'arm64'], { cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, HH_OUT: out, HH_NO_SIGN: '1' } });
  assert.equal(r.status, 0, r.stderr);
  const dir = path.join(out, 'app-arm64/HeyHuman.app/Contents');
  const plist = fs.readFileSync(path.join(dir, 'Info.plist'), 'utf8');
  assert.match(plist, /<key>CFBundleExecutable<\/key><string>HeyHuman<\/string>/);
  assert.match(plist, /<key>LSUIElement<\/key><true\/>/);
  assert.equal(fs.statSync(path.join(dir, 'MacOS/HeyHuman')).mode & 0o111, 0o111);
  assert.equal(fs.readFileSync(path.join(dir, 'MacOS/HeyHuman'), 'utf8'), stub('0.3.0'), 'executabilul principal = binarul (nu un script launcher)');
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
