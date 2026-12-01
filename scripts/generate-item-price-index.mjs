// Genera un índice global item -> precios por reino a partir de los snapshots
// locales. Se sube a R2 en cubos pequeños para que el Worker pueda responder
// cache miss con una sola lectura y un parse por debajo del límite de 10 ms.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SNAP_DIR = process.env.SNAP_DIR || path.join(os.tmpdir(), 'opencode', 'auction-snapshot-cache');
const OUT_DIR = process.env.OUT_DIR || path.join(os.tmpdir(), 'opencode', 'item-price-index');
const BUCKETS = 512;

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const buckets = Array.from({ length: BUCKETS }, () => ({}));
const realmPrices = new Map();
let realms = 0;
let pairs = 0;

for (const name of fs.readdirSync(SNAP_DIR).filter((file) => /^\d+\.json$/.test(file)).sort()) {
  const realmId = Number(path.basename(name, '.json'));
  const snapshot = JSON.parse(fs.readFileSync(path.join(SNAP_DIR, name), 'utf8'));
  const byItem = realmPrices.get(realmId) || {};
  realmPrices.set(realmId, byItem);
  for (const entry of snapshot.items || []) {
    const id = Number(entry[0]);
    if (!Number.isFinite(id) || id <= 0) continue;
    const bucket = buckets[id % BUCKETS];
    const list = bucket[String(id)] || (bucket[String(id)] = []);
    list.push([realmId, entry[1], entry[2], entry[3], entry[4], entry[5]]);
    byItem[String(id)] = [entry[1], entry[2], entry[3], entry[4], entry[5]];
    pairs += 1;
  }
  realms += 1;
}

for (let bucket = 0; bucket < BUCKETS; bucket += 1) {
  fs.writeFileSync(path.join(OUT_DIR, `itemprice_${bucket}.json`), JSON.stringify(buckets[bucket]));
}
// Un archivo por reino permite fijar precios de hasta 120 filas de una lista
// con una sola lectura, en vez de abrir un cubo por objeto.
for (const [realmId, byItem] of realmPrices) {
  fs.writeFileSync(path.join(OUT_DIR, `realmprice_${realmId}.json`), JSON.stringify(byItem));
}
const total = fs.readdirSync(OUT_DIR)
  .reduce((sum, name) => sum + fs.statSync(path.join(OUT_DIR, name)).size, 0);
console.log(`índice de precios: ${realms} reinos, ${pairs} pares, ${BUCKETS} cubos, ${(total / 1024 / 1024).toFixed(1)} MB`);
