/**
 * Răspunsuri la întrebările ask_question pe Matrix (fără butoane inline):
 * reacție cu cifra opțiunii, reply (număr sau text liber) pe mesajul-întrebare,
 * sau — dacă în cameră e o singură întrebare activă — doar numărul.
 * Comun pentru botul găzduit și pentru heyhuman-local.
 */

import { optionIndexFromReaction, optionIndexFromText } from './sender.js';

/**
 * @returns {Promise<boolean>} true dacă reacția a rezolvat o întrebare
 */
export async function answerByReaction({ reaction, questions, sender, lineFor, isAllowed = () => true }) {
  if (!questions || !isAllowed(reaction.sender)) return false;
  const index = optionIndexFromReaction(reaction.key);
  if (index === null) return false;
  const entry = questions.findPendingByMessage({ chatId: reaction.roomId, messageId: reaction.targetEventId });
  if (!entry) return false;
  const option = entry.options[index];
  if (option === undefined) return false;
  const res = questions.resolve({
    qid: entry.qid,
    answer: { type: 'option', index, option, fromUserId: reaction.sender },
  });
  if (!res.ok) return false;
  await sender.markAnswered({ chatId: entry.chatId, messageId: entry.messageId, text: entry.text, line: lineFor(option) });
  return true;
}

/**
 * Mesaj normal care răspunde la o întrebare cu o OPȚIUNE (număr / text exact al
 * opțiunii), fie ca reply la întrebare, fie ca număr simplu când e o singură
 * întrebare activă. Răspunsurile text libere NU se rezolvă aici: trec prin
 * ingestMessage (reply → resolveByReply), ca pe Telegram.
 * @returns {Promise<boolean>} true dacă mesajul a fost consumat ca răspuns
 */
export async function answerByMessage({ message, questions, sender, lineFor, isAllowed = () => true }) {
  if (!questions || !isAllowed(message.sender)) return false;
  let entry = null;
  if (message.replyToEventId) {
    entry = questions.findPendingByMessage({ chatId: message.roomId, messageId: message.replyToEventId });
  } else {
    const pending = questions.listPending(message.roomId);
    if (pending.length === 1 && /^#?\s*[1-8][.)]?$/.test((message.text ?? '').replace(/\uFE0F|\u20E3/g, '').trim())) {
      [entry] = pending;
    }
  }
  if (!entry || entry.options.length === 0) return false;
  const index = optionIndexFromText(message.text, entry.options);
  if (index === null) return false;
  const option = entry.options[index];
  const res = questions.resolve({
    qid: entry.qid,
    answer: { type: 'option', index, option, fromUserId: message.sender },
  });
  if (!res.ok) return false;
  await sender.markAnswered({ chatId: entry.chatId, messageId: entry.messageId, text: entry.text, line: lineFor(option) });
  return true;
}
