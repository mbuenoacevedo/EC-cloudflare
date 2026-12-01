// Parte el índice de búsqueda en cubos por el n-grama más raro de cada nombre.
// Así una consulta lee dos assets pequeños (frecuencias + cubo) y filtra con
// las mismas reglas del servidor original. Se indexa en bigramas/trigramas para
// cubrir coincidencias por prefijo y por substring sin concentrar filas comunes.
import fs from 'node:fs';
import path from 'node:path';
import {
  NAME_BUCKETS, bucketOf, chooseRowKey, ngramsOfToken, normalizeSearchText,
} from '../src/core/name-tokens.js';

const DATA_DIR = path.resolve('web', 'data');
const OUT_DIR = path.join(DATA_DIR, 'name');
const LOCALES = [
  'en_US', 'es_ES', 'es_MX', 'fr_FR', 'de_DE',
  'it_IT', 'pt_BR', 'ru_RU', 'ko_KR', 'zh_CN', 'zh_TW',
];

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

let written = 0;
for (const locale of LOCALES) {
  const dir = path.join(OUT_DIR, locale);
  fs.mkdirSync(dir, { recursive: true });
  const index = JSON.parse(fs.readFileSync(path.join(DATA_DIR, `searchindex_${locale}.json`), 'utf8'));
  const rows = [
    ...(index.items || []).map((row) => ({ row, kind: 'items' })),
    ...(index.pets || []).map((row) => ({ row, kind: 'pets' })),
  ];

  const frequency = new Map();
  const keysPerRow = [];
  for (const { row } of rows) {
    const keys = new Set();
    for (const token of normalizeSearchText(row[2] || row[1]).split(/\s+/).filter(Boolean)) {
      for (const key of ngramsOfToken(token)) keys.add(key);
    }
    keysPerRow.push(keys);
    for (const key of keys) frequency.set(key, (frequency.get(key) || 0) + 1);
  }

  const chunks = Array.from({ length: NAME_BUCKETS }, () => ({ items: [], pets: [] }));
  for (let indexRow = 0; indexRow < rows.length; indexRow += 1) {
    const key = chooseRowKey(keysPerRow[indexRow], frequency);
    if (!key) continue;
    const { row, kind } = rows[indexRow];
    chunks[bucketOf(key)][kind].push(row);
  }

  fs.writeFileSync(path.join(dir, '_freq.json'), JSON.stringify(Object.fromEntries(frequency)));
  written += 1;
  for (let bucket = 0; bucket < chunks.length; bucket += 1) {
    fs.writeFileSync(path.join(dir, `${String(bucket).padStart(3, '0')}.json`),
      JSON.stringify(chunks[bucket]));
    written += 1;
  }
  console.log(`${locale}: ${chunks.length} cubos, ${frequency.size} claves`);
}
console.log(`índice de nombres: ${written} archivos en ${OUT_DIR}`);
