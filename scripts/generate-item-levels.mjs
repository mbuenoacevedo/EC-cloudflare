// Comprime los niveles reales del índice de variantes en un único asset.
// El Worker lo usa para corregir el iLvl de búsquedas y categorías sin abrir
// los 512 cubos itemvar_* en cada petición.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = path.join(os.tmpdir(), 'opencode');
const IN_DIR = path.join(TMP, 'item-variant-index');
const OUT_FILE = path.resolve('web', 'data', 'item-levels.json');

if (!fs.existsSync(IN_DIR)) {
  throw new Error(`No existe ${IN_DIR}; ejecuta primero generate:variants`);
}

const levels = {};
for (const name of fs.readdirSync(IN_DIR).filter((file) => /^itemvar_\d+\.json$/.test(file))) {
  const data = JSON.parse(fs.readFileSync(path.join(IN_DIR, name), 'utf8'));
  for (const [id, rows] of Object.entries(data)) {
    const values = new Set();
    for (const row of rows) {
      const level = Number(row[0]);
      if (Number.isFinite(level) && level > 0) values.add(level);
    }
    if (values.size) levels[id] = [...values].sort((a, b) => a - b);
  }
}

fs.writeFileSync(OUT_FILE, JSON.stringify(levels));
const bytes = fs.statSync(OUT_FILE).size;
console.log(`niveles reales: ${Object.keys(levels).length} objetos, ${(bytes / 1024).toFixed(0)} KB en ${OUT_FILE}`);
