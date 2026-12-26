/** Verificare periodică (doar anunță — instalarea o pornește userul). UPDATE_CHECK=off dezactivează. */

import { spawn } from 'node:child_process';
import { isSea } from 'node:sea';
import { fetchLatestRelease, compareVersions, updateConfig } from './release.js';
import { detectTarget, isDocker } from './apply.js';
import { readStatus } from './cli.js';
import { dataDir } from '../lib/keyfile.js';

const DAY = 24 * 3600 * 1000;

export function createUpdateNotifier({ logger, current, env = process.env, fetchImpl = fetch, intervalMs = DAY, firstDelayMs = 30000, entry = process.argv[1] }) {
  const docker = isDocker(env);
  const target = detectTarget({ isSea: isSea(), execPath: process.execPath, entry: entry ? entry : '' });
  const enabled = (env.UPDATE_CHECK ?? 'on').trim().toLowerCase() !== 'off';
  const st = { current, latest: null, available: false, url: null, notes: null, checkedAt: null, error: null, enabled, docker, canSelfUpdate: Boolean(target) && !docker };
  let timers = [];
  let announced = null;

  async function check() {
    try {
      const rel = await fetchLatestRelease({ cfg: updateConfig(env), fetchImpl, version: current });
      st.latest = rel.version;
      st.url = rel.url;
      st.notes = rel.notes;
      st.available = compareVersions(rel.version, current) > 0;
      st.error = null;
      if (st.available && announced !== rel.version) {
        announced = rel.version;
        logger.info(`Versiune nouă disponibilă: v${rel.version} (acum v${current}). ${docker ? 'Docker: docker compose pull && docker compose up -d' : 'Actualizează cu `heyhuman-local update` sau din GUI.'}`);
      }
    } catch (e) {
      st.error = e.message;
    }
    st.checkedAt = Date.now();
    return st;
  }

  return {
    check,
    state() { return { ...st, progress: readStatus(dataDir(env)) }; },
    start() {
      if (!enabled) return;
      const first = setTimeout(() => { check(); timers.push(setInterval(check, intervalMs).unref?.() ?? 0); }, firstDelayMs);
      first.unref?.();
      timers.push(first);
    },
    stop() { for (const t of timers) { clearTimeout(t); clearInterval(t); } timers = []; },
    /** Pornește orchestratorul de update detașat (supraviețuiește repornirii serviciului). */
    spawnApply() {
      if (!target) throw new Error('not_supported');
      const args = target.kind === 'sea' ? ['update', '--yes'] : [target.file, 'update', '--yes'];
      const cmd = target.kind === 'sea' ? target.file : target.cmd;
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, NO_BROWSER: '1' } });
      child.on('error', () => {});
      child.unref();
    },
  };
}
