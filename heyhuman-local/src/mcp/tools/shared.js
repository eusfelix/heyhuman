/**
 * Helpere comune tool-urilor MCP care trimit/citesc mesaje.
 * În varianta single există o singură destinație (chat-ul ownerului, din
 * `state.chatId`); răspunsurile sunt JSON serializat ca text în `content`.
 */

/** Răspuns tool de succes: JSON serializat (pretty) ca text. */
export function jsonResult(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

/** Răspuns tool de eroare: mesaj prietenos pentru agenți (isError: true). */
export function errorResult(message) {
  return { content: [{ type: 'text', text: String(message) }], isError: true };
}

/** Ownerul nu și-a încărcat încă chat-ul destinație (nu a dat /start). */
export const NOT_CONFIGURED_ERROR =
  'This bot has no destination chat yet. The owner must send /start to the bot on Telegram first, then retry.';


/** Ownerul a oprit primirea mesajelor de pe Telegram (/replies off). */
export const REPLIES_DISABLED_ERROR =
  'Telegram replies are disabled by the owner (/replies off). No Telegram messages are available to the agent. The owner can re-enable them with /replies on.';

export class ChannelError extends Error {}

/** Valorile acceptate de parametrul opțional `channel` al tool-urilor. */
export const CHANNEL_NAMES = ['telegram', 'matrix'];

export const CHANNEL_PARAM_DESCRIPTION =
  'Optional. Which channel to use: "telegram" or "matrix". ' +
  'Omit it to use the owner\'s default channel. Use it when the user tells you where to reach them ' +
  '(e.g. "keep me posted on Matrix" → channel "matrix"; "ping me on Telegram" → channel "telegram") ' +
  'and keep using that channel for the rest of that conversation. get_me lists the active channels.';

/** Hub minimal (doar Telegram) când tool-urile sunt înregistrate fără hub — teste / stdio vechi. */
function telegramOnlyHub(telegram, state) {
  return {
    usable: (c) => c === 'telegram',
    sender: (c) => (c === 'telegram' ? telegram ?? null : null),
    get: () => null,
    defaultChannel: () => 'telegram',
  };
}

const CHANNEL_LABEL = { telegram: 'Telegram', matrix: 'Matrix' };

/**
 * Alege canalul/canalele pentru un apel de tool. Fără mutare tăcută pe alt canal: dacă agentul cere un
 * canal neconfigurat, dezactivat sau căzut → eroare clară.
 * @param {{ state: object, hub: object }} deps
 * @param {string|undefined} requested 'telegram' | 'matrix' | 'any' | undefined
 * @param {{ any?: boolean, read?: boolean }} [opts] `any` = toate canalele active (citire/așteptare);
 *   `read` = nu cere sender (citirea mesajelor stocate merge și cât canalul e căzut)
 * @returns {Array<{ channel: string, sender: object|null, chatId: number|string }>}
 */
export function pickTargets({ state, hub: hubIn, telegram }, requested, { any = false, read = false } = {}) {
  const hub = hubIn ?? telegramOnlyHub(telegram, state);
  const usable = CHANNEL_NAMES.filter((c) => hub.usable(c));
  if (usable.length === 0) {
    throw new ChannelError(
      'No channel is set up. The owner has to connect Telegram or Matrix in the HeyHuman app (local GUI), then retry.'
    );
  }
  const others = (c) => usable.filter((x) => x !== c).map((x) => `"${x}"`).join(', ') || 'none';
  const build = (name) => {
    const chatId = typeof state.destination === 'function' ? state.destination(name) : name === 'telegram' ? state.chatId : null;
    if (chatId === null || chatId === undefined || String(chatId) === '') {
      throw new ChannelError(
        name === 'telegram'
          ? NOT_CONFIGURED_ERROR
          : 'Matrix has no destination room yet. The owner must write to the bot on Matrix first (accept its invite), then retry.'
      );
    }
    const sender = hub.sender(name);
    if (!sender && !read) {
      throw new ChannelError(
        `The ${CHANNEL_LABEL[name]} channel is not running right now${hub.get(name)?.error ? ` (${hub.get(name).error})` : ''}. ` +
          `Tell the user, or use another active channel (${others(name)}).`
      );
    }
    return { channel: name, sender, chatId };
  };
  const want = typeof requested === 'string' ? requested.trim().toLowerCase() : '';
  if (want === 'any') {
    if (!any) throw new ChannelError('channel "any" is only valid for reading/waiting tools.');
    const ok = [];
    for (const c of usable) {
      try { ok.push(build(c)); } catch (err) { if (usable.length === 1) throw err; }
    }
    if (ok.length === 0) throw new ChannelError('No active channel has a destination yet. The owner must write to the bot first.');
    return ok;
  }
  if (want) {
    if (!CHANNEL_NAMES.includes(want)) throw new ChannelError(`Unknown channel "${want}". Use "telegram" or "matrix".`);
    if (!usable.includes(want)) {
      const why = hub.get(want)?.configured ? 'turned off by the owner' : 'not set up';
      throw new ChannelError(
        `The ${CHANNEL_LABEL[want]} channel is ${why}. Active channels: ${usable.map((x) => `"${x}"`).join(', ')}. ` +
          'Tell the user; do not switch channels on your own.'
      );
    }
    return [build(want)];
  }
  const def = hub.defaultChannel();
  return [build(def)];
}

/** Canalul unui chat id (camerele Matrix încep cu "!"). */
export function channelOfChat(chatId) {
  return typeof chatId === 'string' && chatId.startsWith('!') ? 'matrix' : 'telegram';
}

/**
 * Așteaptă `ms` milisecunde, întrerupând imediat la abort.
 * @param {number} ms
 * @param {{ addEventListener?: Function, removeEventListener?: Function }} [signal]
 */
export function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (ms <= 0) {
      resolve();
      return;
    }
    let timer;
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', done);
      resolve();
    };
    timer = setTimeout(done, ms);
    signal?.addEventListener?.('abort', done, { once: true });
  });
}

/**
 * Chatul destinație (state.chatId) sau null dacă încă nu e cunoscut.
 * @param {{ chatId?: number | string | null }} state — starea ownerului
 * @returns {number | string | null}
 */
export function getChatId(state) {
  const id = state?.chatId;
  if (id === undefined || id === null || String(id).trim() === '') return null;
  return id;
}

/**
 * Cheia cursorului de citire din memoria efemeră (un cursor per sesiune MCP).
 * @param {string | null | undefined} sessionId
 * @returns {string | null}
 */
export function cursorKey(sessionId) {
  if (sessionId === undefined || sessionId === null || sessionId === '') return null;
  return `session:${sessionId}`;
}

/**
 * Reține mesajul trimis de agent ca țintă pentru reply-urile de pe Telegram
 * (mapare message_id → sesiune, doar în memoria procesului).
 */
export function registerSentMessage(routes, { chatId, messageId, sessionId }) {
  if (!routes?.register || messageId === undefined || messageId === null) return;
  routes.register({ chatId, messageId, sessionId: sessionId ?? null });
}