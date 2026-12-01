// Alinea los niveles guards en los assets estáticos con las tablas canónicas
// del proyecto. Los índices de búsqueda se generaron desde `/data/wow/search`,
// que para objetos antiguos y gemas devuelve el nivel de la expansión (577,
// 580…) en vez del nivel real del juego/subasta. La API ya corrige fichas,
// categorías y tooltips en tiempo de ejecución; este script corrige la copia
// estática que alimenta sugerencias, localize y metadatos.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('web', 'data');
const LOCALES = [
  'en_US', 'es_ES', 'es_MX', 'fr_FR', 'de_DE',
  'it_IT', 'pt_BR', 'ru_RU', 'ko_KR', 'zh_CN', 'zh_TW',
];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJsonIfChanged(file, value) {
  const json = JSON.stringify(value);
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === json) return false;
  fs.writeFileSync(file, json);
  return true;
}

const gems = readJson(path.resolve('src', 'core', 'data', 'gem-levels.json')).levels || {};
const auctionLevels = readJson(path.join(ROOT, 'item-levels.json'));
const fallbackLevels = readJson(path.join(ROOT, 'fallback-levels.json'));

const canonical = new Map();
const origin = new Map();

function setCanonical(id, level, source) {
  const key = Number(id);
  const value = Number(level);
  if (!Number.isFinite(key) || key <= 0 || !Number.isFinite(value) || value <= 0) return;
  if (canonical.has(key)) return;
  canonical.set(key, value);
  origin.set(key, source);
}

// Las gemas tienen su propia tabla: el tooltip de Blizzard y Wowhead muestran
// el nivel de la gema (80, 85…), no el de la expansión (580, 595…).
for (const [id, level] of Object.entries(gems)) setCanonical(id, level, 'gema');
// Para objetos con subastas manda el nivel real más bajo, igual que usa la
// ruta «todos los reinos» cuando no hay una variante concreta seleccionada.
for (const [id, raw] of Object.entries(auctionLevels)) {
  const levels = (Array.isArray(raw) ? raw : [raw])
    .map(Number).filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);
  if (levels.length) setCanonical(id, levels[0], 'subasta');
}
// El resto toma el nivel del tooltip de Blizzard, que es el que muestra el
// juego cuando Wowhead no resuelve una combinación de bonus concreta.
for (const [id, level] of Object.entries(fallbackLevels)) setCanonical(id, level, 'tooltip');

const stats = { rows: 0, files: 0, byOrigin: {} };
function note(id) {
  stats.rows += 1;
  const source = origin.get(Number(id)) || 'desconocido';
  stats.byOrigin[source] = (stats.byOrigin[source] || 0) + 1;
}
function corrected(id, current) {
  const expected = canonical.get(Number(id));
  const value = Number(current);
  if (!expected || !Number.isFinite(value) || value <= 0 || value === expected) return null;
  return expected;
}

function fixRow(id, row, levelIndex, label) {
  const current = row?.[levelIndex];
  const next = corrected(id, current);
  if (!next) return false;
  row[levelIndex] = next;
  note(id);
  if (process.env.EC_DEBUG_LEVELS === '1' && stats.rows <= 10) {
    console.log(`${label} ${id}: ${current} -> ${next}`);
  }
  return true;
}

let changed = 0;
function save(file, value) {
  if (writeJsonIfChanged(file, value)) {
    changed += 1;
    stats.files += 1;
  }
}

// Fuente de verdad para name/, cat/ y localize_*.json.
for (const locale of LOCALES) {
  const file = path.join(ROOT, `searchindex_${locale}.json`);
  const index = readJson(file);
  for (const row of index.items || []) fixRow(row[0], row, 5, `searchindex ${locale}`);
  save(file, index);
}

// Cubos servidos al cliente (`/api/search/index`).
for (const dirName of ['name', 'cat']) {
  const base = path.join(ROOT, dirName);
  for (const locale of fs.readdirSync(base)) {
    const localeDir = path.join(base, locale);
    if (!fs.statSync(localeDir).isDirectory()) continue;
    for (const name of fs.readdirSync(localeDir)) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(localeDir, name);
      const data = readJson(file);
      for (const row of data.items || []) fixRow(row[0], row, 5, `${dirName} ${locale}`);
      save(file, data);
    }
  }
}

// Índices compactos que el Worker usa como respaldo de la ficha de objeto.
for (const locale of LOCALES) {
  for (let bucket = 0; bucket < 64; bucket += 1) {
    const file = path.join(ROOT, `localize_${locale}_${bucket}.json`);
    if (!fs.existsSync(file)) continue;
    const data = readJson(file);
    for (const [rawId, item] of Object.entries(data.items || {})) {
      const next = corrected(rawId, item.itemLevel);
      if (!next) continue;
      item.itemLevel = next;
      note(rawId);
    }
    save(file, data);
  }
}

// Metadatos completos de cada locale: nivel de la ficha y del tooltip. El
// texto localizado se reescribe solo si contiene el número anterior, para no
// dejar etiquetas como «Nivel de objeto 577 80».
const metaBase = path.join(ROOT, 'meta');
for (const locale of fs.readdirSync(metaBase)) {
  const localeDir = path.join(metaBase, locale);
  if (!fs.statSync(localeDir).isDirectory()) continue;
  for (const name of fs.readdirSync(localeDir)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(localeDir, name);
    const data = readJson(file);
    for (const [rawId, item] of Object.entries(data)) {
      const next = corrected(rawId, item.itemLevel);
      if (next) {
        item.itemLevel = next;
        note(rawId);
      }
      const tip = item.tooltip;
      if (!tip || typeof tip !== 'object') continue;
      const oldTipLevel = Number(tip.itemLevel);
      const nextTipLevel = corrected(rawId, oldTipLevel);
      if (!nextTipLevel) continue;
      const text = String(tip.itemLevelText || '');
      if (Number.isFinite(oldTipLevel) && oldTipLevel > 0 && text) {
        const pattern = new RegExp(`\\b${oldTipLevel}\\b`, 'g');
        if (pattern.test(text)) tip.itemLevelText = text.replace(pattern, String(nextTipLevel));
      }
      tip.itemLevel = nextTipLevel;
      note(rawId);
    }
    save(file, data);
  }
}

const canonicalCounts = { gema: 0, subasta: 0, tooltip: 0 };
for (const source of origin.values()) canonicalCounts[source] = (canonicalCounts[source] || 0) + 1;
console.log(`canónicos: ${canonical.size} objetos (${canonicalCounts.gema} gemas, ${
  canonicalCounts.subasta} subastas, ${canonicalCounts.tooltip} tooltip)`);
console.log(`assets: ${changed} archivos cambiados, ${stats.rows} niveles corregidos`);
