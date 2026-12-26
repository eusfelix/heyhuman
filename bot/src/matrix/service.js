/**
 * Canalul Matrix al botului găzduit: leagă clientul Matrix (login cu parolă,
 * E2EE) de aceleași servicii ca botul Telegram — DB (users/agents), stocul
 * efemer de mesaje, rutarea pe reply și întrebările ask_question.
 *
 * Utilizatorii vorbesc cu botul în DM (sau îl invită într-o cameră) și folosesc
 * comenzile cu prefix `!` (Element interceptează `/`): !start, !agent new,
 * !agents, !replies, !language, !help.
 */

import path from 'node:path';
import { createMatrixClient } from './client.js';
import { createMatrixSender } from './sender.js';
import { answerByMessage, answerByReaction } from './qa.js';
import { toMatrixCommands } from './format.js';
import { t, th, availableLanguages } from '../i18n/index.js';
import { escapeHtml } from '../lib/html.js';
import { generateApiKey, hashApiKey } from '../lib/keys.js';
import { ingestMessage } from '../services/ingest.js';
import { applyReplies, isRepliesOn } from '../bot/handlers/replies.js';
import { agentsView } from '../bot/views.js';
import { destinationLabel } from '../bot/destination.js';

export const COMMANDS = ['start', 'help', 'agents', 'agent', 'replies', 'language', 'keys', 'menu'];

/** `!agent new foo` → { cmd: 'agent', args: 'new foo' }; null dacă nu e o comandă cunoscută. */
export function parseCommand(text) {
  const m = /^!\s?([a-z]+)(?:\s+([\s\S]*))?$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  return COMMANDS.includes(cmd) ? { cmd, args: (m[2] ?? '').trim() } : null;
}

/** Text HTML din catalog (cu /comenzi Telegram) → variantă Matrix (!comenzi). */
const R = (lang, key, params) => toMatrixCommands(th(lang, key, params));

/** Limitare simplă: max `limit` evenimente / `windowMs` per cheie. */
function createLimiter({ limit, windowMs, now = () => Date.now() }) {
  const hits = new Map();
  return (key) => {
    const t0 = now();
    const list = (hits.get(key) ?? []).filter((x) => t0 - x < windowMs);
    if (list.length >= limit) { hits.set(key, list); return false; }
    list.push(t0);
    hits.set(key, list);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => t0 - x < windowMs)) hits.delete(k);
    return true;
  };
}

export function createMatrixService({ config, db, logger, messages, routes, questions, events, links = null, client: injected = null }) {
  const mx = config.matrix;
  const client = injected ?? createMatrixClient({
    homeserver: mx.homeserver,
    user: mx.user,
    password: mx.password,
    stateDir: mx.stateDir,
    storeKey: mx.storeKey,
    encryption: mx.encryption,
    allowHttp: mx.allowHttp,
    displayName: mx.displayName,
    resetCrossSigning: mx.resetCrossSigning,
    logger,
  });
  client.on('crosssigning', ({ state }) => {
    if (state === 'ok') logger.info('Matrix: device-ul botului este semnat (cross-signing).');
    else if (state === 'foreign') logger.warn('Matrix: contul botului are deja o identitate de criptare pe care botul nu o deține, deci device-ul rămâne „neverificat" în Element. Dacă vrei să o înlocuiască, setează MATRIX_CROSS_SIGNING_RESET=1 și repornește o dată.');
    else if (state === 'needs_password') logger.warn('Matrix: serverul cere parola pentru configurarea verificării (verifică MATRIX_PASSWORD).');
  });
  // Verificarea interactivă cu emoji NU se oferă pe hosted: nu există cu ce compara onest (botul n-are ecran), iar
  // device-ul botului e deja semnat automat (cross-signing). Refuzăm politicos, în limba omului.
  client.on('verification', async (v) => {
    if (v.state !== 'requested') return;
    try {
      const { lang } = await langOf(v.userId);
      await client.verification.cancel(v.flowId);
      await say(v.roomId, R(lang, 'mx_verify_not_needed'));
    } catch (err) { logger.warn?.('Matrix: nu am putut refuza cererea de verificare:', err?.message ?? err); }
  });
  const sender = createMatrixSender(client, { t, logger });
  const deps = { db, config, logger, messages, routes, questions, events };
  const allowCommand = createLimiter({ limit: 12, windowMs: 30000 });
  const allowInvite = createLimiter({ limit: 30, windowMs: 3600000 });
  const allowHint = createLimiter({ limit: 1, windowMs: 3600000 });

  async function langOf(mxid) {
    const user = await db.findUserByMatrixId(mxid).catch(() => null);
    return { user, lang: user?.language ?? config.defaultLanguage };
  }

  const say = (roomId, html, replyTo) => client.sendText(roomId, html, { parseMode: 'HTML', replyTo: replyTo ?? null });

  // Primul pas fără comenzi: după bun-venit, „1" = agent nou, „2" = am deja un agent (în camera respectivă, 1 oră).
  const onboarding = new Map();
  const ONBOARD_TTL = 3600000;
  async function welcome(room, sender_, lang) {
    await say(room, R(lang, 'mx_welcome'));
    onboarding.set(`${room}|${sender_}`, Date.now() + ONBOARD_TTL);
  }
  async function onboardingChoice(m, user, lang) {
    const key = `${m.roomId}|${m.sender}`;
    const until = onboarding.get(key);
    if (!until || until < Date.now()) return false;
    const txt = (m.text ?? '').trim().toLowerCase().replace(/[.!)]+$/, '');
    const choice = ['1', '1️⃣'].includes(txt) ? 'new' : ['2', '2️⃣'].includes(txt) ? 'have' : null;
    if (!choice) return false;
    onboarding.delete(key);
    if (choice === 'have') { await connectPrompt(m, lang); return true; }
    const base = t(lang, 'default_agent_name');
    let name = base;
    for (let i = 2; await db.findAgentByName(user.id, name); i += 1) name = `${base} ${i}`;
    await createAgent(m, user, lang, name);
    return true;
  }

  // ── comenzi ──────────────────────────────────────────────────────────────
  async function runCommand(m, { cmd, args }) {
    const { user, lang } = await langOf(m.sender);
    const room = m.roomId;
    const needUser = async () => {
      if (user) return true;
      await say(room, R(lang, 'mx_start_first'));
      return false;
    };

    switch (cmd) {
      case 'start':
      case 'menu': {
        if (!user) {
          await db.createUser({ matrixUserId: m.sender, language: config.defaultLanguage });
          await welcome(room, m.sender, config.defaultLanguage);
        } else if ((await db.listAgents(user.id)).length === 0) {
          await welcome(room, m.sender, lang);
        } else {
          await say(room, R(lang, 'mx_home'));
        }
        return;
      }
      case 'help':
        await say(room, R(lang, 'mx_help'));
        return;
      case 'keys':
        await say(room, R(lang, 'keys_moved'));
        return;
      case 'language': {
        const want = args.toLowerCase();
        if (!want) { await say(room, R(lang, 'mx_choose_language')); return; }
        if (!availableLanguages().includes(want)) { await say(room, escapeHtml(t(lang, 'invalid_language'))); return; }
        if (!user) await db.createUser({ matrixUserId: m.sender, language: want });
        else await db.setLanguage(user.id, want);
        await say(room, `✅ ${escapeHtml(t(want, 'language_set'))}`);
        if (!user) await welcome(room, m.sender, want);
        return;
      }
      case 'agents': {
        if (!(await needUser())) return;
        await say(room, toMatrixCommands(agentsView(lang, await db.listAgents(user.id)).text));
        return;
      }
      case 'replies': {
        if (!(await needUser())) return;
        const arg = args.toLowerCase();
        if (arg === 'on' || arg === 'off') {
          const enabled = arg === 'on';
          await applyReplies(deps, user.id, enabled);
          await say(room, R(lang, enabled ? 'mx_replies_enabled' : 'mx_replies_disabled'));
        } else if (arg === '' || arg === 'status') {
          await say(room, R(lang, (await isRepliesOn(db, user)) ? 'mx_replies_status_on' : 'mx_replies_status_off'));
        } else {
          await say(room, R(lang, 'mx_usage_replies'));
        }
        return;
      }
      case 'agent':
        await agentCommand(m, user, lang, args);
        return;
      default:
    }
  }

  async function agentCommand(m, user, lang, args) {
    const room = m.roomId;
    const [sub = '', ...words] = args.split(/\s+/);
    const rest = words.join(' ');

    // „agent connect": camera aceasta devine al doilea canal al unui agent existent
    // (nu cere cont Matrix existent — userul poate veni de pe Telegram).
    if (sub.toLowerCase() === 'connect' && links) {
      await connectPrompt(m, lang);
      return;
    }
    if (!user) { await say(room, R(lang, 'mx_start_first')); return; }

    if (sub.toLowerCase() === 'disconnect') {
      const ch = words[words.length - 1]?.toLowerCase() ?? '';
      const ref = words.slice(0, -1).join(' ').trim();
      if (!ref || !['telegram', 'matrix'].includes(ch)) { await say(room, R(lang, 'usage_disconnect')); return; }
      const res = await db.removeAgentChannel({ userId: user.id, ref, channel: ch });
      const key = res === 'ok' ? 'channel_removed' : res === 'last_channel' ? 'channel_last' : res === 'not_connected' ? 'channel_not_connected' : 'agent_not_found';
      await say(room, R(lang, key, { channel: t(lang, `channel_name_${ch}`) }));
      return;
    }

    if (sub.toLowerCase() === 'revoke') {
      const ref = rest.trim();
      if (!ref) { await say(room, R(lang, 'usage_agent_new')); return; }
      const revoked = await db.revokeAgent({ userId: user.id, ref });
      await say(room, R(lang, revoked ? 'agent_revoked' : 'agent_not_found'));
      return;
    }
    if (sub.toLowerCase() !== 'new') { await say(room, R(lang, 'usage_agent_new')); return; }

    const name = Array.from(rest.trim()).slice(0, 64).join('');
    if (!name) { await say(room, R(lang, 'usage_agent_new')); return; }
    if (await db.findAgentByName(user.id, name)) { await say(room, R(lang, 'agent_name_taken', { name })); return; }

    await createAgent(m, user, lang, name);
  }

  async function connectPrompt(m, lang) {
    if (!links) return;
    const info = client.roomInfo(m.roomId);
    const code = links.create({
      channel: 'matrix', externalId: m.sender, chatId: m.roomId,
      chatType: info?.direct ? 'private' : 'group', chatTitle: info?.name ?? null, lang,
    });
    await say(m.roomId, R(lang, 'connect_prompt', { prompt: t(lang, 'connect_agent_prompt', { code }) }));
  }

  async function createAgent(m, user, lang, name) {
    const room = m.roomId;
    const info = client.roomInfo(room);
    if (!info) { await say(room, escapeHtml(t(lang, 'error_generic'))); return; }
    const destination = {
      chat_id: room,
      chat_type: info.direct ? 'private' : 'group',
      chat_title: info.name,
    };
    const chatLabel = destinationLabel(lang, destination);
    const apiKey = generateApiKey();
    const keyText = R(lang, 'agent_registered', { name, key: apiKey, chat: chatLabel });
    const promptText = `${R(lang, 'agent_prompt_intro')}\n\n<pre>${escapeHtml(t(lang, 'agent_prompt', { key: apiKey, url: config.mcpUrl }))}</pre>`;

    // Cheia rămâne într-un chat privat ȘI criptat: în cameră doar dacă e DM criptat.
    const inPlace = info.direct && (info.encrypted || !client.encryptionAvailable);
    if (!inPlace) {
      try {
        const dm = await client.ensureDirectRoom(m.sender);
        await say(dm, `${keyText}\n\n${promptText}`);
      } catch (err) {
        logger.warn('Matrix: nu am putut trimite cheia în DM:', err?.message ?? err);
        await say(room, R(lang, 'mx_not_in_room_dm'));
        return;
      }
    }
    const agent = await db.registerAgent({
      userId: user.id, name, apiKeyHash: hashApiKey(apiKey),
      chatId: room, chatType: destination.chat_type, chatTitle: destination.chat_title,
      channel: 'matrix', destId: room,
    });
    if (inPlace) {
      await say(room, keyText);
      await say(room, promptText);
    } else {
      const note = info.direct && !info.encrypted ? `\n${R(lang, 'mx_key_unencrypted_note')}` : '';
      await say(room, R(lang, 'agent_key_sent_dm', { name: agent.name, chat: chatLabel }) + note);
    }
  }

  // ── evenimente ───────────────────────────────────────────────────────────
  client.on('message', async (m, room) => {
    try {
      const cmd = parseCommand(m.text);
      if (cmd && m.contentType === 'text') {
        if (!allowCommand(m.sender)) return;
        await runCommand(m, cmd);
        return;
      }
      const { user: who, lang } = await langOf(m.sender);
      if (who && m.contentType === 'text' && m.text && (await onboardingChoice(m, who, lang))) return;
      const lineFor = (option) => t(lang, 'question_answered', { option });
      if (m.text && (await answerByMessage({ message: m, questions, sender, lineFor }))) return;

      const { stored, answered } = await ingestMessage(
        { chatId: m.roomId, fromUserId: m.sender, text: m.text, contentType: m.contentType, replyToMessageId: m.replyToEventId },
        deps
      );
      if (answered) {
        await sender.markAnswered({ chatId: answered.chatId, messageId: answered.messageId, text: answered.text, line: t(lang, 'question_answered_text') });
      } else if (!stored && room?.direct && m.contentType === 'text' && allowHint(m.roomId)) {
        const { user } = await langOf(m.sender);
        if (!user) {
          // Orice primul mesaj pornește onboarding-ul (nu doar !start).
          await db.createUser({ matrixUserId: m.sender, language: config.defaultLanguage });
          await welcome(m.roomId, m.sender, config.defaultLanguage);
        }
      }
    } catch (err) {
      logger.warn('Matrix: eroare la procesarea mesajului:', err?.message ?? err);
    }
  });

  client.on('reaction', async (r) => {
    try {
      const { lang } = await langOf(r.sender);
      await answerByReaction({ reaction: r, questions, sender, lineFor: (option) => t(lang, 'question_answered', { option }) });
    } catch (err) {
      logger.warn('Matrix: eroare la procesarea reacției:', err?.message ?? err);
    }
  });

  client.on('invite', async (inv) => {
    if (mx.autojoin !== 'all') return;
    if (!allowInvite('all')) { logger.warn('Matrix: prea multe invitații, o ignor.'); return; }
    try {
      await client.joinRoom(inv.roomId);
      const info = client.roomInfo(inv.roomId);
      if (info?.direct) {
        const { lang } = await langOf(inv.inviter ?? '');
        await say(inv.roomId, R(lang, 'mx_invite_greeting'));
      }
    } catch (err) {
      logger.warn('Matrix: nu am putut intra în cameră:', err?.message ?? err);
    }
  });

  client.on('undecryptable', async ({ roomId, sender: who }) => {
    try {
      const { lang } = await langOf(who);
      await say(roomId, R(lang, 'mx_undecryptable'));
    } catch { /* camera poate fi inaccesibilă */ }
  });

  client.on('abandoned', async ({ roomId }) => {
    try { await client.leaveRoom(roomId); } catch { /* ok */ }
  });

  return {
    client,
    sender,
    get running() { return client.status === 'running'; },
    async start() {
      const me = await client.start();
      logger.info(`Matrix pornit: ${me.userId} (device ${me.deviceId}${client.encryptionAvailable ? ', E2EE' : ', fără E2EE'})`);
      return me;
    },
    stop: () => client.stop(),
  };
}

/** Directorul implicit de stare Matrix (în afara bot/, ca să nu fie atins de deploy). */
export function defaultStateDir(cwd = process.cwd()) {
  return path.resolve(cwd, '..', '.heyhuman-matrix');
}
