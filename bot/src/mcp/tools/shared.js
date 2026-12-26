/**
 * Helpere comune tool-urilor MCP care trimit/citesc mesaje.
 * Fiecare agent trimite doar către chatul în care a fost creat (agent.chat_id);
 * răspunsurile sunt JSON serializat ca text în `content`.
 */

/** Răspuns tool de succes: JSON serializat (pretty) ca text. */
export function jsonResult(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

/** Răspuns tool de eroare: mesaj prietenos pentru agenți (isError: true). */
export function errorResult(message) {
  if (message instanceof ChannelError) message = message.message;
  let text = String(message);
  // Telegram 403 = userul nu a apăsat Start la bot (sau l-a blocat): mesaj clar.
  if (/Telegram API error 403/.test(text)) {
    text +=
      ' — The recipient has not started this bot (or blocked it). Ask the user to open the bot in Telegram and press Start, then retry.';
  }
  return { content: [{ type: 'text', text }], isError: true };
}

/** Mesaj comun când agentul nu are destinație (ex. rând vechi nemigrat). */
export const NO_DESTINATION_ERROR =
  'This agent has no destination chat. Recreate it with /agent new <name> in the chat where messages should arrive.';

/** Userul a oprit primirea mesajelor de pe Telegram (/replies off). */
export const REPLIES_DISABLED_ERROR =
  'Telegram replies are disabled by the user (/replies off). No Telegram messages are available to agents. The user can re-enable them with /replies on.';

export class ChannelError extends Error {}

/** Valorile acceptate de parametrul opțional `channel` al uneltelor. */
export const CHANNEL_NAMES = ['telegram', 'matrix'];

export const CHANNEL_PARAM_DESCRIPTION =
  'Optional. Which channel to use: "telegram" or "matrix". ' +
  'Omit it to use this agent\'s default channel. Use it when the user tells you where to reach them ' +
  '(e.g. "keep me posted on Matrix" → channel "matrix"; "ping me on Telegram" → channel "telegram") ' +
  'and keep using that channel for the rest of that conversation. get_me lists the channels connected to this agent.';

/**
 * Canalele conectate ale agentului: { telegram: { chatId }, matrix: { chatId } }.
 * Fără `agent.destinations` (agent clasic) există un singur canal, Telegram.
 */
export function connectedDestinations(agent) {
  if (agent?.destinations && typeof agent.destinations === 'object') {
    const out = {};
    for (const [name, d] of Object.entries(agent.destinations)) {
      if (d && d.chatId !== undefined && d.chatId !== null && String(d.chatId) !== '') out[name] = d;
    }
    return out;
  }
  const id = getAgentChatId(agent);
  return id === null ? {} : { telegram: { chatId: id } };
}

/**
 * Alege canalul/canalele pentru un apel de unealtă. Fără mutare tăcută pe alt
 * canal: dacă agentul cere un canal neconectat sau indisponibil → eroare clară.
 * @param {{ agent: object, telegram?: object, channels?: object }} deps
 * @param {string|undefined} requested  'telegram' | 'matrix' | 'any' | undefined
 * @param {{ any?: boolean }} [opts]  `any` permite „toate canalele conectate” (citire/așteptare)
 * @returns {Array<{ channel: string, sender: object, chatId: number|string }>}
 */
export function pickTargets(deps, requested, { any = false, read = false } = {}) {
  const { agent, telegram, channels } = deps;
  const dests = connectedDestinations(agent);
  const names = Object.keys(dests);
  if (names.length === 0) throw new ChannelError(NO_DESTINATION_ERROR);
  const senderFor = (name) => channels?.[name] ?? (name === 'telegram' ? telegram : null);
  const build = (name) => {
    const sender = senderFor(name);
    if (!sender && !read) {
      throw new ChannelError(
        `The "${name}" channel is not available on this server right now. Tell the user, or use another connected channel (${names.filter((n) => n !== name).join(', ') || 'none'}).`
      );
    }
    return { channel: name, sender, chatId: dests[name].chatId };
  };
  const want = typeof requested === 'string' ? requested.trim().toLowerCase() : '';
  if (want === 'any') {
    if (!any) throw new ChannelError('channel "any" is only valid for reading/waiting tools.');
    return names.map(build);
  }
  if (want) {
    if (!dests[want]) {
      throw new ChannelError(
        `The "${want}" channel is not connected to this agent (connected: ${names.join(', ')}). ` +
          'Ask the user to message the HeyHuman bot on that channel with "agent connect" and paste you the code, then call add_channel.'
      );
    }
    return [build(want)];
  }
  const def = dests[agent?.channel] ? agent.channel : names[0];
  return [build(def)];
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
 * Chatul destinație al agentului (agent.chat_id) sau null dacă lipsește.
 * @param {{ chat_id?: number | string | null }} agent — contextul sesiunii MCP
 * @returns {number | string | null}
 */
export function getAgentChatId(agent) {
  const id = agent?.chat_id;
  if (id === undefined || id === null || String(id).trim() === '') return null;
  return id;
}

/**
 * Cheia cursorului de citire din memoria efemeră (un cursor per agent).
 * @param {{ agent_id?: number | string, agent_name?: string, chat_id?: number | string | null }} agent
 * @returns {string | null}
 */
export function agentCursorKey(agent) {
  if (agent?.agent_id !== undefined && agent?.agent_id !== null) {
    return `agent:${agent.agent_id}`;
  }
  if (agent?.agent_name) {
    return `agent:${agent.agent_name}:${agent?.chat_id ?? ''}`;
  }
  return null;
}

/**
 * Reține mesajul trimis de agent ca țintă pentru reply-urile de pe Telegram
 * (mapare message_id → agent/sesiune, doar în memoria procesului).
 */
export function registerSentMessage(routes, { chatId, messageId, agent, extra }) {
  if (!routes?.register || messageId === undefined || messageId === null) return;
  routes.register({
    chatId,
    messageId,
    agentId: agent?.agent_id ?? null,
    agentName: agent?.agent_name ?? null,
    sessionId: extra?.sessionId ?? null,
  });
}
