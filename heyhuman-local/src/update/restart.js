/** Cum se repornește aplicația după un update: serviciul OS (dacă e instalat) sau procesul pornit manual. */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { run } from '../service/cli.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function readPid(pidFile) {
  try {
    const n = Number(fs.readFileSync(pidFile, 'utf8').trim());
    return n > 0 ? n : null;
  } catch { return null; }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export function serviceRestarter(plan, log = () => {}) {
  return {
    kind: 'service',
    async restart() {
      const pid = readPid(plan.pidFile);
      for (const c of plan.restart(pid)) run(c, log);
    },
  };
}

/** Proces pornit manual: îl oprim după PID și îl pornim detașat, cu aceeași comandă. */
export function processRestarter({ pidFile, launch, dataDir }) {
  return {
    kind: 'process',
    async restart() {
      const pid = readPid(pidFile);
      if (pid && pid !== process.pid) {
        try { process.kill(pid, 'SIGTERM'); } catch {}
        if (process.platform === 'win32') {
          try { await new Promise((r) => spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('close', r)); } catch {}
        }
        for (let i = 0; i < 40 && alive(pid); i++) await sleep(250);
        if (alive(pid)) throw new Error('procesul vechi nu s-a oprit');
      }
      const child = spawn(launch.cmd, launch.args, {
        cwd: dataDir, detached: true, stdio: 'ignore', windowsHide: true,
        env: { ...process.env, NO_BROWSER: '1' },
      });
      child.on('error', () => {});
      child.unref();
    },
  };
}

export function statusFile(dataDir) {
  return path.join(dataDir, 'update-status.json');
}
