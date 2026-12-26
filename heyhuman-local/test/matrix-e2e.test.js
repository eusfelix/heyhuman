/**
 * E2E pe un homeserver Matrix REAL (Synapse local), cu criptare, prin runtime-ul complet:
 *   MATRIX_TEST_HOMESERVER=http://localhost:18008 MATRIX_TEST_BOT=bot:botpass123 \
 *   MATRIX_TEST_ALICE=alice:alicepass123 node --test test/matrix-e2e.test.js
 * Fără variabile, testul e sărit. Acoperă: configurare din GUI (parola nu se salvează), invitație către owner,
 * chat criptat în ambele sensuri, ask_question prin reacție, `channel` (fără mutare tăcută pe alt canal),
 * restart/update (același device, sesiune păstrată, mesaje decriptabile).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntime } from '../src/runtime.js';
import { createMatrixClient } from '../src/matrix/client.js';
import { registerSendMessage } from '../src/mcp/tools/send-message.js';
import { registerWaitForReply } from '../src/mcp/tools/wait-for-reply.js';
import { registerAskQuestion } from '../src/mcp/tools/ask-question.js';
import { registerGetMe } from '../src/mcp/tools/get-me.js';

const HS = process.env.MATRIX_TEST_HOMESERVER;
const creds = (v) => (process.env[v] ?? '').split(':');
const skip = !HS || !process.env.MATRIX_TEST_BOT || !process.env.MATRIX_TEST_ALICE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await wait(150); }
}
const fakeServer = () => { const tools = {}; return { tools, registerTool(n, _d, h) { tools[n] = h; } }; };
const step = (m) => process.env.MX_STEPS && console.log('STEP', m);
const parse = (r) => JSON.parse(r.content[0].text);

function readAll(dir) {
  let out = '';
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out += readAll(p); else out += fs.readFileSync(p).toString('latin1');
  }
  return out;
}

test('heyhuman-local Matrix: configurare, E2EE, canal, restart păstrează sesiunea', { skip, timeout: 240000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-local-mx-'));
  const [botUser, botPass] = creds('MATRIX_TEST_BOT');
  const [aliceUser, alicePass] = creds('MATRIX_TEST_ALICE');
  const logger = { info() {}, warn: (...a) => console.log('[warn]', ...a), error: (...a) => console.log('[error]', ...a), debug() {} };
  const serverName = new URL(HS).hostname === 'localhost' ? 'localhost' : new URL(HS).hostname;
  const owner = `@${aliceUser}:${serverName}`;

  const alice = createMatrixClient({ homeserver: HS, user: aliceUser, password: alicePass, stateDir: path.join(home, 'alice-state'), storeName: 'st-alice', logger });
  const inbox = [];
  alice.on('message', (m) => inbox.push(m));
  alice.on('invite', async (inv) => { try { await alice.joinRoom(inv.roomId); } catch { /* invitație veche */ } });
  await alice.start();

  const env = { HEYHUMAN_HOME: home, PORT: '0', MCP_TRANSPORT: 'http', MCP_API_KEY: 'k'.repeat(32), HOST: '127.0.0.1' };
  let rt = createRuntime({ logger, env });
  try {
    await rt.start();
    assert.equal(rt.status().state, 'needs_token');

    step('1');
    // 1) Configurare din GUI: homeserver + cont + parolă + contul tău.
    const out = await rt.setMatrix({ homeserver: HS, user: botUser, password: botPass, owner });
    assert.match(out.account, new RegExp(`^@${botUser}:`));
    const st = rt.status();
    assert.equal(st.state, 'running');
    assert.deepEqual(st.channels.filter((c) => c.configured).map((c) => c.channel), ['matrix']);
    assert.ok(st.channels.find((c) => c.channel === 'matrix').default, 'singurul canal e implicit');
    const deviceId = rt.handle.matrix.client.deviceId;
    // verificare automată: botul își semnează singur device-ul, GUI-ul o arată, iar alt client îl vede semnat de proprietar
    assert.equal(rt.status().matrix.verification, 'ok');
    const seenBy = await alice.deviceTrust(st.matrix.account ?? `@${botUser}:${serverName}`, deviceId);
    assert.equal(seenBy?.crossSignedByOwner, true, 'alt client vede device-ul semnat (fără avertisment de „neverificat")');

    // Parola nu e nicăieri pe disc (nici în .env, nici în sesiune/stare/cheile criptografice).
    assert.ok(!readAll(home).includes(botPass), 'parola nu trebuie scrisă pe disc');
    assert.match(fs.readFileSync(path.join(home, '.env'), 'utf8'), /MATRIX_OWNER=@alice/);

    step('2');
    // 2) Ownerul a primit invitația; scrie „salut” → primește bun-venit.
    const deps = rt.handle.deps;
    await until(() => deps.state.matrixChatId);
    const room = deps.state.matrixChatId;
    step('room '+room);
    await until(() => alice.roomInfo(room)?.encrypted !== undefined && alice.roomInfo(room));
    step('alice joined');
    await alice.sendText(room, 'salut');
    step('alice sent');
    await until(() => inbox.find((m) => m.roomId === room && /Gata|All set/i.test(m.text ?? '')));
    // mesajul ownerului a ajuns la agent
    const server = fakeServer();
    registerSendMessage(server, deps); registerWaitForReply(server, deps); registerAskQuestion(server, deps); registerGetMe(server, deps);
    const got = parse(await server.tools.wait_for_reply({ timeout_seconds: 10, channel: 'any' }, { sessionId: 's1' }));
    assert.equal(got.messages[0].text, 'salut');
    assert.equal(got.messages[0].channel, 'matrix');

    step('3');
    // 3) Agentul trimite (default = Matrix) și ownerul citește (criptat).
    const sent = parse(await server.tools.send_message({ text: 'Salut de la agent' }, { sessionId: 's1' }));
    assert.equal(sent.channel, 'matrix');
    await until(() => inbox.find((m) => m.text === 'Salut de la agent'));

    step('4');
    // 4) Canal cerut care nu e configurat → eroare clară, nimic trimis (fără mutare tăcută).
    const before = inbox.length;
    const bad = await server.tools.send_message({ text: 'nu trebuie să ajungă', channel: 'telegram' }, { sessionId: 's1' });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /Telegram/);
    await wait(1500);
    assert.equal(inbox.length, before, 'niciun mesaj nu a fost mutat pe alt canal');

    step('5');
    // 5) get_me listează canalele active.
    const me = parse(await server.tools.get_me({}));
    assert.deepEqual(me.channels.map((c) => [c.channel, c.active]), [['matrix', true]]);

    step('6');
    // 6) ask_question: ownerul răspunde cu reacția 2️⃣.
    const qp = server.tools.ask_question({ question: 'Deploy?', options: ['Da', 'Nu'], timeout_seconds: 30 }, { sessionId: 's1' });
    const qmsg = await until(() => inbox.find((m) => /Deploy\?/.test(m.text ?? '')));
    await wait(1500); // lasă botul să pună reacțiile
    await alice.react(room, qmsg.eventId, '2\uFE0F\u20E3');
    const ans = parse(await qp);
    assert.equal(ans.answered, true);
    assert.equal(ans.answer.option, 'Nu');
    assert.equal(ans.channel, 'matrix');

    step('7');
    // 7) „Update”/restart: același folder → aceeași sesiune/dispozitiv, fără parolă, mesaje decriptabile.
    await rt.stop();
    const env2 = { HEYHUMAN_HOME: home, PORT: '0', MCP_TRANSPORT: 'http', MCP_API_KEY: 'k'.repeat(32), HOST: '127.0.0.1' };
    for (const line of fs.readFileSync(path.join(home, '.env'), 'utf8').split('\n')) {
      const m = /^([A-Z_]+)=(.*)$/.exec(line); if (m) env2[m[1]] = m[2];
    }
    assert.ok(!('MATRIX_PASSWORD' in env2));
    rt = createRuntime({ logger, env: env2 });
    await rt.start();
    await until(() => rt.handle?.hub.sender('matrix'), 30000);
    assert.equal(rt.handle.matrix.client.deviceId, deviceId, 'același device după restart');
    assert.equal(rt.handle.deps.state.matrixChatId, room, 'camera destinație păstrată');
    const server2 = fakeServer();
    registerSendMessage(server2, rt.handle.deps);
    await server2.tools.send_message({ text: 'după restart' }, { sessionId: 's2' });
    await until(() => inbox.find((m) => m.text === 'după restart'));
    // și mesajele ownerului se decriptează în continuare
    await alice.sendText(room, 'tu mă auzi?');
    await until(() => rt.handle.deps.messages.list({ chatId: room, limit: 10 }).some((m) => m.text === 'tu mă auzi?'));

    // 7b) Verificare cu emoji (opțională): omul o pornește din Element, confirmă în GUI (aici: rt.matrixVerify)
    step('7b');
    const flowId = await alice.verification.request(rt.handle.matrix.client.userId, room);
    const asked = await until(() => { const v = rt.status().matrix.verify; return v?.state === 'requested' ? v : null; });
    assert.equal(asked.userId, alice.userId);
    await rt.matrixVerify('accept', asked.flowId);
    const sasBot = await until(() => { const v = rt.status().matrix.verify; return v?.state === 'sas' ? v : null; });
    await until(() => alice.verification.get(flowId)?.state === 'sas');
    assert.deepEqual(sasBot.emojis.map((e) => e.symbol), alice.verification.get(flowId).emojis.map((e) => e.symbol));
    await alice.verification.confirm(flowId);
    await rt.matrixVerify('confirm', sasBot.flowId);
    await until(() => rt.status().matrix.verify?.state === 'done');
    await assert.rejects(rt.matrixVerify('confirm', 'altceva'), /no_verification/);

    // 8) Schimbare de cont cu parolă GREȘITĂ → eroare clară, iar sesiunea veche (același device) rămâne în picioare.
    step('8');
    await assert.rejects(
      rt.setMatrix({ homeserver: HS, user: `@${botUser}:${serverName}`, password: 'parola-gresita', owner }),
      (e) => e.code === 'wrong_password'
    );
    await until(() => rt.handle?.hub.sender('matrix'), 30000);
    assert.equal(rt.handle.matrix.client.deviceId, deviceId, 'sesiunea veche a rămas intactă');
    assert.match(fs.readFileSync(path.join(home, '.env'), 'utf8'), new RegExp(`MATRIX_USER=${botUser}\\b`));
  } finally {
    await rt.stop();
    await alice.stop();
  }
});

test('heyhuman-local: Telegram + Matrix simultan, agentul alege canalul, un canal oprit nu strică celălalt', { skip, timeout: 240000 }, async () => {
  const { startFakeTelegram } = await import('./helpers/fake-telegram.js');
  const tg = await startFakeTelegram();
  const prevRoot = process.env.TELEGRAM_API_ROOT;
  process.env.TELEGRAM_API_ROOT = tg.root;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-local-dual-'));
  const [botUser, botPass] = creds('MATRIX_TEST_BOT');
  const [aliceUser, alicePass] = creds('MATRIX_TEST_ALICE');
  const logger = { info: (...a) => process.env.MX_DEBUG && console.log(...a), warn: (...a) => console.log('[warn]', ...a), error: (...a) => console.log('[error]', ...a), debug() {} };
  const owner = `@${aliceUser}:${new URL(HS).hostname}`;
  const alice = createMatrixClient({ homeserver: HS, user: aliceUser, password: alicePass, stateDir: path.join(home, 'alice-state'), storeName: 'st-alice2', logger });
  const inbox = [];
  alice.on('message', (m) => inbox.push(m));
  alice.on('invite', async (inv) => { try { await alice.joinRoom(inv.roomId); } catch { /* invitație veche */ } });
  await alice.start();
  const env = { HEYHUMAN_HOME: home, PORT: '0', MCP_TRANSPORT: 'http', MCP_API_KEY: 'k'.repeat(32), HOST: '127.0.0.1', BOT_TOKEN: '123456789:FAKE_TOKEN_FOR_TEST_ONLY' };
  const rt = createRuntime({ logger, env });
  try {
    await rt.start();
    await until(() => rt.status().channels.find((c) => c.channel === 'telegram')?.running);
    tg.say('/start');
    await until(() => rt.status().ownerClaimed);
    await rt.setMatrix({ homeserver: HS, user: botUser, password: botPass, owner });
    const deps = rt.handle.deps;
    await until(() => deps.state.matrixChatId);
    await until(() => { try { return alice.roomInfo(deps.state.matrixChatId); } catch { return null; } });
    await alice.sendText(deps.state.matrixChatId, 'hei');
    await until(() => deps.messages.list({ chatId: deps.state.matrixChatId, limit: 5 }).length > 0);

    const server = fakeServer();
    registerSendMessage(server, deps); registerGetMe(server, deps);
    // implicit = primul canal utilizabil (telegram); apoi ownerul alege Matrix ca implicit
    assert.equal(parse(await server.tools.send_message({ text: 'default' }, {})).channel, 'telegram');
    rt.setDefaultChannel('matrix');
    assert.equal(parse(await server.tools.send_message({ text: 'pe default matrix' }, {})).channel, 'matrix');
    // agentul alege explicit; mesajul merge DOAR pe canalul ales (fără dubluri)
    assert.equal(parse(await server.tools.send_message({ text: 'doar telegram', channel: 'telegram' }, {})).channel, 'telegram');
    await wait(1500);
    assert.equal(tg.sent.filter((m) => m.text === 'doar telegram').length, 1);
    assert.ok(!inbox.some((m) => m.text === 'doar telegram'), 'nimic pe Matrix');
    const me = parse(await server.tools.get_me({}));
    assert.deepEqual(me.channels.map((c) => [c.channel, c.default, c.active]), [['telegram', false, true], ['matrix', true, true]]);

    // Matrix oprit din GUI: cerut explicit → eroare clară; Telegram merge în continuare
    await rt.setChannelEnabled('matrix', false);
    const down = await server.tools.send_message({ text: 'x', channel: 'matrix' }, {});
    assert.equal(down.isError, true);
    assert.match(down.content[0].text, /turned off/);
    assert.equal(parse(await server.tools.send_message({ text: 'telegram merge', channel: 'telegram' }, {})).channel, 'telegram');
    // Oprit de owner → implicitul trece pe singurul canal rămas activ (decizia e a ownerului).
    assert.equal(parse(await server.tools.send_message({ text: 'z' }, {})).channel, 'telegram');
    // Pornit la loc, apoi „căzut” (ex. server Matrix indisponibil): implicit = Matrix → EROARE, nu mutare tăcută pe Telegram.
    await rt.setChannelEnabled('matrix', true);
    await until(() => rt.handle.hub.sender('matrix'));
    rt.setDefaultChannel('matrix');
    rt.handle.hub.set('matrix', { sender: null, error: 'server down' });
    const noDefault = await server.tools.send_message({ text: 'y' }, {});
    assert.equal(noDefault.isError, true);
    assert.match(noDefault.content[0].text, /not running/);
    assert.equal(tg.sent.filter((m) => m.text === 'y').length, 0, 'fără mutare tăcută pe Telegram');
  } finally {
    await rt.stop();
    await alice.stop();
    await tg.close();
    if (prevRoot === undefined) delete process.env.TELEGRAM_API_ROOT; else process.env.TELEGRAM_API_ROOT = prevRoot;
  }
});
