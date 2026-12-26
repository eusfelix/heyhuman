/**
 * Tool MCP `get_me` — contul/conturile prin care trimite agentul (Telegram bot / utilizator Matrix)
 * și canalele active, ca agentul să știe ce poate pune în parametrul `channel`.
 */

import { jsonResult, errorResult } from './shared.js';
import { createChannelHub } from '../../services/channels.js';

export function registerGetMe(server, { telegram, state, hub: hubIn }) {
  server.registerTool(
    'get_me',
    {
      title: 'Get bot account info and active channels',
      description:
        'Get the account this agent sends through and the channels the owner has set up: ' +
        'JSON { id, username, first_name, channels: [{ channel: "telegram" | "matrix", default, active, account, has_destination }] }. ' +
        'Only channels with active=true can be passed as `channel` to the other tools; a channel that is off or down returns a clear error there (no silent fallback). ' +
        'Read-only; also useful to verify the MCP connection works.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        let hub = hubIn;
        if (!hub) { // fără hub (teste / stdio vechi): doar Telegram
          hub = createChannelHub({ state: state ?? { isEnabled: () => true, destination: () => null, defaultChannel: null } });
          hub.set('telegram', { configured: true, sender: telegram ?? null });
        }
        const list = hub.list().filter((c) => c.configured);
        const def = hub.defaultChannel() ?? list[0]?.channel ?? 'telegram';
        let me = {};
        try { me = (await hub.get(def)?.sender?.getMe?.()) ?? (def === 'telegram' ? await telegram?.getMe?.() : {}) ?? {}; } catch { me = {}; }
        return jsonResult({
          id: me.id ?? null,
          username: me.username ?? null,
          first_name: me.first_name ?? null,
          channels: list.map((c) => ({
            channel: c.channel,
            default: c.default,
            active: c.enabled && c.running,
            enabled: c.enabled,
            account: c.account,
            has_destination: c.destination,
          })),
        });
      } catch (err) {
        return errorResult(err?.message ?? String(err));
      }
    }
  );
}
