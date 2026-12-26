/**
 * Runtime: pornește/oprește botul Telegram + serverul MCP într-un singur obiect,
 * ca GUI-ul local să poată seta token-ul și (re)porni fără să închidă procesul.
 */

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ConfigError } from './config.js';
import { dataDir, loadOrCreateApiKey } from './lib/keyfile.js';
import { createOwnerState } from './services/owner.js';
import { createChannelHub } from './services/channels.js';
import { createMatrixChannel, matrixStateDir } from './services/matrix-channel.js';
import { parseUserId, MatrixError } from './matrix/client.js';
import { createMessageStore } from './services/message-store.js';
import { createReplyRouter } from './services/reply-router.js';
import { createQuestionStore } from './services/question-store.js';
import { createTelegramApi } from './services/telegram.js';
import { createBot } from './bot/bot.js';
import { startStdio } from './mcp/stdio.js';
import { createHttpServer } from './mcp/http.js';
import os from 'node:os';
import { SERVER_INFO } from './mcp/server.js';

const TOKEN_RE = /^\d+:\S{10,}$/;

export function isValidTokenFormat(t) {
  return typeof t === 'string' && TOKEN_RE.test(t);
}

/** Validează token-ul la Telegram (getMe). Nu loghează / returnează niciodată token-ul. */
export async function checkToken(token, fetchImpl = fetch) {
  if (!isValidTokenFormat(token)) throw new Error('invalid_format');
  const root = (process.env.TELEGRAM_API_ROOT || 'https://api.telegram.org').replace(/\/+$/, '');
  const res = await fetchImpl(`${root}/bot${token}/getMe`, {
    signal: AbortSignal.timeout(10000),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.error_code === 401 ? 'unauthorized' : 'telegram_error');
  return { id: j.result.id, username: j.result.username };
}

export function tokenHint(token) {
  if (!token) return null;
  const id = String(token).split(':')[0];
  return `${id}:••••••••`;
}

/** Erori Matrix → coduri scurte pentru GUI (fără detalii tehnice în față). */
export function matrixErrorCode(err) {
  const c = err?.errcode;
  if (c === 'HH_INSECURE') return 'insecure';
  if (c === 'HH_UNREACHABLE') return 'unreachable';
  if (c === 'M_FORBIDDEN') return 'wrong_password';
  if (c === 'HH_NO_PASSWORD_LOGIN') return 'sso_only';
  if (c === 'HH_NO_PASSWORD' || c === 'HH_SESSION_EXPIRED') return 'needs_password';
  if (c === 'HH_NEWER_FORMAT') return 'newer_format';
  if (c === 'M_LIMIT_EXCEEDED') return 'rate_limited';
  return 'matrix_error';
}

const MXID_RE = /^@[^:\s@]+:[^\s@]+$/;

export function createRuntime({ logger, env = process.env }) {
  let handle = null; // { bot, mcp, deps, config, hub, matrix }
  const info = { state: 'needs_token', error: null, botUsername: null, startedAt: null };
  const runtimeFlags = { botRunning: false, botUsername: null };
  let pendingMatrixPassword = null; // folosită o singură dată la login, niciodată scrisă pe disc
  let pendingMatrixReset = false; // acord explicit pentru identitate cross-signing nouă (o singură pornire)

  const dir = () => dataDir(env);
  const envFile = () => path.join(dir(), '.env');
  const telegramConfigured = () => Boolean(env.BOT_TOKEN);
  const matrixConfigured = () => Boolean((env.MATRIX_HOMESERVER ?? '').trim() && (env.MATRIX_USER ?? '').trim() && (env.MATRIX_OWNER ?? '').trim());

  function readEnvLines() {
    try { return fs.readFileSync(envFile(), 'utf8').split(/\r?\n/).filter((l) => l.trim() !== ''); } catch { return []; }
  }
  function writeEnvLines(lines) {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(envFile(), lines.join('\n') + (lines.length ? '\n' : ''), { mode: 0o600 });
    try { fs.chmodSync(envFile(), 0o600); } catch {}
  }
  function saveEnvVar(key, value) {
    const lines = readEnvLines().filter((l) => !l.startsWith(`${key}=`));
    lines.push(`${key}=${value}`);
    writeEnvLines(lines);
  }
  function removeEnvVar(key) {
    writeEnvLines(readEnvLines().filter((l) => !l.startsWith(`${key}=`)));
  }

  /** Starea generală din starea canalelor. */
  function refreshState() {
    const h = handle;
    if (!h) return;
    const list = h.hub.list().filter((c) => c.configured && c.enabled);
    if (list.some((c) => c.running)) { info.state = 'running'; info.error = null; if (!info.startedAt) info.startedAt = Date.now(); return; }
    const failed = list.find((c) => c.error);
    if (failed) { info.state = 'error'; info.error = failed.error; return; }
    info.state = list.length === 0 ? 'stopped' : 'starting';
  }

  // ── Telegram ───────────────────────────────────────────────────────────────
  function startTelegram(h) {
    const { config, deps, hub } = h;
    if (!config.botToken || !deps.state.isEnabled('telegram')) {
      hub.set('telegram', { configured: Boolean(config.botToken), sender: null, error: null });
      return;
    }
    const telegram = deps.telegram;
    hub.set('telegram', { configured: true, sender: null, account: null, error: null });
    const bot = createBot(config.botToken, deps);
    bot.catch((err) => logger.error('Eroare bot:', err.error?.message ?? err.error ?? err.message));
    h.bot = bot;
    // Long-polling: bot.start() se rezolvă abia la oprire → NU îl await-ăm aici.
    h.polling = bot
      .start({
        drop_pending_updates: true,
        onStart: (me) => {
          runtimeFlags.botRunning = true;
          runtimeFlags.botUsername = me.username;
          info.botUsername = me.username;
          hub.set('telegram', { sender: telegram, account: `@${me.username}`, error: null });
          refreshState();
          logger.info(`Bot pornit: @${me.username}`);
          logger.info(deps.state.isLocked ? `Owner fixat din env: ${deps.state.userId}.` : 'Owner nefixat: primul user care dă /start îl revendică.');
        },
      })
      .catch((err) => {
        if (handle !== h || h.bot !== bot) return; // oprit intenționat
        const msg = err?.error_code === 401 || /401|Unauthorized/i.test(String(err?.message))
          ? 'Token respins de Telegram (401).' : String(err?.description ?? err?.message ?? err);
        hub.set('telegram', { sender: null, error: msg });
        runtimeFlags.botRunning = false;
        refreshState();
        logger.error('Botul Telegram nu a pornit:', msg);
      });
  }

  async function stopTelegram(h) {
    const bot = h.bot;
    h.bot = null;
    runtimeFlags.botRunning = false;
    if (bot) { try { await bot.stop(); } catch {} }
  }

  // ── Matrix ─────────────────────────────────────────────────────────────────
  /** Pornește canalul Matrix; aruncă la eșec (apelantul decide dacă e fatal). */
  async function startMatrix(h) {
    const { deps, hub } = h;
    if (!matrixConfigured() || !deps.state.isEnabled('matrix')) {
      hub.set('matrix', { configured: matrixConfigured(), sender: null, error: null });
      return;
    }
    const password = pendingMatrixPassword ?? (env.MATRIX_PASSWORD || undefined);
    pendingMatrixPassword = null;
    const resetNow = pendingMatrixReset; pendingMatrixReset = false;
    const channel = createMatrixChannel({
      config: {
        homeserver: env.MATRIX_HOMESERVER.trim(),
        user: env.MATRIX_USER.trim(),
        password,
        owner: env.MATRIX_OWNER.trim(),
        allowHttp: env.MATRIX_ALLOW_HTTP === '1',
        resetCrossSigning: resetNow,
        encryption: !['0', 'off', 'false', 'no'].includes(String(env.MATRIX_E2EE ?? 'on').trim().toLowerCase()),
      },
      stateDir: matrixStateDir(dir()),
      storeKey: (env.MATRIX_STORE_KEY ?? '').trim() || null,
      state: deps.state, messages: deps.messages, questions: deps.questions, routes: deps.routes, logger,
    });
    h.matrix = channel;
    hub.set('matrix', { configured: true, sender: null, account: null, error: null, errorCode: null });
    channel.client.on('status', ({ status, error }) => {
      if (h.matrix !== channel) return;
      if (status === 'running') hub.set('matrix', { sender: channel.sender, account: channel.account, error: null, errorCode: null });
      else if (status === 'error' || status === 'needs_password') {
        hub.set('matrix', { sender: null, error: status === 'needs_password' ? 'needs_password' : String(error?.message ?? error ?? 'error'), errorCode: status === 'needs_password' ? 'needs_password' : 'matrix_error' });
      }
      refreshState();
    });
    try {
      await channel.start();
      hub.set('matrix', { sender: channel.sender, account: channel.account, error: null, errorCode: null });
      logger.info(`Matrix conectat: ${channel.account}`);
    } catch (err) {
      const code = matrixErrorCode(err);
      hub.set('matrix', { sender: null, error: code === 'needs_password' ? 'needs_password' : String(err?.message ?? err), errorCode: code });
      try { await channel.stop(); } catch {}
      if (h.matrix === channel) h.matrix = null;
      refreshState();
      throw err;
    }
    refreshState();
  }

  async function stopMatrix(h) {
    const m = h.matrix;
    h.matrix = null;
    h.hub.set('matrix', { sender: null });
    if (m) { try { await m.stop(); } catch {} }
  }

  // ── ciclul de viață ────────────────────────────────────────────────────────
  async function start() {
    if (handle) return;
    info.error = null;
    if (!telegramConfigured() && !matrixConfigured()) {
      info.state = 'needs_token';
      return;
    }
    const wantsHttp = (env.MCP_TRANSPORT ?? 'http').trim().toLowerCase() === 'http';
    if (wantsHttp && !env.MCP_API_KEY) {
      const { key, file, created } = loadOrCreateApiKey(env);
      env.MCP_API_KEY = key;
      env.__HH_KEY_AUTO = '1';
      logger.info(created ? `Cheie MCP generată și salvată în ${file} (0600). Vezi-o în GUI sau în fișier.` : `Cheie MCP citită din ${file}.`);
    }
    let config;
    try {
      config = loadConfig(env);
    } catch (err) {
      info.state = 'error';
      info.error = err instanceof ConfigError ? err.message : String(err.message ?? err);
      throw err;
    }
    info.state = 'starting';
    const state = createOwnerState({
      ownerTelegramId: config.ownerTelegramId,
      chatIdOverride: config.chatId,
      language: config.defaultLanguage,
      persistFile: path.join(dir(), 'state.json'),
      matrixOwnerId: env.MATRIX_OWNER ? String(env.MATRIX_OWNER).trim() : null,
    });
    const messages = createMessageStore();
    const questions = createQuestionStore();
    const routes = createReplyRouter();
    const telegram = config.botToken ? createTelegramApi(config.botToken) : null;
    const hub = createChannelHub({ state });
    const deps = { telegram, state, messages, questions, routes, config, hub, logger };
    runtimeFlags.botRunning = false;
    runtimeFlags.botUsername = null;
    info.botUsername = null;
    info.startedAt = null;

    const h = { bot: null, deps, config, hub, matrix: null, mcp: null };
    handle = h;

    try {
      if (config.transport === 'http') {
        h.mcp = createHttpServer({ config, logger, runtime: runtimeFlags, deps });
        await h.mcp.start(config.port, config.host);
        const shown = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
        logger.info(`MCP pe http://${shown}:${config.port}/mcp (auth: Bearer <cheia MCP>).`);
        if (!['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
          logger.warn(`Serverul ascultă pe ${config.host} — accesibil în rețea. Pune-l în spatele TLS dacă îl expui.`);
        }
      } else {
        await startStdio(deps, logger);
        logger.info('MCP pe stdio (fără port, fără cheie).');
      }
    } catch (err) {
      handle = null;
      info.state = 'error';
      info.error = err.code === 'EADDRINUSE' ? `Portul ${config.port} e ocupat (altă instanță rulează?).` : String(err.message ?? err);
      throw err;
    }

    // Canalele pornesc independent: dacă unul cade, celălalt merge mai departe.
    startTelegram(h);
    if (matrixConfigured()) {
      // În fundal: login-ul/sync-ul Matrix nu blochează pornirea. Eroarea rămâne vizibilă în GUI.
      startMatrix(h).catch((err) => logger.error(`Matrix nu a pornit: ${err?.message ?? err}`));
    } else {
      hub.set('matrix', { configured: false });
    }
    refreshState();
  }

  async function stop() {
    const h = handle;
    if (!h) return;
    handle = null;
    await stopTelegram(h);
    await stopMatrix(h);
    if (h.mcp) {
      await new Promise((r) => {
        h.mcp.httpServer.close(() => r());
        h.mcp.httpServer.closeAllConnections?.();
      });
    }
    info.state = telegramConfigured() || matrixConfigured() ? 'stopped' : 'needs_token';
    info.startedAt = null;
  }

  async function restart() {
    await stop();
    await start();
  }

  /** Salvează un token nou (după validare) și repornește. */
  async function setToken(token) {
    const me = await checkToken(token);
    saveEnvVar('BOT_TOKEN', token);
    env.BOT_TOKEN = token;
    await stop();
    await start().catch(() => {});
    return me;
  }

  /**
   * Configurează Matrix din GUI: homeserver + cont + parolă + contul tău. Parola se folosește O SINGURĂ DATĂ
   * pentru login; pe disc rămâne doar sesiunea (token + cheile de criptare), niciodată parola.
   * La eșec, configurația veche rămâne neatinsă.
   */
  async function setMatrix({ homeserver, user, password, owner, reset = false }) {
    let u = String(user ?? '').trim();
    let hs = String(homeserver ?? '').trim();
    const ownerId = String(owner ?? '').trim();
    if (!u) throw Object.assign(new Error('bad_user'), { code: 'bad_user' });
    if (!MXID_RE.test(ownerId)) throw Object.assign(new Error('bad_owner'), { code: 'bad_owner' });
    const parsed = parseUserId(u);
    if (!parsed) throw Object.assign(new Error('bad_user'), { code: 'bad_user' });
    if (!hs && parsed.server) hs = parsed.server; // „@bot:matrix.example.org" → server deducem noi
    if (!hs) throw Object.assign(new Error('bad_server'), { code: 'bad_server' });
    if (typeof password !== 'string' || password === '') {
      // Fără parolă e permis doar dacă e aceeași identitate (sesiune deja salvată).
      const same = env.MATRIX_HOMESERVER === hs && env.MATRIX_USER === u;
      if (!same) throw Object.assign(new Error('needs_password'), { code: 'needs_password' });
    }
    const prev = ['MATRIX_HOMESERVER', 'MATRIX_USER', 'MATRIX_OWNER'].map((k) => [k, env[k]]);
    await stop();
    env.MATRIX_HOMESERVER = hs; env.MATRIX_USER = u; env.MATRIX_OWNER = ownerId;
    pendingMatrixPassword = password || null;
    pendingMatrixReset = reset === true;
    try {
      await start();
      const h = handle;
      if (!h) throw new Error('not_started');
      h.deps.state.setMatrixOwner(ownerId);
      h.deps.state.setEnabled('matrix', true);
      // start() pornește Matrix în fundal; aici așteptăm rezultatul ca să putem răspunde omului.
      await waitMatrix(h);
    } catch (err) {
      // revenire la configurația veche
      for (const [k, v] of prev) { if (v === undefined) delete env[k]; else env[k] = v; }
      pendingMatrixPassword = null;
      await stop().catch(() => {});
      await start().catch(() => {});
      throw err;
    }
    saveEnvVar('MATRIX_HOMESERVER', hs);
    saveEnvVar('MATRIX_USER', u);
    saveEnvVar('MATRIX_OWNER', ownerId);
    return { account: handle?.matrix?.account ?? null };
  }

  /** Așteaptă (max 45 s) până Matrix e pornit sau a eșuat; aruncă eroarea la eșec. */
  async function waitMatrix(h) {
    const t0 = Date.now();
    for (;;) {
      const e = h.hub.get('matrix');
      if (e.sender && (h.deps.state.matrixChatId || Date.now() - t0 > 30000)) return; // sender + camera pentru owner (invitația e trimisă)
      if (e.error) {
        throw Object.assign(new MatrixError(e.error, { errcode: errcodeFor(e.errorCode) }), { code: e.errorCode });
      }
      if (Date.now() - t0 > 45000) throw Object.assign(new Error('timeout'), { code: 'unreachable' });
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const errcodeFor = (code) => ({ wrong_password: 'M_FORBIDDEN', insecure: 'HH_INSECURE', unreachable: 'HH_UNREACHABLE', sso_only: 'HH_NO_PASSWORD_LOGIN', needs_password: 'HH_NO_PASSWORD', newer_format: 'HH_NEWER_FORMAT', rate_limited: 'M_LIMIT_EXCEEDED' }[code] ?? null);

  /** Verificare cu emoji, din GUI: accept | confirm (se potrivesc) | decline (refuz / nu se potrivesc). */
  async function matrixVerify(action, flowId) {
    const m = handle?.matrix;
    if (!m) throw Object.assign(new Error('not_configured'), { code: 'not_configured' });
    return m.verify(action, flowId);
  }

  /** Parola Matrix a expirat: userul o reintroduce (aceeași identitate, aceleași chei). */
  async function matrixPassword(password, { reset = false } = {}) {
    if (!matrixConfigured()) throw Object.assign(new Error('not_configured'), { code: 'not_configured' });
    return setMatrix({ homeserver: env.MATRIX_HOMESERVER, user: env.MATRIX_USER, password, owner: env.MATRIX_OWNER, reset });
  }

  /** Scoate complet Matrix din configurație (nu șterge cheile de pe disc). */
  async function removeMatrix() {
    for (const k of ['MATRIX_HOMESERVER', 'MATRIX_USER', 'MATRIX_OWNER', 'MATRIX_PASSWORD']) { delete env[k]; removeEnvVar(k); }
    await stop();
    await start().catch(() => {});
  }

  /** Pornește/oprește un canal fără să atingă celălalt canal. */
  async function setChannelEnabled(channel, enabled) {
    const h = handle;
    if (!h || !['telegram', 'matrix'].includes(channel)) throw Object.assign(new Error('not_running'), { code: 'not_running' });
    h.deps.state.setEnabled(channel, enabled);
    if (channel === 'telegram') {
      await stopTelegram(h);
      if (enabled) startTelegram(h); else h.hub.set('telegram', { sender: null, error: null });
    } else {
      await stopMatrix(h);
      if (enabled) await startMatrix(h).catch((err) => logger.error(`Matrix nu a pornit: ${err?.message ?? err}`));
      else h.hub.set('matrix', { sender: null, error: null });
    }
    refreshState();
  }

  function setDefaultChannel(channel) {
    const h = handle;
    if (!h) throw Object.assign(new Error('not_running'), { code: 'not_running' });
    h.deps.state.setDefaultChannel(channel);
  }

  return {
    start, stop, restart, setToken, saveEnvVar, setMatrix, matrixPassword, matrixVerify, removeMatrix, setChannelEnabled, setDefaultChannel,
    get handle() { return handle; },
    status() {
      const cfg = handle?.config;
      const port = cfg?.port ?? Number(env.PORT ?? 3000);
      const transport = cfg?.transport ?? (env.MCP_TRANSPORT ?? 'http');
      const channels = handle
        ? handle.hub.list()
        : ['telegram', 'matrix'].map((c) => ({ channel: c, configured: c === 'telegram' ? telegramConfigured() : matrixConfigured(), enabled: true, running: false, account: null, destination: false, default: false, error: null }));
      const mx = handle?.hub.get('matrix');
      return {
        version: SERVER_INFO.version,
        state: info.state,
        error: info.error,
        bot: { username: info.botUsername },
        tokenSet: Boolean(env.BOT_TOKEN),
        tokenHint: tokenHint(env.BOT_TOKEN),
        transport,
        port,
        mcpUrl: transport === 'http' ? `http://127.0.0.1:${port}/mcp` : null,
        mcpUrls: transport === 'http' ? mcpUrls(cfg?.host ?? (env.HOST || '127.0.0.1'), port) : [],
        ownerClaimed: handle?.deps.state.isClaimed === true,
        destinationKnown: handle?.deps.state.chatId != null,
        channels,
        matrix: {
          configured: matrixConfigured(),
          homeserver: env.MATRIX_HOMESERVER ?? null,
          user: env.MATRIX_USER ?? null,
          owner: env.MATRIX_OWNER ?? null,
          account: mx?.account ?? null,
          error: mx?.errorCode ?? null,
          destinationKnown: handle?.deps.state.matrixChatId != null,
          welcomed: handle?.deps.state.matrixWelcomed === true,
          verification: handle?.matrix?.client?.crossSigning?.state ?? null,
          verify: handle?.matrix?.currentVerification?.() ?? null,
        },
        uptimeS: info.startedAt ? Math.round((Date.now() - info.startedAt) / 1000) : 0,
        dataDir: dir(),
      };
    },
    apiKey() {
      if (!transportIsHttp(env)) return null;
      if (!env.MCP_API_KEY) env.MCP_API_KEY = loadOrCreateApiKey(env).key; // cheia există și înainte de token
      return env.MCP_API_KEY;
    },
    /** Mesaj de test pe un canal (implicit: canalul implicit). */
    async sendTest(text, channel) {
      const h = handle;
      if (!h) throw new Error('no_destination');
      const want = channel ?? h.hub.defaultChannel() ?? 'telegram';
      const dest = h.deps.state.destination(want);
      const sender = h.hub.sender(want);
      if (dest == null) throw new Error('no_destination');
      if (!sender) throw new Error('channel_down');
      await sender.sendMessage({ chatId: dest, text });
    },
  };
}

/** URL-urile la care poate fi atins MCP-ul, după adresa de bind. */
export function mcpUrls(host, port) {
  const mk = (h) => `http://${h.includes(':') ? `[${h}]` : h}:${port}/mcp`;
  if (host === '0.0.0.0' || host === '::') {
    const ips = [];
    for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (!a.internal && a.family === 'IPv4') ips.push(a.address);
    return ['127.0.0.1', ...ips].map(mk);
  }
  return [mk(host === 'localhost' ? '127.0.0.1' : host)];
}

function transportIsHttp(env) {
  return (env.MCP_TRANSPORT ?? 'http').trim().toLowerCase() === 'http';
}
