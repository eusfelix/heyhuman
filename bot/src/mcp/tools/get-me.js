/**
 * Tool MCP `get_me` — informații despre bot (id, username, first_name),
 * filtrate din răspunsul Telegram getMe.
 */

import { jsonResult, errorResult, connectedDestinations } from './shared.js';

export function registerGetMe(server, { telegram, channels, agent }) {
  server.registerTool(
    'get_me',
    {
      title: 'Get bot account info',
      description:
        'Get the bot account this agent sends through (JSON { id, username, first_name }) and the channels connected to this agent: ' +
        '`channels` = [{ channel: "telegram" | "matrix", default: boolean, account }] (Telegram bot / Matrix user). ' +
        'Use it to verify the connection works and to see which channels you can pass as `channel` to the other tools. Read-only.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async () => {
      try {
        const dests = connectedDestinations(agent);
        const names = Object.keys(dests);
        const defaultChannel = names.includes(agent?.channel) ? agent.channel : names[0] ?? 'telegram';
        const senderFor = (c) => channels?.[c] ?? (c === 'telegram' ? telegram : null);
        const accounts = {};
        for (const c of names.length > 0 ? names : [defaultChannel]) {
          try { accounts[c] = await senderFor(c)?.getMe(); } catch { accounts[c] = null; }
        }
        const me = accounts[defaultChannel] ?? (await senderFor(defaultChannel)?.getMe()) ?? {};
        const out = { id: me.id, username: me.username, first_name: me.first_name };
        if (agent?.destinations) {
          out.channels = names.map((c) => ({
            channel: c,
            default: c === defaultChannel,
            account: accounts[c] ? (accounts[c].username ?? accounts[c].id) : null,
            available: Boolean(accounts[c]),
          }));
        }
        return jsonResult(out);
      } catch (err) {
        return errorResult(err?.message ?? String(err));
      }
    }
  );
}
