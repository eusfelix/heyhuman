/**
 * Instanța botului Telegram (grammY).
 * createBot înregistrează middleware-ul de stocare efemeră a mesajelor primite
 * (DOAR în memoria procesului, max 10 minute — nimic în DB/loguri, doar în
 * chat-urile care au cel puțin un agent activ; inclusiv rezolvarea răspunsurilor
 * text la întrebările active ask_question) și toate handlerele (/start,
 * /language, /agent, /agents, /keys, /replies, /help + butoanele de meniu și ale întrebărilor),
 * fiecare învelit în guard din lib/safe.js (erorile devin mesaje prietenoase + log).
 */

import { Bot } from 'grammy';
import { t } from '../i18n/index.js';
import { guard } from '../lib/safe.js';
import { ingestMessage } from '../services/ingest.js';
import { register as registerStart } from './handlers/start.js';
import { register as registerLanguage } from './handlers/language.js';
import { register as registerAgent } from './handlers/agent.js';
import { register as registerAgents } from './handlers/agents.js';
import { register as registerKeys } from './handlers/keys.js';
import { register as registerReplies } from './handlers/replies.js';
import { register as registerHelp } from './handlers/help.js';
import { register as registerMenu } from './handlers/menu.js';
import {
  register as registerQuestion,
  markQuestionAnswered,
} from './handlers/question.js';

/** Tipul de conținut al mesajului (text|photo|document|other). */
function contentTypeOf(msg) {
  if (msg.text) return 'text';
  if (msg.photo) return 'photo';
  if (msg.document) return 'document';
  return 'other';
}

/**
 * Păstrează mesajul primit DOAR în memoria efemeră a procesului (stocarea
 * `createMessageStore`, max 10 minute), dacă chatul are cel puțin un agent
 * activ. Comenzile botului și mesajele trimise de boturi sunt ignorate.
 * Dacă mesajul este un reply la un mesaj trimis de un agent, îl etichetăm cu
 * agentul/sesiunea căreia îi este adresat (rutare pe reply, tot în memorie).
 * Dacă reply-ul vizează o întrebare activă (`ask_question`), îl livrăm și
 * ca răspuns liber la întrebare (question-store, tot în memorie).
 * Nu se scrie nimic în MySQL, pe disc sau în loguri; `raw` nu se păstrează.
 *
 * @param {object} [questions] — createQuestionStore() (opțional; fără el nu se
 *   rezolvă răspunsuri text la întrebări)
 * @returns {Promise<boolean>} true dacă mesajul a fost reținut în memorie
 */
export async function storeIncomingMessage(ctx, { db, messages, routes, questions }) {
  const msg = ctx.msg;
  if (!msg || !ctx.chat || !messages) return false;

  const text = msg.text ?? msg.caption ?? null;
  if (typeof text === 'string' && text.trimStart().startsWith('/')) return false;
  if (ctx.from?.is_bot) return false;

  const { stored, answered } = await ingestMessage(
    {
      chatId: ctx.chat.id,
      fromUserId: ctx.from?.id ?? null,
      text,
      contentType: contentTypeOf(msg),
      replyToMessageId: msg.reply_to_message?.message_id ?? null,
    },
    { db, messages, routes, questions }
  );

  // Reply liber la o întrebare activă: marcăm mesajul-întrebare ca răspuns
  // (best-effort; conținutul userului nu se redă).
  if (answered) {
    const user = ctx.from ? await db?.findUserByTelegramId?.(ctx.from.id) : null;
    const lang = user?.language ?? 'en';
    await markQuestionAnswered(ctx, answered, t(lang, 'question_answered_text'));
  }
  return stored;
}

/**
 * Creează botul și înregistrează middleware + handlere.
 * @param {string} token token-ul botului de la @BotFather
 * @param {{ db: object, config: object, logger: object, messages: object, routes?: object, questions?: object }} deps dependențe injectabile
 * @returns {Bot} instanță grammY (ne-pornită; pornirea se face în index.js)
 */
export function createBot(token, deps) {
  const { db, logger, messages, routes, questions } = deps;
  const bot = new Bot(token);

  // Middleware: reține best-effort fiecare mesaj primit în memoria efemeră,
  // înainte de handlere. Pe eroare doar un warn — niciodată să nu blocăm
  // procesarea update-ului.
  bot.use(guard(async (ctx, next) => {
    try {
      await storeIncomingMessage(ctx, { db, messages, routes, questions });
    } catch (err) {
      logger?.warn('Stocare mesaj eșuată:', err?.message ?? err);
    }
    await next();
  }, logger));

  registerStart(bot, deps);
  registerLanguage(bot, deps);
  registerAgent(bot, deps);
  registerAgents(bot, deps);
  registerKeys(bot, deps);
  registerReplies(bot, deps);
  registerHelp(bot, deps);
  registerMenu(bot, deps);
  registerQuestion(bot, deps);

  return bot;
}
