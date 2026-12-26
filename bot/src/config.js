/**
 * Configurare aplicație — citește și validează variabilele de mediu.
 * Pe server (Enhance): valorile vin din Environment Variables / .env de pe server.
 */

import path from 'node:path';

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Încarcă și validează configurația.
 * @param {Record<string, string|undefined>} env — implicit process.env (injectabil pentru teste)
 * @returns {object} configurația validată
 */
export function loadConfig(env = process.env) {
  // Token efectiv: HEYHUMAN_BOT_TOKEN (dacă e nevid) are prioritate, altfel BOT_TOKEN.
  const botToken = (env.HEYHUMAN_BOT_TOKEN ?? '').trim() || env.BOT_TOKEN;
  const missing = [];
  if (!botToken) missing.push('BOT_TOKEN');
  if (missing.length > 0) {
    throw new ConfigError(
      `Lipsesc variabilele de mediu obligatorii: ${missing.join(', ')}. ` +
        'Copiază bot/.env.example în bot/.env și completează-le (sau setează-le pe server în Enhance).'
    );
  }

  // Matrix (opțional): homeserver + user + parolă. Fără ele, Telegram merge ca până acum.
  const matrix = loadMatrixConfig(env);

  return {
    botToken,
    matrix,
    port: Number(env.PORT ?? 3000),
    db: {
      socket: env.DB_SOCKET || null,
      host: env.DB_HOST || null,
      port: Number(env.DB_PORT || 3306),
      user: env.DB_USER || null,
      password: env.DB_PASSWORD || null,
      name: env.DB_NAME || null,
    },
    defaultLanguage: env.DEFAULT_LANGUAGE || 'en',
    // URL-ul public al MCP (pentru promptul dat de bot la /agent new).
    mcpUrl: env.MCP_PUBLIC_URL || 'https://heyhuman.felixpopovici.ro/mcp',
    // SERVE_STATIC=0 → aplicația NU servește landing-ul static (panel cu
    // PROXY PATH=/mcp: web server-ul servește public_html; MCP e la / și /mcp).
    // SERVE_STATIC=1 (implicit) → aplicația servește și landing-ul din
    // public_html (panel cu PROXY PATH=/).
    serveStatic: env.SERVE_STATIC !== '0',
  };
}

/**
 * Configurarea canalului Matrix din variabile de mediu:
 *   MATRIX_HOMESERVER (URL sau nume de server), MATRIX_USER (localpart sau @user:server),
 *   MATRIX_PASSWORD — folosită doar la login; sesiunea (token + device + chei) se
 *   păstrează în MATRIX_STATE_DIR (implicit ../.heyhuman-matrix, în afara bot/).
 * Opționale: MATRIX_E2EE (implicit on), MATRIX_AUTOJOIN (all|none, implicit all),
 * MATRIX_DISPLAY_NAME, MATRIX_ALLOW_HTTP=1 (doar pentru teste în rețea privată),
 * MATRIX_STORE_KEY (parola store-ului criptografic; altfel generată în state dir).
 * @returns {object|null} null dacă Matrix nu e configurat
 */
export function loadMatrixConfig(env = process.env, cwd = process.cwd()) {
  const homeserver = (env.MATRIX_HOMESERVER ?? '').trim();
  const user = (env.MATRIX_USER ?? '').trim();
  const password = env.MATRIX_PASSWORD ?? '';
  if (!homeserver && !user && !password) return null;
  const missing = [];
  if (!homeserver) missing.push('MATRIX_HOMESERVER');
  if (!user) missing.push('MATRIX_USER');
  if (!password) missing.push('MATRIX_PASSWORD');
  if (missing.length > 0) {
    throw new ConfigError(`Configurare Matrix incompletă: lipsesc ${missing.join(', ')}.`);
  }
  const autojoin = (env.MATRIX_AUTOJOIN ?? 'all').trim().toLowerCase();
  if (!['all', 'none'].includes(autojoin)) {
    throw new ConfigError("MATRIX_AUTOJOIN trebuie să fie 'all' sau 'none'.");
  }
  return {
    homeserver,
    user,
    password,
    stateDir: (env.MATRIX_STATE_DIR ?? '').trim() || path.resolve(cwd, '..', '.heyhuman-matrix'),
    storeKey: (env.MATRIX_STORE_KEY ?? '').trim() || null,
    encryption: !['0', 'off', 'false', 'no'].includes((env.MATRIX_E2EE ?? 'on').trim().toLowerCase()),
    allowHttp: env.MATRIX_ALLOW_HTTP === '1',
    autojoin,
    displayName: (env.MATRIX_DISPLAY_NAME ?? 'HeyHuman').trim() || 'HeyHuman',
    // acord explicit: dacă contul are deja o identitate cross-signing pe care botul nu o deține, o înlocuiește (o singură dată)
    resetCrossSigning: ['1', 'yes', 'true', 'on'].includes((env.MATRIX_CROSS_SIGNING_RESET ?? '').trim().toLowerCase()),
  };
}
