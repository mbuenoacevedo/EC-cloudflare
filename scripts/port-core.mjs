// Copia los datasets del proyecto original a los destinos esperados por
// `src/core/**`. Los JSON pequeños se empaquetan con el Worker (src/core/data);
// los dos grandes se sirven como assets estáticos (web/data) y se cargan con
// el loader lazy de src/core/data-loader.js.
//
// Uso: node scripts/port-core.mjs

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.resolve('C:\\Users\\Manuel\\Desktop\\EC', 'src', 'data');
const CORE_DATA = path.join(ROOT, 'src', 'core', 'data');
const WEB_DATA = path.join(ROOT, 'web', 'data');

const smallFiles = [
  'wago/bonus-to-stats.json',
  'wago/gem-levels.json',
  'wago/legacy-level-bonuses.json',
  'category-layout.json',
  'category-labels.json',
];

const largeFiles = [
  'wago/item-classification.json',
  'wago/level-data.json',
];

fs.mkdirSync(CORE_DATA, { recursive: true });
fs.mkdirSync(WEB_DATA, { recursive: true });

for (const file of smallFiles) {
  fs.copyFileSync(path.join(SRC, file), path.join(CORE_DATA, path.basename(file)));
  console.log(`datos core: ${path.basename(file)}`);
}

for (const file of largeFiles) {
  fs.copyFileSync(path.join(SRC, file), path.join(WEB_DATA, path.basename(file)));
  console.log(`asset: ${path.basename(file)}`);
}
