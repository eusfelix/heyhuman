/**
 * Adaptorul „Matrix" cu aceeași formă ca wrapper-ul Telegram (sendMessage /
 * sendPhoto / sendDocument / getMe), plus sendQuestion pentru ask_question:
 * Matrix nu are butoane inline în toți clienții, deci întrebarea e un mesaj cu
 * opțiuni numerotate (1️⃣ 2️⃣ …) pe care botul pune reacții gata de apăsat; userul
 * răspunde apăsând o reacție, dând reply (număr sau text liber) sau — dacă e o
 * singură întrebare activă în cameră — scriind doar numărul.
 */

import { fetchRemoteFile, sniffMime } from './media.js';

/** 1️⃣ … 8️⃣ (cu selectorul de variație, cum le trimit clienții). */
export const KEYCAPS = ['1', '2', '3', '4', '5', '6', '7', '8'].map((d) => `${d}\uFE0F\u20E3`);

/** Reacție (orice formă cu/fără U+FE0F) → index de opțiune, sau null. */
export function optionIndexFromReaction(key) {
  const k = String(key ?? '').replace(/\uFE0F/g, '');
  const m = /^([1-8])\u20E3$/.exec(k);
  return m ? Number(m[1]) - 1 : null;
}

/** Text de la user → index de opțiune (număr „2", „2.", „#2" sau textul opțiunii), sau null. */
export function optionIndexFromText(text, options) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const num = /^#?\s*([1-8])[.)]?$/.exec(s.replace(/\uFE0F|\u20E3/g, ''));
  if (num) {
    const i = Number(num[1]) - 1;
    return i < options.length ? i : null;
  }
  const lower = s.toLowerCase();
  const i = options.findIndex((o) => o.trim().toLowerCase() === lower);
  return i >= 0 ? i : null;
}

/**
 * @param {object} client — createMatrixClient()
 * @param {{ t: (lang: string, key: string, params?: object) => string, allowPrivateUrls?: boolean, logger?: object }} deps
 */
export function createMatrixSender(client, { t, allowPrivateUrls = false, logger = console } = {}) {
  async function loadFile(input, fallbackName, fallbackMime) {
    if (typeof input === 'string') {
      const f = await fetchRemoteFile(input, { allowPrivate: allowPrivateUrls });
      return { bytes: f.bytes, mimeType: f.mimeType ?? sniffMime(f.bytes) ?? fallbackMime, fileName: f.fileName || fallbackName };
    }
    const bytes = Buffer.from(input.base64, 'base64');
    return { bytes, mimeType: sniffMime(bytes) ?? input.mimeType ?? fallbackMime, fileName: input.fileName || fallbackName };
  }

  return {
    channel: 'matrix',

    async sendMessage({ chatId, text, parseMode, replyToMessageId }) {
      const id = await client.sendText(chatId, text, { parseMode, replyTo: replyToMessageId ?? null });
      return { message_id: id };
    },

    async sendPhoto({ chatId, photo, caption, parseMode }) {
      const f = await loadFile(photo, 'photo.jpg', 'image/jpeg');
      const isImage = (f.mimeType ?? '').startsWith('image/');
      const id = await client.sendFile(chatId, { ...f, caption, parseMode, image: isImage });
      return { message_id: id };
    },

    async sendDocument({ chatId, document, caption, parseMode }) {
      const f = await loadFile(document, 'file', 'application/octet-stream');
      const id = await client.sendFile(chatId, { ...f, caption, parseMode, image: false });
      return { message_id: id };
    },

    /** Textul întrebării cu opțiuni numerotate + indiciul de răspuns. */
    renderQuestion({ question, options, lang = 'en' }) {
      if (!options || options.length === 0) return question;
      const list = options.map((o, i) => `${KEYCAPS[i]} ${o}`).join('\n');
      return `${question}\n\n${list}\n\n${t(lang, 'mx_question_footer')}`;
    },

    /** Trimite întrebarea și pune reacțiile-opțiune (în fundal). `text` = deja randat. */
    async sendQuestion({ chatId, text, options }) {
      const id = await client.sendText(chatId, text);
      if (options && options.length > 0) {
        (async () => {
          for (let i = 0; i < Math.min(options.length, KEYCAPS.length); i += 1) {
            try { await client.react(chatId, id, KEYCAPS[i]); } catch (err) { logger.warn?.(`Matrix: reacția ${i + 1} a eșuat: ${err.message}`); return; }
          }
        })();
      }
      return { message_id: id };
    },

    /** Marchează întrebarea răspunsă (editare). Best-effort. */
    async markAnswered({ chatId, messageId, text, line }) {
      try { await client.edit(chatId, messageId, `${text}\n\n✅ ${line}`); } catch { /* mesaj vechi */ }
    },

    async getMe() {
      const p = await client.profile();
      return { id: client.userId, username: client.userId, first_name: p.displayname ?? 'HeyHuman' };
    },
  };
}

