// Binar single-file (Node SEA): dist/heyhuman-local-<os>-<arch>[.exe]
// Nu are nevoie de Node instalat pe mașina utilizatorului.
//   node scripts/build-sea.mjs                    → pentru OS-ul/arhitectura curentă (CI: matrix Linux/Windows)
//   SEA_TARGET=macos-arm64 node scripts/build-sea.mjs   → binar macOS construit PE LINUX: binarul oficial Node pentru macOS
//                                                  (descărcat de pe nodejs.org și verificat cu SHASUMS256.txt), blob SEA injectat,
//                                                  semnătură ad-hoc cu `rcodesign` (necesar în PATH). Fără runner macOS.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, writeFileSync, mkdirSync, chmodSync, readFileSync, existsSync, createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const require = createRequire(import.meta.url);
const plat = process.platform; // linux | darwin | win32
const hostOs = { linux: 'linux', darwin: 'macos', win32: 'windows' }[plat];
const cross = (process.env.SEA_TARGET ?? '').trim();
if (cross && !/^macos-(arm64|x64)$/.test(cross)) throw new Error(`SEA_TARGET invalid: ${cross} (macos-arm64 | macos-x64)`);
if (cross && plat !== 'linux') throw new Error('SEA_TARGET (cross-build) e doar pentru Linux');
const [tOs, tArch] = cross ? cross.split('-') : [hostOs, process.arch];
const out = `dist/heyhuman-local-${tOs}-${tArch}${tOs === 'windows' ? '.exe' : ''}`;

async function downloadMacNode(arch) {
  const v = process.version; // blob-ul SEA trebuie făcut cu ACEEAȘI versiune ca binarul în care îl injectăm
  const name = `node-${v}-darwin-${arch}`;
  const base = `https://nodejs.org/dist/${v}`;
  mkdirSync('dist/cache', { recursive: true });
  const tgz = `dist/cache/${name}.tar.gz`;
  const res = await fetch(`${base}/${name}.tar.gz`);
  if (!res.ok) throw new Error(`nu pot descărca ${name}.tar.gz (${res.status})`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tgz));
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
  const want = sums.split('\n').map((l) => l.trim().split(/\s+/)).find((p) => p[1] === `${name}.tar.gz`)?.[0];
  const got = createHash('sha256').update(readFileSync(tgz)).digest('hex');
  if (!want || want !== got) throw new Error(`SHA-256 nu corespunde pentru ${name}.tar.gz (nodejs.org: ${want}, primit: ${got})`);
  execFileSync('tar', ['-xzf', tgz, '-C', 'dist/cache', '--strip-components=2', `${name}/bin/node`]);
  const dest = `dist/cache/node-darwin-${arch}`;
  copyFileSync('dist/cache/node', dest);
  return dest;
}

mkdirSync('dist', { recursive: true });
await build({
  entryPoints: ['src/index.js'],
  outfile: 'dist/sea-main.cjs',
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', legalComments: 'none', logLevel: 'warning',
  // SEA exige CJS; fără shebang (nu e fișier executabil de sine stătător).
  banner: { js: 'process.noDeprecation = true;' },
});
writeFileSync('dist/sea-config.json', JSON.stringify({
  main: 'dist/sea-main.cjs', output: 'dist/sea-prep.blob', disableExperimentalSEAWarning: true,
}));
execFileSync(process.execPath, ['--experimental-sea-config', 'dist/sea-config.json'], { stdio: 'inherit' });

const base = cross ? await downloadMacNode(tArch) : process.execPath;
copyFileSync(base, out);
chmodSync(out, 0o755);
if (tOs === 'macos' && !cross) execFileSync('codesign', ['--remove-signature', out], { stdio: 'inherit' });

const postject = require.resolve('postject/dist/cli.js');
const args = [postject, out, 'NODE_SEA_BLOB', 'dist/sea-prep.blob', '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'];
if (tOs === 'macos') args.push('--macho-segment-name', 'NODE_SEA');
execFileSync(process.execPath, args, { stdio: 'inherit' });

if (tOs === 'macos') {
  // ad-hoc (Apple Silicon cere semnătură). Pe Linux: rcodesign înlocuiește semnătura invalidată de injectare.
  if (cross) execFileSync('rcodesign', ['sign', out], { stdio: 'inherit' });
  else execFileSync('codesign', ['--sign', '-', out], { stdio: 'inherit' });
}

const sha = createHash('sha256').update(readFileSync(out)).digest('hex');
writeFileSync(out + '.sha256', `${sha}  ${out.split('/').pop()}\n`);
console.log(`${out}\nsha256 ${sha}`);
