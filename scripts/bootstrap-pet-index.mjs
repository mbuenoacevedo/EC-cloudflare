// Genera la primera versión del índice de mascotas desde los snapshots
// locales ya agregados. El cron lo mantiene después con `livepets_<reino>`.
// Uso: node scripts/bootstrap-pet-index.mjs [directorioSalida]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SNAPSHOT_DIR = path.join(os.tmpdir(), 'opencode', 'auction-snapshot-cache');
const OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'opencode', 'pet-bootstrap'));
const BUCKETS = 32;

if (!fs.existsSync(SNAPSHOT_DIR)) throw new Error(`No existe ${SNAPSHOT_DIR}`);
fs.mkdirSync(OUT, { recursive: true });

const buckets = Array.from({ length: BUCKETS }, () => ({}));
const files = fs.readdirSync(SNAPSHOT_DIR)
  .filter((name) => /^\d+\.json$/.test(name))
  .sort((a, b) => Number(a.replace('.json', '')) - Number(b.replace('.json', '')));

let snapshots = 0;
let liveRows = 0;
let crossRows = 0;
let newest = 0;

for (const name of files) {
  const value = JSON.parse(fs.readFileSync(path.join(SNAPSHOT_DIR, name), 'utf8'));
  const realmId = name.replace('.json', '');
  const data = [];
  for (const pet of value.pets || []) {
    if (!Array.isArray(pet) || pet.length < 11) continue;
    const [, speciesId, level, breed, qualityId] = pet;
    const min = Number(pet[6]) || 0;
    const median = Number(pet[7]) || 0;
    const max = Number(pet[8]) || 0;
    const quantity = Number(pet[9]) || 0;
    const count = Number(pet[10]) || 0;
    if (!speciesId || !quantity) continue;
    const liveRow = [Number(speciesId), Number(level) || 0, Number(breed) || 0,
      Number(qualityId) || 0, min, median, max, quantity, count];
    data.push(liveRow);
    const bucket = buckets[Number(speciesId) % BUCKETS];
    const entry = bucket[speciesId] || (bucket[speciesId] = {});
    const realmRows = entry[realmId] || (entry[realmId] = []);
    realmRows.push([liveRow[1], liveRow[2], liveRow[3], min, median, max, quantity, count]);
    crossRows += 1;
  }
  liveRows += data.length;
  fs.writeFileSync(path.join(OUT, `livepets_${realmId}.json`), JSON.stringify({
    snapshot: value.snapshot || null,
    data,
  }));
  snapshots += 1;
  newest = Math.max(newest, Date.parse(value.snapshot || '') || 0);
}

const builtAt = newest ? new Date(newest).toISOString() : new Date().toISOString();
for (let index = 0; index < BUCKETS; index += 1) {
  fs.writeFileSync(path.join(OUT, `petcross_${index}.json`), JSON.stringify({
    builtAt,
    data: buckets[index],
  }));
}

console.log(JSON.stringify({
  out: OUT,
  snapshots,
  liveRows,
  crossRows,
  builtAt,
  livepets: fs.readdirSync(OUT).filter((name) => name.startsWith('livepets_')).length,
  petcross: fs.readdirSync(OUT).filter((name) => name.startsWith('petcross_')).length,
}, null, 2));
