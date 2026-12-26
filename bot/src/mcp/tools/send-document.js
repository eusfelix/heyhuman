/**
 * Tool MCP `send_document` — trimite un fișier (URL https sau base64) către
 * chatul în care a fost creat agentul.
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

/**
 * Converteste argumentele la formatul wrapper-ului telegram.js:
 * URL https → string; altfel → obiect base64 cu nume/tip implicite.
 */
function toDocumentInput(document, fileName, mimeType) {
  if (document.startsWith('https://')) return document;
  return {
    base64: document,
    mimeType: mimeType ?? 'application/octet-stream',
    fileName: fileName ?? 'file',
  };
}

export function registerSendDocument(server, { telegram, channels, agent, routes, db }) {
  server.registerTool(
    'send_document',
    {
      title: 'Send file to Telegram',
      description:
        'Send a document/file (PDF, archive, log, CSV, ...) to the user on Telegram (or Matrix), in the chat where this agent was created. ' +
        '`document` is an HTTPS URL or base64-encoded file data; for base64 also pass `file_name` and optionally `mime_type`. ' +
        'Use send_photo for images. ' +
        'Returns JSON { agent, chat_id, message_id }; the user can reply to this message and the answer comes back through wait_for_reply.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        document: z
          .string()
          .describe('HTTPS URL of the file, or base64-encoded file data.'),
        file_name: z
          .string()
          .optional()
          .describe('File name used when `document` is base64 (default "file").'),
        mime_type: z
          .string()
          .optional()
          .describe('MIME type used when `document` is base64 (default application/octet-stream).'),
        caption: z.string().optional().describe('Document caption.'),
        channel: z
          .enum([...CHANNEL_NAMES])
          .optional()
          .describe(CHANNEL_PARAM_DESCRIPTION),
      },
    },
    async ({ document, file_name, mime_type, caption, channel }, extra) => {
      try {
        const [target] = pickTargets({ agent, telegram, channels }, channel);
        const { chatId } = target;
        const file = toDocumentInput(document, file_name, mime_type);
        const message = await target.sender.sendDocument({
          chatId,
          document: file,
          caption,
        });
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
