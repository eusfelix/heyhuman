import fs from 'node:fs';
import path from 'node:path';

/**
 * Starea unicului owner (utilizator): ownership-ul, limba, chat-ul destinație și starea /replies.
 *
 * Dacă OWNER_TELEGRAM_ID e setat în env, ownership-ul e pre-fixat (locked) și doar acel user e acceptat.
 * Altfel, ownership-ul e revendicat de primul care dă /start și se blochează după aceea.
 *
 * Dacă i se dă `persistFile`, starea se salvează acolo (JSON, 0600, scriere atomică) și se reîncarcă la pornire,
 * ca să nu se piardă la restart, update, rollback sau reinstalare (stă în folderul de date, ca .env și cheia MCP).
 * Mesajele, întrebările și rutele de reply NU se persistă niciodată.
 */

/**
 * @param {object} [options]
 * @param {number|null} [options.ownerTelegramId] — ID-ul pre-fixat al ownerului (din env)
 * @param {number|string|null} [options.chatIdOverride] — chat destinație forțat (din env CHAT_ID)
 * @param {string} [options.language] — limba implicită
 * @param {string|null} [options.persistFile] — fișier JSON pentru starea durabilă (owner, chat, limbă, /replies)
 */
export function createOwnerState({ ownerTelegramId = null, chatIdOverride = null, language = 'en', persistFile = null } = {}) {
  const lockedId = ownerTelegramId !== null && ownerTelegramId !== undefined ? Number(ownerTelegramId) : null;
  let ownerUserId = lockedId; // dacă e locked, ownerul e deja cunoscut
  let ownerChatId = chatIdOverride ?? null;
  let lang = language;
  let repliesEnabled = true;

  if (persistFile) {
    try {
      const saved = JSON.parse(fs.readFileSync(persistFile, 'utf8'));
      if (lockedId === null && Number.isFinite(Number(saved.ownerUserId)) && saved.ownerUserId !== null) ownerUserId = Number(saved.ownerUserId);
      if (ownerChatId === null && saved.ownerChatId !== undefined && saved.ownerChatId !== null) ownerChatId = saved.ownerChatId;
      if (typeof saved.language === 'string' && saved.language) lang = saved.language;
      if (typeof saved.repliesEnabled === 'boolean') repliesEnabled = saved.repliesEnabled;
    } catch { /* lipsă sau stricat → pornește curat */ }
  }

  let lastSaved = null;
  function save() {
    if (!persistFile) return;
    const body = JSON.stringify({ ownerUserId: lockedId === null ? ownerUserId : null, ownerChatId, language: lang, repliesEnabled }) + '\n';
    if (body === lastSaved) return; // setChatId vine la fiecare mesaj — nu rescrie degeaba
    try {
      fs.mkdirSync(path.dirname(persistFile), { recursive: true });
      const tmp = `${persistFile}.tmp`;
      fs.writeFileSync(tmp, body, { mode: 0o600 });
      fs.renameSync(tmp, persistFile);
      lastSaved = body;
    } catch { /* disc plin / drepturi: rămâne în memorie */ }
  }

  return {
    get userId() {
      return ownerUserId;
    },
    get chatId() {
      return ownerChatId;
    },
    get language() {
      return lang;
    },
    get repliesEnabled() {
      return repliesEnabled;
    },
    /** true dacă ownership-ul e fixat din env (OWNER_TELEGRAM_ID). */
    get isLocked() {
      return lockedId !== null;
    },
    /** true dacă există deja un owner (din env sau revendicat). */
    get isClaimed() {
      return ownerUserId !== null;
    },

    /**
     * Încearcă revendicarea/verificarea ownership-ului.
     * @param {{ telegramId: number, chatId?: number|string|null }} who
     * @returns {{ ok: boolean, claimed?: boolean, reason?: 'not_owner'|'already_owned' }}
     */
    claim({ telegramId, chatId = null }) {
      const id = Number(telegramId);
      if (!Number.isFinite(id)) return { ok: false, reason: 'not_owner' };

      if (lockedId !== null) {
        // Lock din env: doar ownerul fixat e acceptat.
        if (id !== lockedId) return { ok: false, reason: 'not_owner' };
        if (ownerChatId === null && chatId !== null && chatId !== undefined) { ownerChatId = chatId; save(); }
        return { ok: true, claimed: false };
      }

      if (ownerUserId !== null) {
        // Deja revendicat: doar ownerul existent e acceptat.
        if (id !== ownerUserId) return { ok: false, reason: 'already_owned' };
        if (ownerChatId === null && chatId !== null && chatId !== undefined) { ownerChatId = chatId; save(); }
        return { ok: true, claimed: false };
      }

      // Primul care ajunge devine owner și se blochează pe el.
      ownerUserId = id;
      if (ownerChatId === null && chatId !== null && chatId !== undefined) ownerChatId = chatId;
      save();
      return { ok: true, claimed: true };
    },

    /** Este `telegramId` ownerul (false dacă nu există încă owner). */
    isOwner(telegramId) {
      if (ownerUserId === null) return false;
      return Number(telegramId) === ownerUserId;
    },

    setLanguage(next) {
      if (typeof next === 'string' && next) { lang = next; save(); }
    },

    setChatId(id) {
      if (id !== undefined && id !== null && String(id).trim() !== '') { ownerChatId = id; save(); }
    },

    setRepliesEnabled(value) {
      repliesEnabled = Boolean(value);
      save();
    },
  };
}