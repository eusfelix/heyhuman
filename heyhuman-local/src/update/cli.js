/**
 *   heyhuman-local update [--check] [--yes]
 * Verifică ultimul release de pe GitHub și (la cerere) îl instalează: SHA-256 verificat, înlocuire atomică, repornire
 * (serviciu sau proces), health check și rollback automat. Docker / instalare din surse: doar instrucțiuni.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { isSea } from 'node:sea';
import { dataDir as getDataDir } from '../lib/keyfile.js';
import { SERVER_INFO } from '../mcp/server.js';
import { context } from '../service/cli.js';
import { buildPlan } from '../service/plan.js';
import { applyUpdate, detectTarget, isDocker, makeHealthCheck } from './apply.js';
import { fetchLatestRelease, compareVersions, updateConfig } from './release.js';
import { serviceRestarter, processRestarter, statusFile, readPid } from './restart.js';

export const DOCKER_HELP = 'Docker: actualizează imaginea cu\n  docker compose pull && docker compose up -d';
export const SOURCE_HELP = 'Instalare din surse/npm: actualizează cu `git pull && npm ci` (sau reinstalează pachetul npm).';

function readEnvPort(dir) {
  try {
    const t = fs.readFileSync(path.join(dir, '.env'), 'utf8');
    return { port: Number(/^PORT=(\d+)/m.exec(t)?.[1] ?? process.env.PORT ?? 3000), host: /^HOST=(\S+)/m.exec(t)?.[1] ?? process.env.HOST ?? '127.0.0.1' };
  } catch { return { port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '127.0.0.1' }; }
}

export function writeStatus(dir, phase, extra = {}) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(statusFile(dir), JSON.stringify({ phase, ts: Date.now(), ...extra }));
  } catch {}
}

export function readStatus(dir) {
  try { return JSON.parse(fs.readFileSync(statusFile(dir), 'utf8')); } catch { return null; }
}

export async function runUpdateCli(argv, { log = console.log } = {}) {
  const flags = new Set(argv);
  const current = SERVER_INFO.version;
  const dir = getDataDir();
  if (isDocker()) { log(DOCKER_HELP); return 0; }

  const ctx = context();
  const target = detectTarget({ isSea: isSea(), execPath: process.execPath, entry: ctx.entry });
  if (!target) { log(SOURCE_HELP); return 0; }

  let release;
  try {
    release = await fetchLatestRelease({ cfg: updateConfig(), version: current });
  } catch (e) {
    log(`Nu pot verifica versiunea nouă: ${e.message}`);
    return 1;
  }
  if (compareVersions(release.version, current) <= 0) {
    log(`Ești la zi (v${current}).`);
    return 0;
  }
  log(`Versiune nouă: v${release.version} (acum: v${current}) — ${release.url}`);
  if (flags.has('--check')) return 0;

  if (!flags.has('--yes')) {
    if (!process.stdin.isTTY) { log('Rulează cu --yes ca să instalezi.'); return 2; }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl.question('Instalez acum? [y/N] ')).trim().toLowerCase();
    rl.close();
    if (a !== 'y' && a !== 'yes') return 2;
  }

  // Cum repornim: serviciu instalat → serviciul; altfel, procesul pornit manual (după PID); altfel doar înlocuim.
  const plan = buildPlan(ctx);
  const installed = plan.files.every((f) => fs.existsSync(f.path));
  const pid = readPid(plan.pidFile);
  let restarter = null;
  if (installed) restarter = serviceRestarter(plan, (m) => log(m));
  else if (pid && pid !== process.pid) restarter = processRestarter({ pidFile: plan.pidFile, launch: { cmd: target.cmd, args: target.args }, dataDir: dir });
  const { port, host } = readEnvPort(dir);
  const health = restarter ? makeHealthCheck({ port, host: ['0.0.0.0', '::'].includes(host) ? '127.0.0.1' : host }) : undefined;

  const progress = (phase, extra) => { writeStatus(dir, phase, { to: release.version, ...extra }); log(`· ${phase}${extra?.error ? `: ${extra.error}` : ''}`); };
  try {
    const r = await applyUpdate({ target, current, release, restarter, health, progress });
    log(r.restarted ? `✔ Actualizat la v${r.version} și repornit.` : `✔ Actualizat la v${r.version}. Repornește aplicația ca să-l folosești (nu rula ca serviciu / proces cunoscut).`);
    return 0;
  } catch (e) {
    log(`✖ ${e.message}`);
    return 1;
  }
}
