/** Canale (Telegram/Matrix): hub, alegerea canalului per apel, starea owner-ului, GUI Matrix, config. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOwnerState } from '../src/services/owner.js';
import { createChannelHub } from '../src/services/channels.js';
import { pickTargets, ChannelError } from '../src/mcp/tools/shared.js';
import { registerSendMessage } from '../src/mcp/tools/send-message.js';
import { registerWaitForReply } from '../src/mcp/tools/wait-for-reply.js';
import { createMessageStore } from '../src/services/message-store.js';
import { createGuiServer } from '../src/gui/server.js';
import { loadConfig } from '../src/config.js';
import { parseCommand } from '../src/services/matrix-channel.js';
import { createRuntime } from '../src/runtime.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const fakeServer = () => { const tools = {}; return { tools, registerTool(n, _d, h) { tools[n] = h; } }; };
const parse = (r) => JSON.parse(r.content[0].text);

function setup({ telegram = true, matrix = true } = {}) {
  const state = createOwnerState({ matrixOwnerId: '@me:hs.test' });
  state.claim({ telegramId: 1, chatId: 100 });
  state.setMatrixChatId('!room:hs.test');
  const sent = [];
  const mk = (name) => ({ async sendMessage(a) { sent.push([name, a]); return { message_id: 'm1' }; } });
  const hub = createChannelHub({ state });
  hub.set('telegram', { configured: telegram, sender: telegram ? mk('telegram') : null, account: '@bot' });
  hub.set('matrix', { configured: matrix, sender: matrix ? mk('matrix') : null, account: '@hh:hs.test' });
  return { state, hub, sent };
}

test('hub: implicit = singurul canal; cu două, cel ales; oprit de owner → rămâne celălalt', () => {
  const a = setup({ matrix: false });
  assert.equal(a.hub.defaultChannel(), 'telegram');
  const b = setup();
  assert.equal(b.hub.defaultChannel(), 'telegram');
  b.state.setDefaultChannel('matrix');
  assert.equal(b.hub.defaultChannel(), 'matrix');
  b.state.setEnabled('matrix', false);
  assert.equal(b.hub.defaultChannel(), 'telegram');
  assert.deepEqual(b.hub.list().map((c) => [c.channel, c.enabled, c.running]), [['telegram', true, true], ['matrix', false, true]]);
});

test('pickTargets: canal explicit, fără mutare tăcută, erori clare', () => {
  const { state, hub } = setup();
  assert.equal(pickTargets({ state, hub }, 'matrix')[0].channel, 'matrix');
  assert.equal(pickTargets({ state, hub }, 'telegram')[0].chatId, 100);
  assert.deepEqual(pickTargets({ state, hub }, 'any', { any: true }).map((t) => t.channel), ['telegram', 'matrix']);
  assert.throws(() => pickTargets({ state, hub }, 'any'), ChannelError); // „any” doar la citire
  assert.throws(() => pickTargets({ state, hub }, 'signal'), /Unknown channel/);
  // canal căzut (configurat, dar fără sender) → eroare, nu fallback
  hub.set('matrix', { sender: null, error: 'server down' });
  assert.throws(() => pickTargets({ state, hub }, 'matrix'), /not running.*server down/);
  state.setDefaultChannel('matrix');
  assert.throws(() => pickTargets({ state, hub }), /not running/);
  // citirea merge și cât canalul e căzut
  assert.equal(pickTargets({ state, hub }, 'matrix', { read: true })[0].sender, null);
  // canal neconfigurat / oprit
  const t = setup({ matrix: false });
  assert.throws(() => pickTargets({ state: t.state, hub: t.hub }, 'matrix'), /not set up/);
  t.state.setEnabled('telegram', false);
  assert.throws(() => pickTargets({ state: t.state, hub: t.hub }), /No channel is set up/);
});

test('send_message: ajunge pe UN singur canal, cel cerut', async () => {
  const { state, hub, sent } = setup();
  const server = fakeServer();
  registerSendMessage(server, { state, hub, routes: null });
  assert.equal(parse(await server.tools.send_message({ text: 'a', channel: 'matrix' }, {})).channel, 'matrix');
  assert.deepEqual(sent.map((s) => s[0]), ['matrix']);
  assert.equal(parse(await server.tools.send_message({ text: 'b' }, {})).channel, 'telegram');
  assert.deepEqual(sent.map((s) => s[0]), ['matrix', 'telegram']);
});

test('wait_for_reply: „any" combină canalele și etichetează mesajele', async () => {
  const { state, hub } = setup();
  const messages = createMessageStore();
  messages.add({ chatId: 100, fromUserId: 1, text: 'din telegram', contentType: 'text' });
  messages.add({ chatId: '!room:hs.test', fromUserId: '@me:hs.test', text: 'din matrix', contentType: 'text' });
  const server = fakeServer();
  registerWaitForReply(server, { messages, state, hub, pollMs: 5 });
  const out = parse(await server.tools.wait_for_reply({ channel: 'any', timeout_seconds: 2 }, { sessionId: 's' }));
  assert.deepEqual(out.messages.map((m) => [m.channel, m.text]), [['telegram', 'din telegram'], ['matrix', 'din matrix']]);
  // doar matrix
  const only = parse(await server.tools.wait_for_reply({ channel: 'matrix', timeout_seconds: 1, after_id: 0 }, { sessionId: 's2' }));
  assert.deepEqual(only.messages.map((m) => m.channel), ['matrix']);
});

test('owner: setările de canal (Matrix) supraviețuiesc restartului', () => {
  const file = path.join(tmp('hh-own-'), 'state.json');
  const a = createOwnerState({ persistFile: file, matrixOwnerId: '@me:hs.test' });
  a.setMatrixChatId('!r:hs.test'); a.setMatrixWelcomed(); a.setEnabled('telegram', false); a.setDefaultChannel('matrix');
  const b = createOwnerState({ persistFile: file, matrixOwnerId: '@me:hs.test' });
  assert.equal(b.matrixChatId, '!r:hs.test');
  assert.equal(b.matrixWelcomed, true);
  assert.equal(b.isEnabled('telegram'), false);
  assert.equal(b.defaultChannel, 'matrix');
  assert.ok(b.isMatrixOwner('@ME:hs.test'));
  assert.ok(!b.isMatrixOwner('@evil:hs.test'));
  // fișier vechi (fără câmpurile noi) rămâne valid
  fs.writeFileSync(file, '{"ownerUserId":5,"ownerChatId":7,"language":"ro","repliesEnabled":true}\n');
  const c = createOwnerState({ persistFile: file });
  assert.equal(c.userId, 5); assert.equal(c.matrixChatId, null); assert.equal(c.isEnabled('matrix'), true);
  if (process.platform !== 'win32') { a.setMatrixChatId('!x:hs.test'); assert.equal(fs.statSync(file).mode & 0o077, 0); }
});

test('config: Matrix-only (fără BOT_TOKEN) e valid; fără niciun canal → eroare', () => {
  const base = { MCP_API_KEY: 'k' };
  assert.throws(() => loadConfig(base), /BOT_TOKEN/);
  const c = loadConfig({ ...base, MATRIX_HOMESERVER: 'matrix.org', MATRIX_USER: 'bot', MATRIX_OWNER: '@me:matrix.org' });
  assert.equal(c.botToken, null);
  assert.equal(c.matrix.owner, '@me:matrix.org');
});

test('Matrix: comenzile au prefix ! (nu /)', () => {
  assert.deepEqual(parseCommand('!replies off'), { cmd: 'replies', args: 'off' });
  assert.equal(parseCommand('/start'), null);
  assert.equal(parseCommand('!nimic'), null);
});

test('runtime.setMatrix: validează intrarea înainte de orice rețea; parola nu apare în erori', async () => {
  const home = tmp('hh-rt-');
  const rt = createRuntime({ logger, env: { HEYHUMAN_HOME: home, PORT: '0', MCP_TRANSPORT: 'http' } });
  await assert.rejects(rt.setMatrix({ homeserver: 'matrix.org', user: 'bot', password: 'SECRETPW', owner: 'nu-e-cont' }), (e) => e.code === 'bad_owner' && !/SECRETPW/.test(String(e.message)));
  await assert.rejects(rt.setMatrix({ homeserver: 'matrix.org', user: '', password: 'x', owner: '@a:b.c' }), (e) => e.code === 'bad_user');
  await assert.rejects(rt.setMatrix({ homeserver: 'matrix.org', user: 'bot', password: '', owner: '@a:b.c' }), (e) => e.code === 'needs_password');
  // http:// către un server public se refuză (HTTPS obligatoriu)
  await assert.rejects(rt.setMatrix({ homeserver: 'http://matrix.example.org', user: 'bot', password: 'x', owner: '@a:b.c' }), (e) => /insecure|HH_INSECURE/.test(`${e.code}${e.errcode}`));
  assert.equal(fs.existsSync(path.join(home, '.env')), false, 'configurație respinsă → nimic salvat');
  await rt.stop();
});

test('GUI: /api/matrix nu returnează și nu loghează parola; erorile sunt coduri scurte', async () => {
  const logs = [];
  const lg = { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m), debug() {} };
  let got = null;
  const runtime = {
    status: () => ({ state: 'running', tokenSet: false, bot: {}, transport: 'http', port: 3000, channels: [], matrix: { configured: false } }),
    apiKey: () => 'k'.repeat(48),
    setMatrix: async (a) => { got = a; if (a.password === 'bad') { const e = new Error('M_FORBIDDEN detalii interne'); e.errcode = 'M_FORBIDDEN'; throw e; } return { account: '@hh:hs.test' }; },
    removeMatrix: async () => {}, setChannelEnabled: async () => {}, setDefaultChannel: () => {},
  };
  const gui = createGuiServer({ runtime, logger: lg, autostart: { state: async () => ({ installed: false, platform: 'linux' }), apply: async () => {} } });
  const port = await gui.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const csrf = (await (await fetch(base + '/')).text()).match(/const CSRF="([a-f0-9]+)"/)[1];
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'X-HH-Token': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  const ok = await post('/api/matrix', { homeserver: 'matrix.org', user: 'bot', password: 'TOPSECRETPW', owner: '@me:matrix.org' });
  assert.equal(ok.status, 200);
  const okBody = await ok.text();
  assert.doesNotMatch(okBody, /TOPSECRETPW/);
  assert.equal(got.password, 'TOPSECRETPW');
  const bad = await post('/api/matrix', { homeserver: 'matrix.org', user: 'bot', password: 'bad', owner: '@me:matrix.org' });
  assert.equal(bad.status, 401);
  assert.deepEqual(await bad.json(), { error: 'wrong_password' });
  assert.ok(!logs.join('\n').includes('TOPSECRETPW'), 'parola nu apare în loguri');
  assert.equal((await post('/api/channel', { channel: 'matrix', enabled: false })).status, 200);
  assert.equal((await post('/api/channel', { channel: 'signal' })).status, 400);
  await gui.close();
});
