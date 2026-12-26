/**
 * Tool MCP `send_message` — trimite text către chatul în care a fost creat agentul.
 */

import { z } from 'zod';
import {
  jsonResult,
  pickTargets,
  CHANNEL_NAMES,
  CHANNEL_PARAM_DESCRIPTION,

  errorResult,
  getAgentChatId,
  registerSentMessage,
  NO_DESTINATION_ERROR,
} from './shared.js';
import { recordRelayed } from '../../services/relay-counter.js';

export function registerSendMessage(server, { telegram, channels, agent, routes, db }) {
  server.registerTool(
    'send_message',
    {
      title: 'Send Telegram message',
      description:
        'Send a text message to the user on Telegram (or Matrix, if this agent was registered in a Matrix room), in the chat where this agent was created. ' +
        'Use it for progress updates, results, questions or anything the user should see on their phone; no chat id is needed. ' +
        'Returns JSON { agent, chat_id, message_id }. ' +
        'The user can reply to this message on Telegram and the answer comes back through wait_for_reply.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        text: z.string().min(1).describe('The message text to send.'),
        channel: z
          .enum([...CHANNEL_NAMES])
          .optional()
          .describe(CHANNEL_PARAM_DESCRIPTION),
        parse_mode: z
          .enum(['Markdown', 'MarkdownV2', 'HTML'])
          .optional()
          .describe('Text formatting mode.'),
      },
    },
    async ({ text, parse_mode, channel }, extra) => {
      try {
        const [target] = pickTargets({ agent, telegram, channels }, channel);
        const { chatId } = target;
        const message = await target.sender.sendMessage({ chatId, text, parseMode: parse_mode });
        await recordRelayed(db, 'out');
        registerSentMessage(routes, {
          chatId,
          messageId: message?.message_id,
          agent,
          extra,
        });
        return jsonResult({
          agent: agent.agent_name,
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
