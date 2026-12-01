// Parte el índice de búsqueda por categoría para resolver cache miss sin
// recorrer todos los objetos. Cada cubo se sirve como asset estático.
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve('web', 'data');
const OUT_DIR = path.join(DATA_DIR, 'cat');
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
  const groups = new Map();
  const classGroups = new Map();
  const emptyChunk = () => ({ items: [], pets: [] });
  const add = (classId, subclassKey, row, type) => {
    const key = `${classId}__${subclassKey}`;
    if (!groups.has(key)) groups.set(key, emptyChunk());
    groups.get(key)[type].push(row);
    if (!classGroups.has(classId)) classGroups.set(classId, emptyChunk());
    classGroups.get(classId)[type].push(row);
  };

  for (const row of index.items || []) {
    add(Number(row[6]) || 0, String(row[7] ?? ''), row, 'items');
  }
  for (const row of index.pets || []) {
    add(17, '', row, 'pets');
  }

  for (const [key, value] of groups) {
    fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(value));
    written += 1;
  }
  // Cubo por clase para las búsquedas sin subclase (p. ej. "Arma" o el
  // resumen de una clase). Así no hace falta enumerar todos los cubos en la
  // petición ni dejar la respuesta vacía.
  for (const [classId, value] of classGroups) {
    fs.writeFileSync(path.join(dir, `class_${classId}.json`), JSON.stringify(value));
    written += 1;
  }
  console.log(`${locale}: ${groups.size} grupos`);
}
console.log(`índice de categorías: ${written} cubos en ${OUT_DIR}`);
