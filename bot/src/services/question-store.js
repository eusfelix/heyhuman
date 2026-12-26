/**
 * Registry-ul de întrebări active (ask_question) — DOAR ÎN MEMORIA PROCESULUI.
 *
 * Când un agent întreabă ceva pe Telegram (tool-ul MCP `ask_question`),
 * întrebarea rămâne „pending" aici până când userul răspunde prin butoane
 * (callback) sau dă reply cu text. Răspunsul e reținut până când tool-ul
 * `wait_for_answer` / `ask_question` îl consume (o livrare, apoi dispare).
 *
 * Aceeași filozofie de privacy ca message-store/reply-router: nimic nu ajunge
 * în MySQL, pe disc sau în loguri; totul expiră după TTL (implicit 30 minute,
 * ca user-ul să poată răspunde de pe telefon chiar dacă a plecat de la
 * calculator) și dispare la restartul worker-ului.
 */

import { randomBytes } from 'node:crypto';

export const DEFAULT_QUESTION_TTL_MS = 30 * 60 * 1000;
export const DEFAULT_MAX_QUESTIONS = 1_000;

/**
 * @param {{ ttlMs?: number, maxEntries?: number, now?: () => number, randomId?: () => string }} [options]
 */
export function createQuestionStore({
  ttlMs = DEFAULT_QUESTION_TTL_MS,
  maxEntries = DEFAULT_MAX_QUESTIONS,
  now = () => Date.now(),
  randomId = () => randomBytes(4).toString('hex'),
} = {}) {
  /** @type {Map<string, object>} */
  const questions = new Map();

  function prune(t) {
    for (const [qid, entry] of questions) {
      if (entry.expiresAt <= t) questions.delete(qid);
    }
  }

  /** Întrebările cu `allowedFrom` acceptă răspuns doar de la acei useri. */
  function allowed(entry, answer) {
    if (!entry.allowedFrom) return true;
    return entry.allowedFrom.includes(String(answer?.fromUserId ?? ''));
  }

  function sameId(a, b) {
    return String(a) === String(b);
  }

  /** Copie externă a intrării (modificările de afară nu ating stocul). */
  function snapshot(entry) {
    return {
      qid: entry.qid,
      chatId: entry.chatId,
      agentId: entry.agentId,
      sessionId: entry.sessionId,
      agentName: entry.agentName,
      options: [...entry.options],
      text: entry.text,
      allowedFrom: entry.allowedFrom ? [...entry.allowedFrom] : null,
      messageId: entry.messageId,
      status: entry.status,
      answer: entry.answer ? { ...entry.answer } : null,
      createdAt: new Date(entry.createdAt).toISOString(),
      expiresAt: new Date(entry.expiresAt).toISOString(),
    };
  }

  return {
    /**
     * Înregistrează o întrebare trimisă (sau în curs de trimitere) de un agent.
     * `messageId` se atașează după ce Telegram confirmă trimiterea
     * (`attachMessage`), ca reply-urile la mesaj să poată fi recunoscute.
     * @returns {string | null} qid-ul întrebării (null dacă input-ul e invalid)
     */
    create({ chatId, agentId, sessionId = null, agentName = null, options = [], text = '', allowedFrom = null }) {
      if (chatId === undefined || chatId === null || agentId === undefined || agentId === null) {
        return null;
      }
      const t = now();
      prune(t);
      const qid = randomId();
      questions.set(qid, {
        qid,
        chatId,
        agentId,
        sessionId: sessionId ?? null,
        agentName: agentName ?? null,
        options: Array.isArray(options) ? [...options] : [],
        text: text ?? '',
        // Dacă e setat, doar acești useri (ID-uri de canal) pot răspunde (ex. confirmarea add_channel).
        allowedFrom: Array.isArray(allowedFrom) ? allowedFrom.map(String) : null,
        messageId: null,
        status: 'pending',
        answer: null,
        createdAt: t,
        expiresAt: t + ttlMs,
      });
      while (questions.size > maxEntries) {
        const oldest = questions.keys().next().value;
        questions.delete(oldest);
      }
      return qid;
    },

    /** Leagă întrebarea de message_id-ul ei pe Telegram (după trimitere). */
    attachMessage(qid, messageId) {
      const entry = questions.get(qid);
      if (!entry || messageId === undefined || messageId === null) return false;
      entry.messageId = messageId;
      return true;
    },

    /**
     * Snapshot-ul întrebării (copie; modificările de afară nu ating stocul).
     * @returns {object | null} null dacă nu există sau a expirat
     */
    get(qid) {
      if (!qid) return null;
      prune(now());
      const entry = questions.get(qid);
      if (!entry) return null;
      return snapshot(entry);
    },

    /**
     * Rezolvă întrebarea cu răspunsul primut (buton sau text). Primul răspuns
     * câștigă; tentativele ulterioare se pot detecta via `reason`.
     * @returns {{ ok: true, entry: object } | { ok: false, reason: 'not_found' | 'already_answered' }}
     */
    resolve({ qid, answer }) {
      if (!qid) return { ok: false, reason: 'not_found' };
      const t = now();
      prune(t);
      const entry = questions.get(qid);
      if (!entry) return { ok: false, reason: 'not_found' };
      if (entry.status !== 'pending') return { ok: false, reason: 'already_answered' };
      if (!allowed(entry, answer)) return { ok: false, reason: 'not_allowed' };
      entry.status = 'answered';
      entry.answer = { ...(answer ?? {}), resolvedAt: t };
      return { ok: true, entry: snapshot(entry) };
    },

    /**
     * Găsește o întrebare pending după reply-ul la mesajul ei pe Telegram și
     * o rezolvă cu textul primit. Folosit de middleware-ul de mesaje intrate.
     * @returns {{ ok: true, entry: object } | { ok: false, reason: string }}
     */
    resolveByReply({ chatId, replyToMessageId, answer }) {
      if (replyToMessageId === undefined || replyToMessageId === null) {
        return { ok: false, reason: 'not_found' };
      }
      prune(now());
      for (const entry of questions.values()) {
        if (entry.status !== 'pending') continue;
        if (!sameId(entry.chatId, chatId)) continue;
        if (entry.messageId === null || !sameId(entry.messageId, replyToMessageId)) continue;
        if (!allowed(entry, answer)) return { ok: false, reason: 'not_allowed' };
        entry.status = 'answered';
        entry.answer = { ...(answer ?? {}), resolvedAt: now() };
        return { ok: true, entry: snapshot(entry) };
      }
      return { ok: false, reason: 'not_found' };
    },

    /**
     * Întrebarea pending a cărei mesaj (în `chatId`) are id-ul dat — folosit de
     * canalele fără butoane (Matrix: reacții / reply pe mesajul-întrebare).
     */
    findPendingByMessage({ chatId, messageId }) {
      if (messageId === undefined || messageId === null) return null;
      prune(now());
      for (const entry of questions.values()) {
        if (entry.status !== 'pending') continue;
        if (!sameId(entry.chatId, chatId)) continue;
        if (entry.messageId !== null && sameId(entry.messageId, messageId)) return snapshot(entry);
      }
      return null;
    },

    /** Întrebările pending din chat (cele mai vechi primele). */
    listPending(chatId) {
      prune(now());
      const out = [];
      for (const entry of questions.values()) {
        if (entry.status === 'pending' && sameId(entry.chatId, chatId)) out.push(snapshot(entry));
      }
      return out;
    },

    /** Șterge întrebarea (după livrarea răspunsului sau la eșec de trimitere). */
    remove(qid) {
      return questions.delete(qid);
    },

    /** Numărul de întrebări încă valide (pentru teste/monitorizare). */
    size() {
      prune(now());
      return questions.size;
    },
  };
}