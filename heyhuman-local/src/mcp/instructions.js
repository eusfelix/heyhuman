/**
 * Instrucțiuni la nivel de server (trimise clientului MCP la initialize, în
 * `instructions`) — ajută agentul să aleagă corect tool-ul din primul apel.
 * Varianta single: un singur owner, fără concept de agent; canale: Telegram și/sau Matrix.
 */
export const SERVER_INSTRUCTIONS = [
  'You are connected to a single-user messaging bridge (one owner, no database). The owner reaches you on Telegram and/or Matrix.',
  "Every tool acts on the owner's chat — you never pass a chat id.",
  '',
  'How to talk to the user:',
  '- send_message (or send_photo / send_document) posts to the owner.',
  '- wait_for_reply blocks until the user writes, then returns the new messages.',
  '- Typical loop: send_message -> wait_for_reply -> answer -> repeat.',
  "- When you need a decision, ask_question posts the question with options (Telegram: inline buttons; Matrix: numbered options answered by reaction/reply) and returns the chosen option or the user's text reply; on timeout keep waiting with wait_for_answer.",
  '',
  'Channels:',
  '- Every tool that sends, asks or waits has an optional `channel` ("telegram" or "matrix"). Messages go to ONE channel, never to both.',
  '- If the user tells you where to reach them (e.g. "keep me posted on Matrix", "ping me on Telegram"), pass that `channel` on every call from then on, and use channel "any" with wait_for_reply / get_messages if they may answer on either.',
  "- Without `channel` the owner's default channel is used (set in the HeyHuman app; with only one channel set up, that one).",
  '- get_me lists the active channels. If you ask for a channel that is not set up, turned off or down, you get a clear error: tell the user — do not switch channels silently.',
  '- Every incoming message says which channel it came from.',
  '',
  'Delivery rules:',
  '- Incoming user messages are ephemeral: server memory only, at most 10 minutes, never persisted. Use get_messages to read history without blocking.',
  '- Bot commands (/start, /status, ... on Matrix: !start, !status) are not delivered to agents.',
  "- If the user replies to one of your messages, that reply is routed to your session; plain messages go to the session that is waiting.",
  '- If the user turned replies off (/replies off), the input tools (get_messages / wait_for_reply / ask_question / wait_for_answer) return a clear error instead of messages until /replies on.',
  '- Tool results are JSON text.',
  '- Before anything works, the owner must have written to the bot once on each channel (Telegram: /start; Matrix: accept the bot\'s invite and say hi).',
].join('\n');
