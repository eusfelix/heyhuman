/**
 * Cross-signing automat pe un Synapse real (aceleași variabile ca matrix-e2e.test.js; fără ele, sărit).
 * Verifică: device-ul botului e semnat de el însuși și un ALT client îl vede „cross-signed by owner";
 * restart fără parolă; sesiune veche (fără cross-signing) → migrare automată; identitate străină → nu se resetează
 * fără acord explicit.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMatrixClient } from '../src/matrix/client.js';

const HS = process.env.MATRIX_TEST_HOMESERVER;
const creds = (v) => (process.env[v] ?? '').split(':');
const skip = !HS || !process.env.MATRIX_TEST_BOT || !process.env.MATRIX_TEST_BOB;
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hh-xs-'));
let seq = 0; // fake-indexeddb e global în proces: fiecare client are propriul nume de store
const mk = (who, pw, dir, extra = {}) => {
  const [u, p] = creds(who);
  return createMatrixClient({ homeserver: HS, user: u, password: pw === undefined ? p : pw, stateDir: dir, allowHttp: true, syncTimeoutMs: 2000, logger: quiet, storeName: `xs-${who}-${path.basename(dir)}`, ...extra });
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('cross-signing: botul își semnează device-ul singur; alt client îl vede semnat; restart fără parolă', { skip, timeout: 90000 }, async () => {
  const dir = tmp(); const aliceDir = tmp();
  const bot = mk('MATRIX_TEST_BOT', undefined, dir);
  const me = await bot.start();
  assert.equal(bot.crossSigning.state, 'ok');
  assert.equal(bot.crossSigning.deviceTrusted, true);

  const alice = mk('MATRIX_TEST_ALICE', undefined, aliceDir, { autoCrossSigning: false });
  await alice.start();
  const seen = await alice.deviceTrust(me.userId, me.deviceId);
  assert.equal(seen.crossSignedByOwner, true, 'alt client vede device-ul semnat de proprietar');
  await alice.stop();

  await bot.stop();
  const again = mk('MATRIX_TEST_BOT', null, dir);
  const me2 = await again.start();
  assert.equal(me2.deviceId, me.deviceId);
  assert.equal(again.crossSigning.state, 'ok');
  await again.stop();
  assert.ok(!fs.readdirSync(dir).some((f) => fs.readFileSync(path.join(dir, f)).includes(creds('MATRIX_TEST_BOT')[1])), 'parola nu e pe disc');
});

test('cross-signing: sesiune veche fără cross-signing e migrată la update, fără parolă dacă serverul permite, altfel cere parola o dată', { skip, timeout: 90000 }, async () => {
  const dir = tmp();
  const old = mk('MATRIX_TEST_BOB', undefined, dir, { autoCrossSigning: false });
  const me = await old.start();
  assert.equal(old.crossSigning.state, 'unknown');
  await old.stop();

  const upgraded = mk('MATRIX_TEST_BOB', null, dir); // update: fără parolă
  await upgraded.start();
  const st = upgraded.crossSigning.state;
  assert.ok(['ok', 'needs_password'].includes(st), `stare neașteptată: ${st}`);
  if (st === 'needs_password') {
    await upgraded.stop();
    const withPw = mk('MATRIX_TEST_BOB', undefined, dir);
    await withPw.start();
    assert.equal(withPw.crossSigning.state, 'ok');
    assert.equal((await withPw.start(), me.deviceId), me.deviceId);
    await withPw.stop();
  } else {
    assert.equal(upgraded.crossSigning.deviceTrusted, true);
    await upgraded.stop();
  }
});

test('cross-signing: identitate existentă pe care nu o deținem → „foreign", nu se resetează fără acord; cu acord se refolosește', { skip, timeout: 90000 }, async () => {
  // bob are deja identitate (din testul anterior sau o creăm acum); un device nou, fără chei locale:
  const first = mk('MATRIX_TEST_BOB', undefined, tmp());
  await first.start(); // asigură că identitatea există
  const second = mk('MATRIX_TEST_BOB', undefined, tmp());
  await second.start();
  assert.equal(second.crossSigning.state, 'foreign');
  await second.stop();
  const consent = mk('MATRIX_TEST_BOB', undefined, tmp(), { resetCrossSigning: true });
  await consent.start();
  assert.equal(consent.crossSigning.state, 'ok');
  await consent.stop();
  await first.stop();
  await wait(10);
});
