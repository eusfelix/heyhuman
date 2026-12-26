/**
 * Tool MCP `add_channel` — adaugă un al doilea canal (Telegram sau Matrix) la
 * agentul curent, cu aceeași cheie și același URL.
 *
 * Flux: userul scrie botului pe canalul nou („agent connect"), primește un cod
 * de unică folosință și un text gata de lipit în agent; agentul apelează acest
 * tool cu codul. Serverul întreabă APOI userul, pe canalul pe care agentul îl
 * folosește deja, „Adaugi ...?" cu butoane Da/Nu — confirmarea de acolo e
 * obligatorie (un prompt injection nu poate lega contul unui atacator), iar
 * doar proprietarul agentului poate răspunde.
 */

import { z } from 'zod';
import { t, th } from '../../i18n/index.js';
import {
  jsonResult,
  errorResult,
  pickTargets,
  connectedDestinations,
  sleep,
  REPLIES_DISABLED_ERROR,
} from './shared.js';
import { questionKeyboard } from './ask-question.js';
import { normalizeCode } from '../../services/link-store.js';

const DEFAULT_TIMEOUT_SECONDS = 90;
const MAX_TIMEOUT_SECONDS = 120;
const DEFAULT_POLL_MS = 250;

const channelLabel = (lang, c) => t(lang, `channel_name_${c}`);

/** Descrierea locului nou, pentru întrebarea de confirmare (fără ID-uri tehnice). */
function whereLabel(link, lang) {
  const place = link.chatType === 'private' ? t(lang, 'destination_private') : link.chatTitle || t(lang, 'destination_private');
  return `${link.externalId} · ${place}`;
}

export function registerAddChannel(
  server,
  { telegram, channels, agent, questions, links, routes, db, pollMs = DEFAULT_POLL_MS }
) {
  return server.registerTool(
    'add_channel',
    {
      title: 'Add a second channel (Telegram or Matrix)',
      description:
        'Connect another channel (Telegram or Matrix) to THIS agent, using the same key and URL. ' +
        'The user first writes the HeyHuman bot on the new channel ("agent connect") and gets a short one-time code to give you; ' +
        'call this tool with that code. The user then confirms with a Yes/No question on the channel you already use — ' +
        'never skip or fake this step; if they answer No, do not retry. ' +
        'Returns JSON { status: "added" | "declined" | "timed_out", channel }. On "timed_out" the code stays valid for a few minutes: call again with the same code. ' +
        'After "added", use the `channel` parameter of the other tools to pick where to reach the user.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        code: z.string().min(4).max(32).describe('The one-time code the user gives you (like ABCD-2345).'),
        timeout_seconds: z
          .number().int().min(1).max(MAX_TIMEOUT_SECONDS).optional()
          .describe(`How long to wait for the user's confirmation (default ${DEFAULT_TIMEOUT_SECONDS}s, max ${MAX_TIMEOUT_SECONDS}s).`),
      },
    },
    async ({ code, timeout_seconds }, extra) => {
      try {
        const lang = agent?.language ?? 'en';
        if (typeof db?.isRepliesEnabled === 'function' && agent?.user_id != null && (await db.isRepliesEnabled(agent.user_id)) === false) {
          return errorResult(REPLIES_DISABLED_ERROR);
        }
        if (links.isLocked(agent.agent_id)) {
          return errorResult('Too many wrong codes. Wait a few minutes, then ask the user for a new code.');
        }
        const norm = normalizeCode(code);
        const link = links.peek(norm);
        if (!link) {
          links.noteFailure(agent.agent_id);
          return errorResult('Invalid or expired code. Ask the user to send "agent connect" to the bot again and give you the new code.');
        }
        if (connectedDestinations(agent)[link.channel]) {
          links.consume(norm);
          return errorResult(`This agent already has a ${link.channel} channel. The user can remove it first with "agent disconnect".`);
        }
        const newSender = channels?.[link.channel] ?? (link.channel === 'telegram' ? telegram : null);
        if (!newSender) return errorResult(`The ${link.channel} channel is not available on this server.`);

        // Confirmarea se cere pe canalul pe care agentul e deja conectat.
        const [existing] = pickTargets({ agent, telegram, channels }, undefined);
        const ownerId = existing.channel === 'matrix' ? agent.owner_matrix_id : agent.owner_telegram_id;
        const options = [t(lang, 'link_yes'), t(lang, 'link_no')];
        const text = t(lang, 'link_confirm', {
          agent: agent.agent_name,
          channel: channelLabel(lang, link.channel),
          where: whereLabel(link, lang),
        });
        const plain = text.replace(/<[^>]+>/g, '');
        const qid = questions.create({
          chatId: existing.chatId,
          agentId: agent.agent_id,
          sessionId: extra?.sessionId ?? null,
          agentName: agent.agent_name,
          options,
          text: plain,
          allowedFrom: ownerId != null ? [ownerId] : null,
        });
        if (!qid) return errorResult('Could not ask the user for confirmation.');

        let sent;
        try {
          const body = typeof existing.sender.renderQuestion === 'function'
            ? existing.sender.renderQuestion({ question: plain, options, lang })
            : plain;
          sent = typeof existing.sender.sendQuestion === 'function'
            ? await existing.sender.sendQuestion({ chatId: existing.chatId, text: body, options })
            : await existing.sender.sendMessage({ chatId: existing.chatId, text: plain, replyMarkup: questionKeyboard(qid, options) });
        } catch (err) {
          questions.remove(qid);
          throw err;
        }
        questions.attachMessage(qid, sent?.message_id ?? null);
        routes?.register?.({ chatId: existing.chatId, messageId: sent?.message_id, agentId: agent.agent_id, sessionId: extra?.sessionId ?? null, agentName: agent.agent_name });

        const deadline = Date.now() + (timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000;
        for (;;) {
          if (extra?.signal?.aborted) return errorResult('Aborted while waiting for the confirmation.');
          const entry = questions.get(qid);
          if (!entry) return jsonResult({ status: 'timed_out', channel: link.channel, hint: 'The question expired. Call add_channel again with the same code.' });
          if (entry.status === 'answered') {
            questions.remove(qid);
            if (entry.answer?.index !== 0) {
              links.consume(norm);
              return jsonResult({ status: 'declined', channel: link.channel });
            }
            // Da: legăm identitatea și destinația.
            if (!links.consume(norm)) return errorResult('The code was already used.');
            const linked = await db.linkIdentity({ userId: agent.user_id, channel: link.channel, externalId: link.externalId });
            if (linked !== 'ok') {
              return errorResult('That account already belongs to another HeyHuman user with its own agents, so it cannot be added here.');
            }
            await db.setAgentDestination({
              userId: agent.user_id, agentId: agent.agent_id, channel: link.channel,
              chatId: link.chatId, chatType: link.chatType, chatTitle: link.chatTitle ?? null,
            });
            if (agent.destinations) {
              agent.destinations[link.channel] = { chatId: link.chatId, chatType: link.chatType, chatTitle: link.chatTitle ?? null };
            }
            // Mesaje de confirmare (best-effort).
            newSender.sendMessage({ chatId: link.chatId, text: th(link.lang ?? lang, 'link_added_new', { agent: agent.agent_name }), parseMode: 'HTML' }).catch(() => {});
            existing.sender.sendMessage({
              chatId: existing.chatId,
              text: th(lang, 'link_added_old', { agent: agent.agent_name, channel: channelLabel(lang, link.channel) }),
              parseMode: 'HTML',
            }).catch(() => {});
            return jsonResult({ status: 'added', channel: link.channel, channels: Object.keys(connectedDestinations(agent)) });
          }
          if (deadline - Date.now() <= 0) {
            return jsonResult({ status: 'timed_out', channel: link.channel, hint: 'Waiting for the user to confirm. Call add_channel again with the same code to keep waiting.' });
          }
          await sleep(Math.min(pollMs, deadline - Date.now()), extra?.signal);
        }
      } catch (err) {
        return errorResult(err?.message ?? String(err));
      }
    }
  );
}
