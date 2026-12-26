/**
 * Ingestia mesajelor primite de la useri, independentă de canal (Telegram sau
 * Matrix): decide dacă mesajul se reține în memoria efemeră (doar în chaturile
 * cu cel puțin un agent activ), îl etichetează cu agentul/sesiunea căreia îi e
 * adresat (reply) și rezolvă răspunsul liber la o întrebare activă.
 *
 * Nimic nu se scrie în MySQL, pe disc sau în loguri.
 */

import { recordRelayed } from './relay-counter.js';

/** Câți agenți activi (cu /replies pornit) are chatul/camera. */
async function agentCountFor(db, chatId) {
  if (typeof db.countEnabledAgentsInChat === 'function') {
    return Number(await db.countEnabledAgentsInChat(chatId)) || 0;
  }
  if (typeof db.countAgentsInChat === 'function') {
    return Number(await db.countAgentsInChat(chatId)) || 0;
  }
  return (await db.hasAgentInChat(chatId)) ? 1 : 0;
}

/**
 * @param {{ chatId: number|string, fromUserId: number|string|null, text: string|null,
 *   contentType: string, replyToMessageId?: number|string|null }} msg
 * @param {{ db: object, messages: object, routes?: object, questions?: object }} deps
 * @returns {Promise<{ stored: boolean, answered: object|null }>} `answered` = întrebarea
 *   rezolvată de acest mesaj (snapshot), ca apelantul să o marcheze pe canalul lui.
 */
export async function ingestMessage(msg, { db, messages, routes, questions }) {
  const none = { stored: false, answered: null };
  if (!messages) return none;
  const { chatId, fromUserId = null, text = null, contentType, replyToMessageId = null } = msg;

  const agentCount = await agentCountFor(db, chatId);
  if (agentCount <= 0) return none;

  const target =
    replyToMessageId !== null && typeof routes?.resolve === 'function'
      ? routes.resolve({ chatId, messageId: replyToMessageId })
      : null;

  const stored = messages.add({
    chatId,
    fromUserId,
    text,
    contentType,
    replyToMessageId,
    targetAgentId: target?.agentId ?? null,
    targetSessionId: target?.sessionId ?? null,
    // Mesajele fără reply se livrează prin wait_for_reply atât timp cât chatul
    // are un singur agent activ; cu mai mulți agenți, e nevoie de reply.
    allowUntargeted: agentCount <= 1,
  });
  if (stored === null) return none;

  // Contor agregat „întors": doar numărul pe oră, nimic despre conținut/user/chat.
  await recordRelayed(db, 'in');

  let answered = null;
  if (replyToMessageId !== null && typeof questions?.resolveByReply === 'function') {
    const res = questions.resolveByReply({
      chatId,
      replyToMessageId,
      answer: { type: 'text', text, contentType, fromUserId, messageId: stored.id },
    });
    if (res.ok) answered = res.entry;
  }
  return { stored: true, answered };
}
