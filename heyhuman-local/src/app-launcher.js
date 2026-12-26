/**
 * Modul „HeyHuman.app” (macOS): binarul SEA e chiar executabilul principal al aplicației
 * (Contents/MacOS/HeyHuman), semnat ad-hoc odată cu bundle-ul. La dublu-click NU rulează botul de aici:
 *  1. se copiază în folderul de date (~/.heyhuman-local/bin/heyhuman-local), dacă acolo nu e o copie la fel de nouă;
 *  2. pornește copia, detașat, cu `--open` (care deschide GUI-ul sau doar îl redeschide dacă rulează deja);
 *  3. iese.
 * Astfel merg la fel mutarea în Applications, App Translocation (cale read-only aleatorie), autostartul (launchd arată
 * spre aceeași copie) și actualizarea automată (înlocuiește copia, nu .app-ul semnat).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { spawn, spawnSync } from 'node:child_process';
import { compareVersions } from './update/release.js';

/** true dacă `execPath` e executabilul unui .app (…/X.app/Contents/MacOS/X). */
export function isAppBundleExec(execPath) {
  return /\.app\/Contents\/MacOS\/[^/]+$/.test(String(execPath).replace(/\\/g, '/'));
}

function versionOf(bin) {
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 20000 });
  return r.status === 0 ? r.stdout.trim().split(/\s+/).pop().replace(/^v/, '') : null;
}

/**
 * @param {{ execPath: string, version: string, dataDir: string, env?: object, spawnImpl?: Function }} o
 * @returns {Promise<{ installed: boolean, bin: string, killed: number|null }>}
 */
export async function launchFromApp({ execPath, version, dataDir, env = process.env, spawnImpl = spawn }) {
  const binDir = path.join(dataDir, 'bin');
  const bin = path.join(binDir, 'heyhuman-local');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true });

  const current = fs.existsSync(bin) ? versionOf(bin) : null;
  let needsCopy = !current;
  if (current) { try { needsCopy = compareVersions(version, current) > 0; } catch { needsCopy = true; } }
  let killed = null;
  if (needsCopy) {
    // versiune nouă peste una care rulează: o oprim (rename e atomic, procesul vechi își păstrează fișierul)
    try {
      const pid = Number(fs.readFileSync(path.join(dataDir, 'heyhuman-local.pid'), 'utf8').trim());
      if (pid > 0) { process.kill(pid, 'SIGTERM'); killed = pid; await new Promise((r) => setTimeout(r, 1000)); }
    } catch { /* nu rula */ }
    const tmp = `${bin}.new`;
    // stream (nu copyFile): nu mostenește atributul „quarantine” de la .app-ul descărcat
    await pipeline(fs.createReadStream(execPath), fs.createWriteStream(tmp, { mode: 0o755 }));
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, bin);
  }

  const log = fs.openSync(path.join(dataDir, 'logs', 'app.log'), 'a');
  const child = spawnImpl(bin, ['--open'], { detached: true, stdio: ['ignore', log, log], env: { ...env, HEYHUMAN_OPEN: '1' } });
  child.unref?.();
  return { installed: needsCopy, bin, killed };
}
