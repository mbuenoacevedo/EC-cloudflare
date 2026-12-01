// Nivel real del tooltip de Blizzard por objeto. El campo `itemLevel` de
// /data/wow/search es el de la expansión (545, 610…) y no el que muestra el
// juego. Se usa como respaldo cuando Wowhead no resuelve ninguna variante.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const META_DIR = path.resolve('web', 'data', 'meta', 'en_US');
const CACHE_DIR = path.join(os.tmpdir(), 'opencode', 'item-metadata-cache');
const OUT_FILE = path.resolve('web', 'data', 'fallback-levels.json');

const levels = {};
function add(id, item) {
  const level = Number(item?.tooltip?.itemLevel);
  if (Number.isFinite(level) && level > 0 && Number.isFinite(Number(id)) && Number(id) > 0) {
    levels[String(Number(id))] = level;
  }
}

// Prefiero los assets desplegados: son los mismos metadatos completos que usa el
// tooltip y no dependen de la caché temporal de la máquina que genera.
if (fs.existsSync(META_DIR)) {
  for (const name of fs.readdirSync(META_DIR).filter((file) => /^\d+\.json$/.test(file))) {
    const data = JSON.parse(fs.readFileSync(path.join(META_DIR, name), 'utf8'));
    for (const [id, item] of Object.entries(data)) add(id, item);
  }
} else if (fs.existsSync(CACHE_DIR)) {
  for (const name of fs.readdirSync(CACHE_DIR)) {
    const match = name.match(/^en_US_(\d+)\.json$/);
    if (!match) continue;
    let item;
    try { item = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, name), 'utf8')); }
    catch { continue; }
    add(match[1], item);
  }
}

fs.writeFileSync(OUT_FILE, JSON.stringify(levels));
console.log(`niveles de respaldo: ${Object.keys(levels).length} objetos, ${
  (fs.statSync(OUT_FILE).size / 1024).toFixed(0)} KB`);
