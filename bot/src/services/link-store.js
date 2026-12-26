/**
 * Coduri de unică folosință pentru adăugarea unui al doilea canal la un agent
 * existent — DOAR ÎN MEMORIA PROCESULUI (ca store-urile de mesaje/întrebări).
 *
 * Flux: userul scrie botului pe canalul nou („agent connect"), botul îi dă un
 * text cu codul; agentul apelează tool-ul `add_channel` cu codul, iar userul
 * confirmă (Da/Nu) pe canalul pe care agentul îl folosește deja. Codul expiră
 * repede și se blochează după prea multe încercări greșite per agent.
 */

import { randomInt } from 'node:crypto';

export const DEFAULT_LINK_TTL_MS = 10 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // fără 0/O/1/I
export const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;

/** Normalizează codul tastat/lipit de agent: majuscule, fără spații/cratime. */
export function normalizeCode(input) {
  return String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatCode(raw) {
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function createLinkStore({ ttlMs = DEFAULT_LINK_TTL_MS, now = () => Date.now(), maxEntries = 2000 } = {}) {
  /** @type {Map<string, object>} */
  const codes = new Map();
  /** @type {Map<string|number, number[]>} */
  const failures = new Map();

  function prune(t) {
    for (const [k, e] of codes) if (e.expiresAt <= t) codes.delete(k);
  }

  return {
    /**
     * @param {{ channel: 'telegram'|'matrix', externalId: string|number, chatId: string|number,
     *   chatType: string, chatTitle?: string|null, lang?: string }} dest
     * @returns {string} codul afișabil (XXXX-XXXX)
     */
    create(dest) {
      const t = now();
      prune(t);
      let raw;
      do {
        raw = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
      } while (codes.has(raw));
      codes.set(raw, { ...dest, createdAt: t, expiresAt: t + ttlMs });
      while (codes.size > maxEntries) codes.delete(codes.keys().next().value);
      return formatCode(raw);
    },

    /** Destinația unui cod valid (fără a-l consuma), sau null. */
    peek(code) {
      prune(now());
      const e = codes.get(normalizeCode(code));
      return e ? { ...e } : null;
    },

    /** Consumă codul (unică folosință). */
    consume(code) {
      prune(now());
      return codes.delete(normalizeCode(code));
    },

    /** Încercare greșită a unui agent; true dacă agentul e acum blocat temporar. */
    noteFailure(agentId) {
      const t = now();
      const list = (failures.get(agentId) ?? []).filter((x) => t - x < FAILURE_WINDOW_MS);
      list.push(t);
      failures.set(agentId, list);
      return list.length >= MAX_FAILURES;
    },

    isLocked(agentId) {
      const t = now();
      const list = (failures.get(agentId) ?? []).filter((x) => t - x < FAILURE_WINDOW_MS);
      failures.set(agentId, list);
      return list.length >= MAX_FAILURES;
    },

    size() {
      prune(now());
      return codes.size;
    },
  };
}
