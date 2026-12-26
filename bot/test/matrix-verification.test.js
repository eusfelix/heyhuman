/**
 * Verificare interactivă cu emoji (SAS) pe un Synapse real, în DM: alice cere verificarea botului,
 * botul acceptă, ambele văd aceleași emoji, ambele confirmă → verificat. (Variabilele MATRIX_TEST_*; fără ele, sărit.)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMatrixClient } from '../src/matrix/client.js';

const HS = process.env.MATRIX_TEST_HOMESERVER;
const creds = (v) => (process.env[v] ?? '').split(':');
const skip = !HS || !process.env.MATRIX_TEST_BOT || !process.env.MATRIX_TEST_ALICE;
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hh-sas-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await wait(150); }
}
const mk = (who, dir) => { const [u, p] = creds(who); return createMatrixClient({ homeserver: HS, user: u, password: p, stateDir: dir, allowHttp: true, syncTimeoutMs: 1500, logger: quiet, storeName: `sas-${who}-${path.basename(dir)}` }); };

test('SAS: alice verifică botul în DM; emoji identice; ambele confirmă', { skip, timeout: 100000 }, async () => {
  const bot = mk('MATRIX_TEST_BOT', tmp());
  const alice = mk('MATRIX_TEST_ALICE', tmp());
  const botSeen = []; const aliceSeen = [];
  bot.on('verification', (v) => botSeen.push(v));
  alice.on('verification', (v) => aliceSeen.push(v));
  bot.on('invite', async (inv) => { await bot.joinRoom(inv.roomId); });
  const me = await bot.start();
  await alice.start();
  const room = await alice.ensureDirectRoom(me.userId, { forceNew: true });
  await until(() => bot.roomInfo(room));
  const flowId = await alice.verification.request(me.userId, room);

  // botul vede cererea și o acceptă (în aplicație: după decizia omului)
  const req = await until(() => botSeen.find((v) => v.state === 'requested'));
  assert.equal(req.userId, alice.userId);
  await bot.verification.accept(req.flowId);

  const botSas = await until(() => botSeen.filter((v) => v.state === 'sas').at(-1));
  const aliceSas = await until(() => aliceSeen.filter((v) => v.state === 'sas').at(-1));
  assert.equal(botSas.emojis.length, 7);
  assert.deepEqual(botSas.emojis.map((e) => e.symbol), aliceSas.emojis.map((e) => e.symbol), 'aceleași emoji pe ambele părți');

  await bot.verification.confirm(botSas.flowId);
  await alice.verification.confirm(flowId);
  await until(() => botSeen.some((v) => v.state === 'done'));
  await until(() => aliceSeen.some((v) => v.state === 'done'));
  await alice.stop(); await bot.stop();
});

test('SAS: „nu se potrivesc"/refuz anulează cererea', { skip, timeout: 100000 }, async () => {
  const bot = mk('MATRIX_TEST_BOT', tmp());
  const alice = mk('MATRIX_TEST_ALICE', tmp());
  const botSeen = []; const aliceSeen = [];
  bot.on('verification', (v) => botSeen.push(v));
  alice.on('verification', (v) => aliceSeen.push(v));
  bot.on('invite', async (inv) => { await bot.joinRoom(inv.roomId); });
  const me = await bot.start();
  await alice.start();
  const room = await alice.ensureDirectRoom(me.userId, { forceNew: true });
  await until(() => bot.roomInfo(room));
  await alice.verification.request(me.userId, room);
  const req = await until(() => botSeen.find((v) => v.state === 'requested'));
  await bot.verification.cancel(req.flowId);
  await until(() => aliceSeen.some((v) => v.state === 'cancelled'));
  await alice.stop(); await bot.stop();
});
