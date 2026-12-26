/**
 * Tool MCP `get_messages` — citește mesajele recente primite în chat-ul ownerului,
 * cu paginare prin `before_id`.
 *
 * Mesajele NU sunt persistate: stau doar în memoria procesului (max 10 minute).
 */

import { z } from 'zod';
import {
  jsonResult,
  errorResult,
  pickTargets,
  channelOfChat,
  CHANNEL_NAMES,
  CHANNEL_PARAM_DESCRIPTION,
  cursorKey,
  REPLIES_DISABLED_ERROR,
} from './shared.js';

export function registerGetMessages(server, { telegram, messages, state, hub }) {
  server.registerTool(
    'get_messages',
    {
      title: 'Read recent messages from the user',
      description:
        'Read the recent messages the user sent to this bot (Telegram and/or Matrix), newest first, without blocking. Each message says which `channel` it came from; by default only the default channel is read, pass channel "any" to read all active channels. ' +
        'Use it to catch up on history or to check what arrived after a wait_for_reply timeout; ' +
        'use wait_for_reply when you want to block until the user writes. ' +
        'Messages are ephemeral: kept in server memory for at most 10 minutes and never persisted. ' +
        'Paginate with before_id (an id from a previous result) to go further back. ' +
        'If the user disabled Telegram → agent messages (/replies off), calls return a clear error until /replies on. ' +
        'Returns a JSON array of { id, channel, chat_id, from_user_id, text, content_type, received_at }.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        channel: z
          .enum([...CHANNEL_NAMES, 'any'])
          .optional()
          .describe(CHANNEL_PARAM_DESCRIPTION + ' For reading you can also pass "any" to read all active channels at once.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe('Maximum number of messages to return (default 50, max 200).'),
        before_id: z
          .union([z.number(), z.string()])
          .optional()
          .describe('Return only messages with id older than this (for pagination).'),
      },
    },
    async ({ limit, before_id, channel }, extra) => {
      try {
        const targets = pickTargets({ state, hub, telegram }, channel, { any: true, read: true });
        if (!state.repliesEnabled) return errorResult(REPLIES_DISABLED_ERROR);
        const rows = targets
          .flatMap((tg) => messages.list({ chatId: tg.chatId, limit: limit ?? 50, beforeId: before_id }))
          .sort((a, b) => Number(b.id) - Number(a.id))
          .slice(0, limit ?? 50);
        // Citirea mesajelor recente (fără paginare în urmă) marchează mesajele
        // ca văzute pentru SESIUNEA curentă, ca un wait_for_reply ulterior să nu
        // le mai livreze încă o dată.
        if ((before_id === undefined || before_id === null) && rows.length > 0) {
          const key = cursorKey(extra?.sessionId ?? null);
          const newest = rows.reduce((max, m) => Math.max(max, Number(m.id) || 0), 0);
          messages.markCursor?.(key, newest);
        }
        const messagesOut = (rows ?? []).map((m) => ({
          id: m.id,
          channel: channelOfChat(m.chat_id),
          chat_id: m.chat_id,
          from_user_id: m.from_user_id,
          text: m.text ?? null,
          content_type: m.content_type ?? null,
          received_at: m.received_at ?? null,
        }));
        return jsonResult(messagesOut);
      } catch (err) {
        return errorResult(err?.message ?? String(err));
      }
    }
  );
}