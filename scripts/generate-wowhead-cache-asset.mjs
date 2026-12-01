// Compacta la caché local de Wowhead en un único asset para que el Worker la
// cargue con una sola lectura y pueda resolver iLvls y ligaduras en la nube.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = path.join(os.tmpdir(), 'opencode', 'wowhead-level-cache');
const OUT = path.resolve('web', 'data', 'wowhead-cache.json');
const data = {};
let count = 0;
for (const name of fs.readdirSync(DIR)) {
  const match = name.match(/^(\d+)_([\d_]+)\.json$/);
  if (!match) continue;
  const bonuses = match[2].split('_').map(Number)
    .filter((id) => Number.isFinite(id) && id > 0)
    .sort((a, b) => a - b);
  const key = `${match[1]}|${bonuses.join(':')}`;
  let value;
  try { value = JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8')); } catch { continue; }
  if (!value || typeof value !== 'object') continue;
  const entry = {};
  if (Number(value.level) > 0) entry.level = Number(value.level);
  if (value.binding === 'EQUIPPED' || value.binding === 'PICKUP') entry.binding = value.binding;
  if (!entry.level && !entry.binding) continue;
  data[key] = entry;
  count += 1;
}
const CHUNKS = 12;
const keys = Object.keys(data).sort();
const groups = Array.from({ length: CHUNKS }, () => ({}));
keys.forEach((key, index) => {
  groups[index % CHUNKS][key] = data[key];
});
for (let index = 0; index < CHUNKS; index += 1) {
  fs.writeFileSync(path.resolve('web', 'data', `wowhead-cache_${index}.json`),
    JSON.stringify(groups[index]));
}
fs.writeFileSync(OUT, JSON.stringify(data));
console.log(`caché Wowhead: ${count} entradas, ${
  (fs.statSync(OUT).size / 1024 / 1024).toFixed(1)} MB en ${CHUNKS} fragmentos`);
