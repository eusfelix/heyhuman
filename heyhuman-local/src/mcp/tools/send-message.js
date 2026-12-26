/**
 * Tool MCP `send_message` — trimite text către chat-ul ownerului.
 */

import { z } from 'zod';
import {
  jsonResult,
  errorResult,
  pickTargets,
  CHANNEL_NAMES,
  CHANNEL_PARAM_DESCRIPTION,
  registerSentMessage,
} from './shared.js';

export function registerSendMessage(server, { telegram, state, hub, routes }) {
  server.registerTool(
    'send_message',
    {
      title: 'Send message to the user (Telegram or Matrix)',
      description:
        'Send a text message to the user (the bot owner) on Telegram or Matrix. ' +
        'Use it for progress updates, results, questions or anything the user should see; no chat id is needed — it always goes to the owner\'s chat. ' +
        'Pass `channel` when the user told you where to reach them; otherwise it goes to the default channel (never to both). Returns JSON { channel, chat_id, message_id }. ' +
        'The user can reply to this message and the answer comes back through wait_for_reply.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        text: z.string().min(1).describe('The message text to send.'),
        channel: z.enum([...CHANNEL_NAMES]).optional().describe(CHANNEL_PARAM_DESCRIPTION),
        parse_mode: z
          .enum(['Markdown', 'MarkdownV2', 'HTML'])
          .optional()
          .describe('Text formatting mode.'),
      },
    },
    async ({ text, parse_mode, channel }, extra) => {
      try {
        const [target] = pickTargets({ state, hub, telegram }, channel);
        const { chatId } = target;
        const message = await target.sender.sendMessage({ chatId, text, parseMode: parse_mode });
        registerSentMessage(routes, {
          chatId,
          messageId: message?.message_id,
          sessionId: extra?.sessionId ?? null,
        });
        return jsonResult({
          channel: target.channel,
          chat_id: chatId,
          message_id: message?.message_id ?? null,
        });
      } catch (err) {
        return errorResult(err?.message ?? String(err));
      }
    }
  );
}