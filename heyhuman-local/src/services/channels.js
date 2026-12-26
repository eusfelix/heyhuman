/**
 * Canalele de comunicare (Telegram, Matrix) ale ownerului — „hub-ul" folosit de tool-urile MCP.
 *
 * Fiecare canal are: `configured` (are token / cont), `sender` (obiectul care trimite; null cât timp
 * canalul nu rulează / e căzut) și un cont afișabil. Ownerul poate dezactiva un canal din GUI
 * (`state.setEnabled`). Agentul alege canalul prin parametrul `channel` al tool-urilor; fără el se
 * folosește canalul implicit (ales în GUI; cu un singur canal configurat, acela).
 * NU există mutare tăcută pe celălalt canal: un canal cerut care lipsește sau e căzut dă eroare clară.
 */

export const CHANNEL_NAMES = ['telegram', 'matrix'];

export function createChannelHub({ state }) {
  /** @type {Record<string, { configured: boolean, sender: object|null, account: string|null, error: string|null }>} */
  const entries = Object.fromEntries(CHANNEL_NAMES.map((c) => [c, { configured: false, sender: null, account: null, error: null }]));

  const hub = {
    /** Actualizează starea unui canal (apelat de runtime). */
    set(channel, patch) {
      if (entries[channel]) Object.assign(entries[channel], patch);
    },
    get(channel) {
      return entries[channel] ?? null;
    },
    /** Canal configurat ȘI activat de owner. */
    usable(channel) {
      return Boolean(entries[channel]?.configured) && state.isEnabled(channel);
    },
    /** Sender-ul canalului dacă rulează acum, altfel null. */
    sender(channel) {
      return hub.usable(channel) ? entries[channel].sender : null;
    },
    /** Canalul implicit efectiv: cel ales (dacă e utilizabil) sau primul utilizabil. */
    defaultChannel() {
      const usable = CHANNEL_NAMES.filter((c) => hub.usable(c));
      if (usable.length === 0) return null;
      return usable.includes(state.defaultChannel) ? state.defaultChannel : usable[0];
    },
    /** Rezumat pentru GUI / get_me. */
    list() {
      const def = hub.defaultChannel();
      return CHANNEL_NAMES.map((c) => ({
        channel: c,
        configured: entries[c].configured,
        enabled: state.isEnabled(c),
        running: Boolean(entries[c].sender),
        account: entries[c].account,
        destination: state.destination(c) != null,
        default: c === def,
        error: entries[c].error,
      }));
    },
  };
  return hub;
}
