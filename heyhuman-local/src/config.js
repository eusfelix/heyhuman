/**
 * Configurare — citește și validează variabilele de mediu.
 * Spre deosebire de varianta multi-user, NU există baza de date: totul vine din env.
 */

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

const TRANSPORTS = ['stdio', 'http'];

/**
 * Încarcă și validează configurația.
 * @param {Record<string, string|undefined>} env — implicit process.env (injectabil pentru teste)
 * @returns {object} configurația validată
 */
export function loadConfig(env = process.env) {
  const missing = [];
  // Telegram e opțional dacă Matrix e configurat (Matrix-only); măcar un canal e obligatoriu.
  const hasMatrix = Boolean((env.MATRIX_HOMESERVER ?? '').trim() && (env.MATRIX_USER ?? '').trim());
  if (!env.BOT_TOKEN && !hasMatrix) missing.push('BOT_TOKEN (sau Matrix: MATRIX_HOMESERVER + MATRIX_USER + MATRIX_OWNER)');

  const transport = (env.MCP_TRANSPORT ?? 'http').trim().toLowerCase();
  if (!TRANSPORTS.includes(transport)) {
    throw new ConfigError(
      `MCP_TRANSPORT trebuie să fie 'stdio' sau 'http' (primitive: '${env.MCP_TRANSPORT}').`
    );
  }
  if (transport === 'http' && !env.MCP_API_KEY) {
    missing.push('MCP_API_KEY (obligatoriu când MCP_TRANSPORT=http)');
  }
  if (missing.length > 0) {
    throw new ConfigError(
      `Lipsesc variabilele de mediu obligatorii: ${missing.join(', ')}. ` +
        'Copiază .env.example în .env și completează-le.'
    );
  }

  const ownerRaw = (env.OWNER_TELEGRAM_ID ?? '').trim();
  if (ownerRaw && !/^\d+$/.test(ownerRaw)) {
    throw new ConfigError('OWNER_TELEGRAM_ID trebuie să fie un ID numeric Telegram.');
  }

  return {
    botToken: env.BOT_TOKEN || null,
    matrix: hasMatrix ? {
      homeserver: env.MATRIX_HOMESERVER.trim(),
      user: env.MATRIX_USER.trim(),
      owner: (env.MATRIX_OWNER ?? '').trim() || null,
    } : null,
    transport,
    apiKey: env.MCP_API_KEY || null,
    port: Number(env.PORT ?? 3000),
    // Implicit doar localhost; în Docker se setează HOST=0.0.0.0 (portul e publicat pe 127.0.0.1 de compose).
    host: (env.HOST ?? '').trim() || '127.0.0.1',
    ownerTelegramId: ownerRaw ? Number(ownerRaw) : null,
    chatId: (env.CHAT_ID ?? '').trim() || null,
    defaultLanguage: (env.DEFAULT_LANGUAGE ?? 'en').trim().toLowerCase() || 'en',
    // URL-ul public al serverului MCP (doar pentru mesajul /setup în mod http).
    publicUrl: (env.MCP_PUBLIC_URL ?? '').trim() || null,
  };
}