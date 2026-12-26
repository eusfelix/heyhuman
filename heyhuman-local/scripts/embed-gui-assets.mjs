#!/usr/bin/env node
// Generează src/gui/assets.js din assets/goats/* (WebP/PNG, base64) ca să intre în bundle și în binarul SEA.
// Rulează manual după ce schimbi imaginile:  node scripts/embed-gui-assets.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'assets', 'goats');
const types = { '.webp': 'image/webp', '.png': 'image/png' };
const skip = new Set(['goats-row.webp']); // doar pentru README
let out = `/**
 * Capra HeyHuman — ipostaze pictate, încorporate ca base64 (GENERAT de scripts/embed-gui-assets.mjs, nu edita de mână).
 * Chei = numele fișierului din /assets/goats/. Servite de GUI la /assets/<nume>.
 */
export const ASSETS = {\n`;
for (const f of fs.readdirSync(dir).sort()) {
  const type = types[path.extname(f)];
  if (!type || skip.has(f)) continue;
  out += `  ${JSON.stringify(f)}: { type: '${type}', data: Buffer.from('${fs.readFileSync(path.join(dir, f)).toString('base64')}', 'base64') },\n`;
}
out += '};\n';
fs.writeFileSync(path.join(root, 'src', 'gui', 'assets.js'), out);
console.log('assets.js:', Math.round(out.length / 1024), 'KB');
