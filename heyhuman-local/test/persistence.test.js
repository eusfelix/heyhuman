// Ce trebuie să rămână la restart / update / rollback / reinstalare (fără --purge):
// tokenul Telegram, ownerul revendicat, limba, /replies, cheia MCP și adresa de bind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createOwnerState } from '../src/services/owner.js';
import { createRuntime } from '../src/runtime.js';
import { applyUpdate } from '../src/update/apply.js';
import { startFakeTelegram } from './helpers/fake-telegram.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timeout'); };
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sha = (b) => createHash('sha256').update(b).digest('hex');
function envFromFile(file, base) {
  const env = { ...base };
  for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) env[m[1]] = m[2]; }
  return env;
}

test('owner: owner, chat, limbă și /replies supraviețuiesc unei reporniri', () => {
  const file = path.join(tmp('hh-own-'), 'state.json');
  const a = createOwnerState({ persistFile: file });
  a.claim({ telegramId: 111, chatId: 555 });
  a.setLanguage('ro');
  a.setRepliesEnabled(false);
  const b = createOwnerState({ persistFile: file }); // „proces nou”
  assert.equal(b.userId, 111);
  assert.equal(b.chatId, 555);
  assert.equal(b.language, 'ro');
  assert.equal(b.repliesEnabled, false);
  assert.equal(b.claim({ telegramId: 222 }).reason, 'already_owned', 'ownerul rămâne blocat și după restart');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0, 'state.json doar pentru owner');
});

test('owner: OWNER_TELEGRAM_ID din env bate ce e salvat; fișier lipsă/stricat → pornește curat', () => {
  const dir = tmp('hh-own2-');
  const file = path.join(dir, 'state.json');
  createOwnerState({ persistFile: file }).claim({ telegramId: 111, chatId: 1 });
  assert.equal(createOwnerState({ ownerTelegramId: 999, persistFile: file }).userId, 999);
  fs.writeFileSync(file, '{nu e json');
  assert.equal(createOwnerState({ persistFile: file }).userId, null);
  assert.equal(createOwnerState({ persistFile: path.join(dir, 'nu-exista.json') }).repliesEnabled, true);
});

test('runtime: repornire (ca după update/restart) păstrează token, owner, cheie MCP și bind', async () => {
  const tg = await startFakeTelegram();
  const prev = process.env.TELEGRAM_API_ROOT;
  process.env.TELEGRAM_API_ROOT = tg.root;
  const home = tmp('hh-persist-');
  const base = { HEYHUMAN_HOME: home, PORT: '0' };
  let rt = createRuntime({ logger, env: { ...base } });
  try {
    await rt.start();
    await rt.setToken('123456789:FAKE_TOKEN_FOR_TEST_ONLY');
    await until(() => rt.status().state === 'running');
    tg.say('/start');
    await until(() => rt.status().ownerClaimed);
    rt.saveEnvVar('HOST', '127.0.0.1');
    rt.saveEnvVar('GUI_HOST', '127.0.0.1');
    const key = rt.apiKey();
    const envBefore = fs.readFileSync(path.join(home, '.env'), 'utf8');
    await rt.stop();

    // proces nou: index.js încarcă .env în env (dotenv), restul vine din folderul de date
    rt = createRuntime({ logger, env: envFromFile(path.join(home, '.env'), base) });
    await rt.start();
    await until(() => rt.status().state === 'running');
    assert.equal(rt.status().bot.username, 'heyhuman_demo_bot', 'tokenul a rămas');
    assert.equal(rt.status().ownerClaimed, true, 'ownerul a rămas, fără /start nou');
    assert.equal(rt.apiKey(), key, 'cheia MCP a rămas');
    assert.equal(fs.readFileSync(path.join(home, '.env'), 'utf8'), envBefore, '.env (token, HOST, GUI_HOST) neatins');
  } finally {
    await rt.stop();
    await tg.close();
    if (prev === undefined) delete process.env.TELEGRAM_API_ROOT; else process.env.TELEGRAM_API_ROOT = prev;
  }
});

function snapshot(dir, prefix = '') {
  const out = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) Object.assign(out, snapshot(p, `${prefix}${e.name}/`));
    else out[`${prefix}${e.name}`] = sha(fs.readFileSync(p));
  }
  return out;
}

test('update și rollback nu ating folderul de date (token, owner, cheie, bind)', async () => {
  const home = tmp('hh-data-');
  fs.writeFileSync(path.join(home, '.env'), 'BOT_TOKEN=123456789:FAKE_TOKEN_FOR_TEST_ONLY\nHOST=10.8.0.1\nGUI_HOST=10.8.0.1\n', { mode: 0o600 });
  fs.writeFileSync(path.join(home, 'mcp-api-key'), 'a'.repeat(48) + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(home, 'state.json'), '{"ownerUserId":111,"ownerChatId":555,"language":"ro","repliesEnabled":false}\n');
  // Sesiunea Matrix + cheile de criptare (device-ul botului) trebuie să supraviețuiască update-ului/rollback-ului.
  fs.mkdirSync(path.join(home, 'matrix'), { mode: 0o700 });
  for (const f of ['session.json', 'sync.json', 'crypto.idb', 'store.key']) fs.writeFileSync(path.join(home, 'matrix', f), `data-${f}`, { mode: 0o600 });
  const before = snapshot(home);
  assert.ok(before['matrix/session.json'] && before['matrix/crypto.idb'] && before['matrix/store.key']);

  const files = new Map([['heyhuman-local.mjs', Buffer.from('console.log("9.9.9");')]]);
  const server = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/repos/eusfelix/heyhuman/releases/latest') {
      files.set('SHA256SUMS.txt', Buffer.from(`${sha(files.get('heyhuman-local.mjs'))}  heyhuman-local.mjs\n`));
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ tag_name: 'v9.9.9', html_url: `${base}/rel`, body: '', draft: false, prerelease: false,
        assets: [...files.keys()].map((n) => ({ name: n, browser_download_url: `${base}/dl/${n}`, size: files.get(n).length })) }));
    }
    const m = req.url.match(/^\/dl\/(.+)$/);
    if (m && files.has(m[1])) return res.end(files.get(m[1]));
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref();
  const env = { HEYHUMAN_UPDATE_API: `http://127.0.0.1:${server.address().port}`, HEYHUMAN_HOME: home };
  const appDir = tmp('hh-app-');
  const file = path.join(appDir, 'heyhuman-local.mjs');
  const mk = () => { fs.writeFileSync(file, 'console.log("0.2.0");'); return { kind: 'mjs', file, cmd: process.execPath, args: [file], asset: 'heyhuman-local.mjs' }; };
  try {
    await applyUpdate({ target: mk(), current: '0.2.0', restarter: { restart: async () => {} }, health: async () => true, env });
    assert.deepEqual(snapshot(home), before, 'update reușit: datele neschimbate');
    await assert.rejects(applyUpdate({ target: mk(), current: '0.2.0', restarter: { restart: async () => {} }, health: async () => false, env }), /am revenit/);
    assert.deepEqual(snapshot(home), before, 'rollback: datele neschimbate');
  } finally { server.close(); }
});

test('Docker: datele stau pe volum (HEYHUMAN_HOME=/data) și compose are volumul', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const df = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const dc = fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');
  assert.match(df, /HEYHUMAN_HOME=\/data/);
  assert.match(df, /VOLUME \/data/);
  assert.match(dc, /- data:\/data/);
  assert.match(dc, /^volumes:\s*\n\s+data:/m);
});
