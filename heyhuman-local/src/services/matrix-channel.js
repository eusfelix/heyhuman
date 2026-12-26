/**
 * Canalul Matrix al variantei locale (un singur owner).
 *
 * Primește mesaje DOAR de la contul Matrix al ownerului (config `MATRIX_OWNER`); orice alt cont e ignorat
 * (cel mult un răspuns politicos pe oră). Mesajele ownerului ajung în memoria efemeră (la fel ca pe Telegram),
 * răspunsurile la întrebări vin prin reacții / reply / număr (qa.js). Comenzile folosesc prefixul `!`
 * (Element interceptează `/`): !start !status !replies !language !help.
 */

import path from 'node:path';
import { createMatrixClient } from '../matrix/client.js';
import { createMatrixSender } from '../matrix/sender.js';
import { answerByMessage, answerByReaction } from '../matrix/qa.js';
import { escapeHtml } from '../matrix/format.js';
import { t, availableLanguages } from '../i18n/index.js';

const COMMANDS = ['start', 'status', 'replies', 'language', 'help'];

export function parseCommand(text) {
  const m = /^!\s?([a-z]+)(?:\s+([\s\S]*))?$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  return COMMANDS.includes(cmd) ? { cmd, args: (m[2] ?? '').trim() } : null;
}

/**
 * @param {object} p
 * @param {{ homeserver: string, user: string, password?: string, owner: string, allowHttp?: boolean, encryption?: boolean }} p.config
 * @param {string} p.stateDir  director persistent (în dataDir, NU lângă binar)
 * @param {object} p.state     createOwnerState()
 * @param {object} p.messages  p.questions  p.routes   store-urile efemere
 * @param {object} [p.client]  injectabil (teste)
 */
export function createMatrixChannel({ config, stateDir, state, messages, questions, routes, logger, client: injected = null, storeKey = null, storeName }) {
  const client = injected ?? createMatrixClient({
    homeserver: config.homeserver,
    user: config.user,
    password: config.password || undefined,
    stateDir,
    storeKey,
    storeName,
    encryption: config.encryption !== false,
    allowHttp: Boolean(config.allowHttp),
    displayName: 'HeyHuman',
    resetCrossSigning: Boolean(config.resetCrossSigning),
    logger,
  });
  const sender = createMatrixSender(client, { t, logger });
  const R = (key, params) => t(state.language, key, params);
  const say = (roomId, html, replyTo) => client.sendText(roomId, html, { parseMode: 'HTML', replyTo: replyTo ?? null });
  const lastHint = new Map(); // sender -> ts (un singur „bot privat" pe oră)

  const isOwner = (mxid) => state.isMatrixOwner(mxid);

  async function runCommand(m, { cmd, args }, room) {
    const roomId = m.roomId;
    switch (cmd) {
      case 'start': {
        if (room?.direct !== false) state.setMatrixChatId(roomId);
        state.setMatrixWelcomed();
        await say(roomId, R('mx_welcome'));
        return;
      }
      case 'help':
        await say(roomId, R('mx_help'));
        return;
      case 'status': {
        const chat = state.matrixChatId === roomId ? '✅' : state.matrixChatId ? 'other room' : '—';
        await say(roomId, R('mx_status', {
          account: escapeHtml(client.userId ?? config.user),
          chat,
          state: state.repliesEnabled ? 'ON' : 'OFF',
        }));
        return;
      }
      case 'replies': {
        const a = args.toLowerCase();
        if (a === 'on' || a === 'off') {
          state.setRepliesEnabled(a === 'on');
          await say(roomId, R(a === 'on' ? 'mx_replies_on' : 'mx_replies_off'));
        } else {
          await say(roomId, R('mx_usage_replies'));
        }
        return;
      }
      case 'language': {
        const want = args.toLowerCase();
        if (!availableLanguages().includes(want)) { await say(roomId, R('mx_language_usage')); return; }
        state.setLanguage(want);
        await say(roomId, t(want, 'mx_language_set'));
        return;
      }
      default:
    }
  }

  client.on('message', async (m, room) => {
    try {
      if (!isOwner(m.sender)) {
        const now = Date.now();
        if (room?.direct && now - (lastHint.get(m.sender) ?? 0) > 3600_000) {
          lastHint.set(m.sender, now);
          if (lastHint.size > 500) lastHint.clear();
          await say(m.roomId, R('mx_not_owner'));
        }
        return;
      }
      const cmd = parseCommand(m.text);
      if (cmd && m.contentType === 'text') { await runCommand(m, cmd, room); return; }

      // Primul mesaj al ownerului într-un chat privat fixează destinația; la prima scriere îl salutăm o dată.
      if (!state.matrixChatId && room?.direct !== false) state.setMatrixChatId(m.roomId);
      if (state.matrixChatId === m.roomId && !state.matrixWelcomed) {
        state.setMatrixWelcomed();
        await say(m.roomId, R('mx_welcome'));
      }
      if (state.matrixChatId !== m.roomId) return; // doar camera destinație
      if (!state.repliesEnabled) return;

      const lineFor = (option) => t(state.language, 'question_answered', { option });
      if (m.text && (await answerByMessage({ message: m, questions, sender, lineFor, isAllowed: isOwner }))) return;

      const replyTo = m.replyToEventId ?? null;
      const target = replyTo !== null && typeof routes?.resolve === 'function'
        ? routes.resolve({ chatId: m.roomId, messageId: replyTo }) : null;
      const stored = messages.add({
        chatId: m.roomId,
        fromUserId: m.sender,
        text: m.text ?? null,
        contentType: m.contentType,
        replyToMessageId: replyTo,
        targetSessionId: target?.sessionId ?? null,
      });
      if (stored === null) return;
      if (replyTo !== null && typeof questions?.resolveByReply === 'function') {
        const res = questions.resolveByReply({
          chatId: m.roomId,
          replyToMessageId: replyTo,
          answer: { type: 'text', text: m.text ?? null, contentType: m.contentType, fromUserId: m.sender, messageId: stored.id },
        });
        if (res.ok) await sender.markAnswered({ chatId: res.entry.chatId, messageId: res.entry.messageId, text: res.entry.text, line: t(state.language, 'question_answered_text') });
      }
    } catch (err) {
      logger?.warn?.('Matrix: eroare la procesarea mesajului:', err?.message ?? err);
    }
  });

  client.on('reaction', async (r) => {
    try {
      if (!isOwner(r.sender) || !state.repliesEnabled) return;
      await answerByReaction({ reaction: r, questions, sender, isAllowed: isOwner, lineFor: (o) => t(state.language, 'question_answered', { option: o }) });
    } catch (err) {
      logger?.warn?.('Matrix: eroare la procesarea reacției:', err?.message ?? err);
    }
  });

  // Verificare interactivă (emoji): doar la cererea ownerului, confirmată de om din GUI.
  client.on('verification', (v) => {
    if (v.state === 'requested' && !isOwner(v.userId)) client.verification.cancel(v.flowId).catch(() => {});
  });

  // Invitațiile: doar de la owner (altfel oricine ar putea umple botul de camere).
  client.on('invite', async (inv) => {
    try {
      if (!isOwner(inv.inviter ?? '')) { await client.leaveRoom?.(inv.roomId).catch(() => {}); return; }
      await client.joinRoom(inv.roomId);
      const info = client.roomInfo(inv.roomId);
      if (info?.direct !== false) state.setMatrixChatId(inv.roomId);
      state.setMatrixWelcomed();
      await say(inv.roomId, R('mx_welcome'));
    } catch (err) {
      logger?.warn?.('Matrix: nu am putut intra în cameră:', err?.message ?? err);
    }
  });

  client.on('undecryptable', async ({ roomId, sender: who }) => {
    try { if (isOwner(who)) await say(roomId, R('mx_undecryptable')); } catch { /* ok */ }
  });
  client.on('abandoned', async ({ roomId }) => { try { await client.leaveRoom(roomId); } catch { /* ok */ } });

  async function start() {
    await client.start();
    // Fără cameră încă: invită ownerul într-un chat privat, ca să-l vadă imediat în Element.
    if (!state.matrixChatId && state.matrixOwnerId) {
      try {
        const roomId = await client.ensureDirectRoom(state.matrixOwnerId);
        state.setMatrixChatId(roomId);
      } catch (err) {
        logger?.warn?.('Matrix: nu am putut invita ownerul:', err?.message ?? err);
      }
    }
  }

  return {
    client,
    sender,
    start,
    stop: () => client.stop(),
    get status() { return client.status; },
    get lastError() { return client.lastError; },
    get account() { return client.userId; },
    /** Cererea de verificare curentă a ownerului (sau una abia încheiată), pentru GUI. */
    currentVerification() {
      const now = Date.now();
      const list = client.verification.list().filter((v) => v && isOwner(v.userId));
      const live = list.filter((v) => ['requested', 'ready', 'sas'].includes(v.state)).at(-1);
      if (live) return live;
      return list.filter((v) => ['done', 'cancelled'].includes(v.state) && now - v.at < 30000).at(-1) ?? null;
    },
    async verify(action, flowId) {
      const cur = this.currentVerification();
      if (!cur || cur.flowId !== flowId) throw Object.assign(new Error('no_verification'), { code: 'no_verification' });
      if (action === 'accept' && cur.state === 'requested') return client.verification.accept(flowId);
      if (action === 'confirm' && cur.state === 'sas') return client.verification.confirm(flowId);
      if (action === 'decline' && ['requested', 'ready', 'sas'].includes(cur.state)) return client.verification.cancel(flowId);
      throw Object.assign(new Error('bad_action'), { code: 'bad_action' });
    },
  };
}

export const matrixStateDir = (dataDirPath) => path.join(dataDirPath, 'matrix');
