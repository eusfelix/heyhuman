/**
 * E2E pe un homeserver Matrix REAL (ex. Synapse local), cu criptare:
 *   MATRIX_TEST_HOMESERVER=http://localhost:18008 \
 *   MATRIX_TEST_BOT=bot:botpass123 MATRIX_TEST_ALICE=alice:alicepass123 MATRIX_TEST_BOB=bob:bobpass12345 \
 *   node --test test/matrix-e2e.test.js
 * Fără aceste variabile, testul e sărit (CI-ul nu are homeserver). Cu Synapse: adaugă --test-concurrency=1
 * (fișierele de test folosesc aceleași conturi; rulate în paralel se calcă pe picioare).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMatrixClient } from '../src/matrix/client.js';
import { createMatrixService } from '../src/matrix/service.js';
import { createMessageStore } from '../src/services/message-store.js';
import { createReplyRouter } from '../src/services/reply-router.js';
import { createQuestionStore } from '../src/services/question-store.js';
import { createEventBus } from '../src/lib/events.js';
import { registerSendMessage } from '../src/mcp/tools/send-message.js';
import { registerSendPhoto } from '../src/mcp/tools/send-photo.js';
import { registerAskQuestion } from '../src/mcp/tools/ask-question.js';
import { registerGetMessages } from '../src/mcp/tools/get-messages.js';
import { hashApiKey } from '../src/lib/keys.js';

const HS = process.env.MATRIX_TEST_HOMESERVER;
const creds = (v) => (process.env[v] ?? '').split(':');
const skip = !HS || !process.env.MATRIX_TEST_BOT;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timeout waiting for condition');
    await wait(150);
  }
}

function fakeDb() {
  const users = []; const agents = [];
  return {
    users, agents,
    async findUserByMatrixId(id) { return users.find((u) => u.matrix_user_id === id) ?? null; },
    async createUser({ matrixUserId, language }) { const u = { id: users.length + 1, matrix_user_id: matrixUserId, language, replies_enabled: 1 }; users.push(u); return u; },
    async setLanguage(id, l) { users.find((u) => u.id === id).language = l; },
    async listAgents(uid) { return agents.filter((a) => a.user_id === uid); },
    async findAgentByName(uid, name) { return agents.find((a) => a.user_id === uid && a.name === name) ?? null; },
    async registerAgent(a) {
      const row = { id: agents.length + 1, user_id: a.userId, name: a.name, api_key_hash: a.apiKeyHash, chat_id: a.destId, chat_type: a.chatType, chat_title: a.chatTitle, channel: 'matrix', created_at: new Date(), revoked_at: null, last_used_at: null };
      agents.push(row); return { id: row.id, name: a.name };
    },
    async revokeAgent({ userId, ref }) { const a = agents.find((x) => x.user_id === userId && (x.name === ref || String(x.id) === ref)); if (!a) return false; a.revoked_at = new Date(); return true; },
    async countEnabledAgentsInChat(room) { return agents.filter((a) => a.chat_id === room && !a.revoked_at).length; },
    async setRepliesEnabled(uid, on) { users.find((u) => u.id === uid).replies_enabled = on ? 1 : 0; },
    async isRepliesEnabled(uid) { return users.find((u) => u.id === uid).replies_enabled === 1; },
    async recordRelayedMessage() { return true; },
  };
}

function fakeServer() {
  const tools = {};
  return { tools, registerTool(name, _def, handler) { tools[name] = handler; return { enable() {}, disable() {} }; } };
}

test('Matrix E2E: DM criptat, comenzi, agent, întrebări cu reacții, grup, restart', { skip, timeout: 240000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-mx-'));
  const [botUser, botPass] = creds('MATRIX_TEST_BOT');
  const [aliceUser, alicePass] = creds('MATRIX_TEST_ALICE');
  const [bobUser, bobPass] = creds('MATRIX_TEST_BOB');
  const logger = { info: (...a) => process.env.MX_DEBUG && console.log(...a), warn: (...a) => console.log('[warn]', ...a), error: (...a) => console.log('[error]', ...a), debug() {} };
  const mk = (u, p, d) => createMatrixClient({ homeserver: HS, user: u, password: p, stateDir: path.join(dir, d), storeName: `st-${d}`, logger });

  const db = fakeDb();
  const messages = createMessageStore(); const routes = createReplyRouter(); const questions = createQuestionStore(); const events = createEventBus();
  const config = {
    defaultLanguage: 'en', mcpUrl: 'https://example.test/mcp',
    matrix: { homeserver: HS, user: botUser, password: botPass, stateDir: path.join(dir, 'bot'), encryption: true, autojoin: 'all', displayName: 'HeyHuman' },
  };
  let svc = createMatrixService({ config, db, logger, messages, routes, questions, events });
  const alice = mk(aliceUser, alicePass, 'alice');
  const bob = mk(bobUser, bobPass, 'bob');
  const aliceGot = []; const bobGot = [];
  alice.on('message', (m) => { if (process.env.MX_DEBUG) console.log('ALICE<-', m.text); aliceGot.push(m); });
  bob.on('message', (m) => bobGot.push(m));
  bob.on('invite', async (i) => { await bob.joinRoom(i.roomId); });

  const me = await svc.start();
  await alice.start(); await bob.start();
  try {
    // 1) DM criptat creat de alice; botul intră singur și salută
    const dm = await alice.ensureDirectRoom(me.userId, { forceNew: true });
    await until(() => aliceGot.find((m) => /Hi, I.m HeyHuman/.test(m.text ?? '')));
    assert.equal(alice.roomInfo(dm).encrypted, true);

    // 2) !start → user înregistrat
    await alice.sendText(dm, '!start');
    await until(() => aliceGot.find((m) => /Welcome to HeyHuman/.test(m.text ?? '')));
    assert.equal(db.users.length, 1);

    // 3) !agent new în DM → cheie + prompt în același DM (criptat)
    await alice.sendText(dm, '1'); // onboarding fără comenzi: „1" = agent nou
    const keyMsg = await until(() => aliceGot.find((m) => /tb_live_/.test(m.text ?? '')));
    const key = /tb_live_[A-Za-z0-9_-]+/.exec(keyMsg.text)[0];
    assert.equal(db.agents.length, 1);
    assert.equal(db.agents[0].api_key_hash, hashApiKey(key));
    assert.equal(db.agents[0].chat_type, 'private');
    assert.equal(keyMsg.encrypted, true);

    // 3b) verificarea cu emoji nu se oferă pe hosted: botul refuză politicos și explică
    const vflow = await alice.verification.request(me.userId, dm);
    await until(() => aliceGot.find((m) => /No verification needed/.test(m.text ?? '')));
    await until(() => alice.verification.get(vflow)?.state === 'cancelled');

    // 4) unelte MCP prin sender-ul Matrix
    const agent = { agent_id: 1, agent_name: 'tester', user_id: 1, language: 'en', chat_id: dm, channel: 'matrix' };
    const server = fakeServer();
    const tdeps = { db, telegram: svc.sender, agent, messages, routes, questions, pollMs: 50 };
    registerSendMessage(server, tdeps); registerSendPhoto(server, tdeps); registerAskQuestion(server, tdeps); registerGetMessages(server, tdeps);

    const sent = JSON.parse((await server.tools.send_message({ text: 'Build *done* ✅', parse_mode: 'Markdown' }, {})).content[0].text);
    assert.ok(sent.message_id);
    const got = await until(() => aliceGot.find((m) => m.eventId === sent.message_id));
    assert.match(got.text, /Build done/);

    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64').toString('base64');
    const ph = JSON.parse((await server.tools.send_photo({ photo: png, caption: 'pixel' }, {})).content[0].text);
    const photoMsg = await until(() => aliceGot.find((m) => m.eventId === ph.message_id));
    assert.equal(photoMsg.contentType, 'photo');

    // reply la mesajul agentului ajunge la agent
    await alice.sendText(dm, 'thanks agent', { replyTo: sent.message_id });
    const read = await until(async () => {
      const r = JSON.parse((await server.tools.get_messages({}, {})).content[0].text);
      return r.find((x) => x.text === 'thanks agent');
    });
    assert.equal(read.content_type, 'text');

    // 5) ask_question: reacție 2️⃣ → opțiunea 2
    const asking = server.tools.ask_question({ question: 'Deploy A or B?', options: ['A', 'B'], timeout_seconds: 20 }, {});
    const q = await until(() => aliceGot.find((m) => /Deploy A or B/.test(m.text ?? '')));
    assert.match(q.text, /1️⃣ A/);
    await wait(1500); // lasă botul să pună reacțiile
    await alice.react(dm, q.eventId, '2️⃣');
    const ans = JSON.parse((await asking).content[0].text);
    assert.equal(ans.answered, true);
    assert.deepEqual([ans.answer.type, ans.answer.index, ans.answer.option], ['option', 1, 'B']);

    // 5b) răspuns prin număr simplu
    const asking2 = server.tools.ask_question({ question: 'Pick one', options: ['x', 'y', 'z'], timeout_seconds: 20 }, {});
    await until(() => aliceGot.find((m) => /Pick one/.test(m.text ?? '')));
    await alice.sendText(dm, '3');
    assert.equal(JSON.parse((await asking2).content[0].text).answer.option, 'z');

    // 5c) răspuns liber (reply cu text)
    const asking3 = server.tools.ask_question({ question: 'Name?', options: ['a', 'b'], timeout_seconds: 20 }, {});
    const q3 = await until(() => aliceGot.find((m) => /^Name\?/.test(m.text ?? '')));
    await alice.sendText(dm, 'something else', { replyTo: q3.eventId });
    const a3 = JSON.parse((await asking3).content[0].text);
    assert.deepEqual([a3.answer.type, a3.answer.text], ['text', 'something else']);

    // 6) grup criptat: bob + alice; !agent new în grup → cheia vine în DM, nu în grup
    const aliceRoomResp = await (async () => {
      // creăm camera de grup cu clientul alice (API intern: createRoom prin ensureDirectRoom nu merge) — folosim fetch direct
      const login = JSON.parse(fs.readFileSync(path.join(dir, 'alice', 'session.json'), 'utf8'));
      const r = await fetch(`${HS}/_matrix/client/v3/createRoom`, {
        method: 'POST', headers: { Authorization: `Bearer ${login.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Team', invite: [me.userId, `@${bobUser}:localhost`], preset: 'private_chat', initial_state: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }] }),
      });
      return (await r.json()).room_id;
    })();
    await until(() => svc.client.roomInfo(aliceRoomResp)?.joined.length >= 2 && bob.roomInfo(aliceRoomResp)?.joined.includes(`@${bobUser}:localhost`));
    await wait(1500);
    const before = aliceGot.length;
    await alice.sendText(aliceRoomResp, '!agent new groupagent');
    await until(() => aliceGot.slice(before).find((m) => m.roomId === aliceRoomResp && /sent you in a private message|private message/.test(m.text ?? '')));
    const dmKey = await until(() => aliceGot.slice(before).find((m) => m.roomId !== aliceRoomResp && /groupagent/.test(m.text ?? '') && /tb_live_/.test(m.text ?? '')));
    assert.ok(dmKey);
    assert.ok(!aliceGot.some((m) => m.roomId === aliceRoomResp && /tb_live_/.test(m.text ?? '')), 'cheia nu apare în grup');
    const grp = db.agents.find((a) => a.name === 'groupagent');
    assert.equal(grp.chat_id, aliceRoomResp);
    assert.equal(grp.chat_type, 'group');

    // mesajul lui bob în grup ajunge la agentul de grup (ingest)
    await bob.sendText(aliceRoomResp, 'hello from bob');
    await until(() => messages.list({ chatId: aliceRoomResp }).find((m) => m.text === 'hello from bob'));

    // 7) restart: același device, mesaje criptate citite în continuare
    const dev = svc.client.deviceId;
    await svc.stop();
    svc = createMatrixService({ config, db, logger, messages, routes, questions, events });
    await svc.start();
    assert.equal(svc.client.deviceId, dev);
    await alice.sendText(dm, '!agents');
    await until(() => aliceGot.find((m) => /Your agents/.test(m.text ?? '')));
  } finally {
    await svc.stop().catch(() => {}); await alice.stop().catch(() => {}); await bob.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
