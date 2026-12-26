/** Teste unitare Matrix (fără homeserver): format, config, link-store, canale, add_channel, question-store. */
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { buildTextContent, toMatrixCommands, sanitizeHtml, escapeHtml, htmlToText } from '../src/matrix/format.js';
import { optionIndexFromReaction, optionIndexFromText, KEYCAPS } from '../src/matrix/sender.js';
import { resolveHomeserver, parseUserId, MatrixError } from '../src/matrix/client.js';
import { dumpIdb, restoreIdb } from '../src/matrix/idb-persist.js';
import { parseCommand } from '../src/matrix/service.js';
import { loadMatrixConfig } from '../src/config.js';
import { createLinkStore, normalizeCode, MAX_FAILURES } from '../src/services/link-store.js';
import { createQuestionStore } from '../src/services/question-store.js';
import { pickTargets, ChannelError, connectedDestinations } from '../src/mcp/tools/shared.js';
import { registerAddChannel } from '../src/mcp/tools/add-channel.js';

// ── format ──
test('format: HTML sigur, comenzi ! și text simplu', () => {
  assert.equal(toMatrixCommands('Use /agents and /start'), 'Use !agents and !start');
  const c = buildTextContent('<b>hi</b> <script>x</script>', 'HTML');
  assert.ok(!/script/.test(c.formatted_body));
  assert.match(c.formatted_body, /<b>hi<\/b>/);
  assert.equal(escapeHtml('<a&>'), '&lt;a&amp;&gt;');
  assert.equal(htmlToText('<b>x</b><br>y'), 'x\ny');
  assert.ok(!/onerror/.test(sanitizeHtml('<img src=x onerror=alert(1)>')));
  const plain = buildTextContent('salut', undefined);
  assert.equal(plain.body, 'salut');
});

test('sender: indexul opțiunii din reacție/text', () => {
  assert.equal(optionIndexFromReaction(KEYCAPS[1]), 1);
  assert.equal(optionIndexFromReaction('👍'), null);
  assert.equal(optionIndexFromText('2', ['a', 'b', 'c']), 1);
  assert.equal(optionIndexFromText('b', ['a', 'b', 'c']), 1);
  assert.equal(optionIndexFromText('zzz', ['a', 'b']), null);
});

test('comenzi: parseCommand', () => {
  assert.deepEqual(parseCommand('!agent new foo'), { cmd: 'agent', args: 'new foo' });
  assert.equal(parseCommand('!nimic'), null);
  assert.equal(parseCommand('salut'), null);
});

// ── homeserver ──
test('resolveHomeserver: refuză http (în afară de localhost) și urmează .well-known', async () => {
  await assert.rejects(() => resolveHomeserver('http://evil.example'), (e) => e instanceof MatrixError && e.errcode === 'HH_INSECURE');
  const fetchImpl = async (url) => {
    const ok = (j) => ({ ok: true, json: async () => j });
    if (url === 'https://example.org/_matrix/client/versions') return { ok: false };
    if (url === 'https://example.org/.well-known/matrix/client') return ok({ 'm.homeserver': { base_url: 'https://matrix.example.org/' } });
    if (url === 'https://matrix.example.org/_matrix/client/versions') return ok({ versions: ['v1.1'] });
    return { ok: false };
  };
  assert.equal(await resolveHomeserver('example.org', { fetchImpl }), 'https://matrix.example.org');
  // well-known care trimite spre http se refuză
  const bad = async (url) => {
    if (url.endsWith('/versions')) return { ok: false };
    return { ok: true, json: async () => ({ 'm.homeserver': { base_url: 'http://evil.example' } }) };
  };
  await assert.rejects(() => resolveHomeserver('example.org', { fetchImpl: bad }));
  assert.deepEqual(parseUserId('@a:b.c', 'x'), parseUserId('@a:b.c', 'x'));
});

// ── persistență IDB ──
test('idb-persist: dump → restore păstrează datele', async () => {
  const { IDBFactory } = await import('fake-indexeddb');
  const a = new IDBFactory();
  await new Promise((res, rej) => {
    const r = a.open('hh-test-db', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('s');
    r.onsuccess = () => { const tx = r.result.transaction('s', 'readwrite'); tx.objectStore('s').put({ k: 1 }, 'x'); tx.oncomplete = () => { r.result.close(); res(); }; };
    r.onerror = () => rej(r.error);
  });
  const buf = await dumpIdb(a, 'hh-test');
  const b = new IDBFactory();
  await restoreIdb(b, buf);
  const v = await new Promise((res, rej) => {
    const r = b.open('hh-test-db');
    r.onsuccess = () => { const g = r.result.transaction('s').objectStore('s').get('x'); g.onsuccess = () => res(g.result); g.onerror = () => rej(g.error); };
    r.onerror = () => rej(r.error);
  });
  assert.deepEqual(v, { k: 1 });
});

// ── config ──
test('loadMatrixConfig: nimic → null; incomplet → eroare; complet → valori implicite sigure', () => {
  assert.equal(loadMatrixConfig({}, '/x/bot'), null);
  assert.throws(() => loadMatrixConfig({ MATRIX_HOMESERVER: 'matrix.org' }, '/x/bot'), /MATRIX_USER.*MATRIX_PASSWORD/);
  const c = loadMatrixConfig({ MATRIX_HOMESERVER: 'matrix.org', MATRIX_USER: 'bot', MATRIX_PASSWORD: 'p' }, '/x/bot');
  assert.equal(c.encryption, true);
  assert.equal(c.allowHttp, false);
  assert.equal(c.autojoin, 'all');
  assert.equal(c.stateDir, path.resolve('/x', '.heyhuman-matrix'));
  assert.throws(() => loadMatrixConfig({ MATRIX_HOMESERVER: 'a', MATRIX_USER: 'b', MATRIX_PASSWORD: 'c', MATRIX_AUTOJOIN: 'x' }));
  assert.equal(loadMatrixConfig({ MATRIX_HOMESERVER: 'a', MATRIX_USER: 'b', MATRIX_PASSWORD: 'c', MATRIX_E2EE: 'off' }).encryption, false);
});

// ── link-store ──
test('link-store: cod unic, expiră, se consumă o dată, blocare după încercări greșite', () => {
  let now = 1000;
  const links = createLinkStore({ ttlMs: 60_000, now: () => now });
  const code = links.create({ channel: 'matrix', externalId: '@a:b', chatId: '!r:b', chatType: 'private' });
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(links.peek(code.toLowerCase().replace('-', ' '))?.chatId, '!r:b');
  assert.equal(normalizeCode('ab-cd 12'), 'ABCD12');
  assert.equal(links.consume(code), true);
  assert.equal(links.consume(code), false);
  const c2 = links.create({ channel: 'telegram', externalId: 1, chatId: 1, chatType: 'private' });
  now += 61_000;
  assert.equal(links.peek(c2), null);
  for (let i = 0; i < MAX_FAILURES; i++) links.noteFailure(9);
  assert.equal(links.isLocked(9), true);
  assert.equal(links.isLocked(10), false);
});

// ── question-store: allowedFrom ──
test('question-store: allowedFrom refuză răspunsul altcuiva', () => {
  const q = createQuestionStore();
  const qid = q.create({ chatId: '!r', agentId: 1, options: ['Da', 'Nu'], text: 't', allowedFrom: ['@owner:s'] });
  assert.equal(q.resolve({ qid, answer: { index: 0, fromUserId: '@evil:s' } }).reason, 'not_allowed');
  assert.equal(q.resolve({ qid, answer: { index: 0, fromUserId: '@owner:s' } }).ok, true);
});

// ── pickTargets ──
test('pickTargets: fără mutare tăcută, erori clare', () => {
  const tg = { sendMessage() {} };
  const mx = { sendMessage() {} };
  const both = { destinations: { telegram: { chatId: 1 }, matrix: { chatId: '!r:s' } }, channel: 'matrix' };
  assert.deepEqual(pickTargets({ agent: both, telegram: tg, channels: { telegram: tg, matrix: mx } }, 'matrix').map((x) => x.channel), ['matrix']);
  assert.deepEqual(pickTargets({ agent: both, telegram: tg, channels: { telegram: tg, matrix: mx } }, 'any', { any: true }).map((x) => x.channel).sort(), ['matrix', 'telegram']);
  const tgOnly = { destinations: { telegram: { chatId: 1 } } };
  assert.throws(() => pickTargets({ agent: tgOnly, telegram: tg, channels: { telegram: tg, matrix: mx } }, 'matrix'), ChannelError);
  // canal conectat dar serverul nu îl are activ → eroare, nu fallback
  assert.throws(() => pickTargets({ agent: both, telegram: tg, channels: { telegram: tg, matrix: null } }, 'matrix'), /not available/);
  assert.throws(() => pickTargets({ agent: {}, telegram: tg }, undefined), ChannelError);
  assert.deepEqual(Object.keys(connectedDestinations({ chat_id: 5 })), ['telegram']);
});

// ── add_channel ──
function fakeServer() {
  const tools = {};
  return { tools, registerTool(n, d, h) { tools[n] = { d, h }; } };
}
function setup({ answerWith = { index: 0, fromUserId: '77' }, db: dbOver = {} } = {}) {
  const server = fakeServer();
  const links = createLinkStore();
  const questions = createQuestionStore();
  const sent = [];
  const tg = {
    async sendMessage(a) { sent.push(['tg', a]); return { message_id: 5 }; },
  };
  const mx = { async sendMessage(a) { sent.push(['mx', a]); return { message_id: 'e1' }; } };
  const calls = [];
  const db = {
    async linkIdentity(a) { calls.push(['link', a]); return 'ok'; },
    async setAgentDestination(a) { calls.push(['dest', a]); },
    ...dbOver,
  };
  const agent = {
    agent_id: 3, agent_name: 'Claude', user_id: 9, language: 'en', owner_telegram_id: '77',
    destinations: { telegram: { chatId: 100, chatType: 'private' } },
  };
  registerAddChannel(server, { telegram: tg, channels: { telegram: tg, matrix: mx }, agent, questions, links, routes: null, db, pollMs: 5 });
  const answer = () => setTimeout(() => {
    const [p] = questions.listPending(100);
    if (p) questions.resolve({ qid: p.qid ?? p.id, answer: answerWith });
  }, 30);
  return { server, links, questions, sent, calls, agent, answer };
}
const parse = (r) => JSON.parse(r.content[0].text);

test('add_channel: Da de la proprietar → canal adăugat', async () => {
  const s = setup();
  const code = s.links.create({ channel: 'matrix', externalId: '@u:s', chatId: '!r:s', chatType: 'private' });
  s.answer();
  const out = parse(await s.server.tools.add_channel.h({ code, timeout_seconds: 5 }, {}));
  assert.equal(out.status, 'added');
  assert.ok(s.calls.some((c) => c[0] === 'link' && c[1].externalId === '@u:s'));
  assert.ok(s.calls.some((c) => c[0] === 'dest' && c[1].chatId === '!r:s'));
  assert.equal(s.links.peek(code), null); // consumat
});

test('add_channel: Nu → declined, nimic legat', async () => {
  const s = setup({ answerWith: { index: 1, fromUserId: '77' } });
  const code = s.links.create({ channel: 'matrix', externalId: '@u:s', chatId: '!r:s', chatType: 'private' });
  s.answer();
  const out = parse(await s.server.tools.add_channel.h({ code, timeout_seconds: 5 }, {}));
  assert.equal(out.status, 'declined');
  assert.equal(s.calls.length, 0);
});

test('add_channel: răspuns de la altcineva e ignorat → timed_out, nimic legat', async () => {
  const s = setup({ answerWith: { index: 0, fromUserId: '666' } });
  const code = s.links.create({ channel: 'matrix', externalId: '@evil:s', chatId: '!x:s', chatType: 'private' });
  s.answer();
  const out = parse(await s.server.tools.add_channel.h({ code, timeout_seconds: 1 }, {}));
  assert.equal(out.status, 'timed_out');
  assert.equal(s.calls.length, 0);
});

test('add_channel: cod greșit → eroare + blocare după prea multe încercări', async () => {
  const s = setup();
  for (let i = 0; i < MAX_FAILURES; i++) {
    const r = await s.server.tools.add_channel.h({ code: 'WRONG-CODE' }, {});
    assert.equal(r.isError, true);
  }
  const good = s.links.create({ channel: 'matrix', externalId: '@u:s', chatId: '!r:s', chatType: 'private' });
  const r = await s.server.tools.add_channel.h({ code: good, timeout_seconds: 1 }, {});
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Too many/);
  assert.equal(s.calls.length, 0);
});

test('add_channel: identitate aparținând altui user → refuzat', async () => {
  const s = setup({ db: { async linkIdentity() { return 'taken'; } } });
  const code = s.links.create({ channel: 'matrix', externalId: '@u:s', chatId: '!r:s', chatType: 'private' });
  s.answer();
  const r = await s.server.tools.add_channel.h({ code, timeout_seconds: 5 }, {});
  assert.equal(r.isError, true);
  assert.ok(!s.calls.some((c) => c[0] === 'dest'));
});

test('rollback-safe: format mai nou al cheilor/sesiunii nu se șterge, doar se refuză', async () => {
  const { serialize } = await import('node:v8');
  const { IDBFactory } = await import('fake-indexeddb');
  await assert.rejects(
    () => restoreIdb(new IDBFactory(), serialize({ format: 99, databases: [] })),
    (e) => e.code === 'HH_NEWER_FORMAT'
  );
});

test('agents view: butoane „scoate canalul" doar pentru agenți cu două canale; callback acceptat', async () => {
  const { agentsView } = await import('../src/bot/views.js');
  const { MENU_CALLBACK_RE } = await import('../src/bot/keyboards.js');
  const one = { id: 1, name: 'A', created_at: new Date(), revoked_at: null, chat_id: 5, chat_type: 'private', destinations: { telegram: { chatId: 5, chatType: 'private' } } };
  const two = { id: 2, name: 'B', created_at: new Date(), revoked_at: null, chat_id: 5, chat_type: 'private', destinations: { telegram: { chatId: 5, chatType: 'private' }, matrix: { chatId: '!r:s', chatType: 'private' } } };
  const v1 = agentsView('en', [one]);
  assert.ok(!JSON.stringify(v1.reply_markup).includes('m:dc:'));
  const v2 = agentsView('en', [two]);
  const cbs = v2.reply_markup.inline_keyboard.flat().map((b) => b.callback_data).filter((c) => c?.startsWith('m:dc:'));
  assert.deepEqual(cbs, ['m:dc:2:telegram', 'm:dc:2:matrix']);
  for (const c of cbs) assert.match(c, MENU_CALLBACK_RE);
  assert.ok(!MENU_CALLBACK_RE.test('m:dc:2:signal'));
});

// ── db: canale ──
async function dbWith(results) {
  const { createDbService } = await import('../src/services/db.js');
  const calls = [];
  let i = 0;
  const pool = { calls, async execute(sql, params = []) { calls.push({ sql, params }); return results[i++] ?? [[], []]; } };
  return { db: createDbService(pool), calls };
}

test('db.removeAgentChannel: ultimul canal nu se poate scoate; altfel mută implicitul', async () => {
  let { db } = await dbWith([[[{ id: 1, channel: 'telegram', chat_id: 5, dest_id: null }]]]);
  assert.equal(await db.removeAgentChannel({ userId: 1, ref: 'A', channel: 'telegram' }), 'last_channel');
  ({ db } = await dbWith([[[{ id: 1, channel: 'telegram', chat_id: 5, dest_id: null }]]]));
  assert.equal(await db.removeAgentChannel({ userId: 1, ref: 'A', channel: 'matrix' }), 'not_connected');
  ({ db } = await dbWith([[[]]]));
  assert.equal(await db.removeAgentChannel({ userId: 1, ref: 'A', channel: 'matrix' }), 'not_found');
  let calls;
  ({ db, calls } = await dbWith([[[{ id: 7, channel: 'matrix', chat_id: 5, dest_id: '!r:s' }]], [{ affectedRows: 1 }]]));
  assert.equal(await db.removeAgentChannel({ userId: 1, ref: '7', channel: 'matrix' }), 'ok');
  assert.match(calls[1].sql, /UPDATE agents SET dest_id = NULL/);
  assert.deepEqual(calls[1].params, ['telegram', 7]);
});

test('db.linkIdentity: identitate a altui user cu agenți → conflict; placeholder fără agenți se șterge', async () => {
  // userul curent nu are matrix_user_id; altul îl are și are agenți → conflict
  let { db } = await dbWith([[[{ v: null }]], [[{ id: 9 }]], [[{ n: 2 }]]]);
  assert.equal(await db.linkIdentity({ userId: 1, channel: 'matrix', externalId: '@a:s' }), 'conflict');
  // placeholder fără agenți → șters, apoi legat
  let calls;
  ({ db, calls } = await dbWith([[[{ v: null }]], [[{ id: 9 }]], [[{ n: 0 }]], [{ affectedRows: 1 }], [{ affectedRows: 1 }]]));
  assert.equal(await db.linkIdentity({ userId: 1, channel: 'matrix', externalId: '@a:s' }), 'ok');
  assert.ok(calls.some((c) => /DELETE FROM users WHERE id = \?/.test(c.sql)));
  assert.ok(calls.some((c) => /UPDATE users SET matrix_user_id = \?/.test(c.sql)));
  // deja legat la aceeași identitate → ok, la alta → conflict
  ({ db } = await dbWith([[[{ v: '@a:s' }]]]));
  assert.equal(await db.linkIdentity({ userId: 1, channel: 'matrix', externalId: '@a:s' }), 'ok');
  ({ db } = await dbWith([[[{ v: '@a:s' }]]]));
  assert.equal(await db.linkIdentity({ userId: 1, channel: 'matrix', externalId: '@b:s' }), 'conflict');
});

test('schema: migrarea Matrix e aditivă și idempotentă', async () => {
  const fs = await import('node:fs');
  const sql = fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');
  assert.match(sql, /matrix_user_id/);
  assert.match(sql, /dest_id/);
  assert.ok(!/^(?!\s*--).*DROP\s+(TABLE|COLUMN)/im.test(sql), 'fără DROP în schema (în afara comentariilor)');
});
