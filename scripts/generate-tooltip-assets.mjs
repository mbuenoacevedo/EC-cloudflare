// Convierte las cachés locales de EC en assets pequeños para el Worker:
//   data/meta/<locale>/<bucket>.json  -> itemId -> ficha completa con tooltip
//   data/petmeta/<locale>/<bucket>.json -> speciesId -> mascota completa
//   data/icons/<bucket>.json          -> itemId -> URL del icono de Blizzard
// Así el tooltip puede mostrar la misma ficha estructurada y el mismo icono
// que el servidor original sin subir 100.000 objetos a R2.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = path.join(os.tmpdir(), 'opencode');
const IN_DIR = path.join(TMP, 'item-metadata-cache');
const DATA_DIR = path.resolve('web', 'data');
const BUCKETS = 64;
const OUT = {
  meta: path.join(DATA_DIR, 'meta'),
  petmeta: path.join(DATA_DIR, 'petmeta'),
  icons: path.join(DATA_DIR, 'icons'),
};

if (!fs.existsSync(IN_DIR)) throw new Error(`No existe ${IN_DIR}`);
for (const dir of Object.values(OUT)) fs.mkdirSync(dir, { recursive: true });

const items = new Map();
const pets = new Map();
const icons = Array.from({ length: BUCKETS }, () => ({}));
let itemCount = 0;
let petCount = 0;
let iconCount = 0;

for (const name of fs.readdirSync(IN_DIR)) {
  if (!name.endsWith('.json')) continue;
  let value;
  try { value = JSON.parse(fs.readFileSync(path.join(IN_DIR, name), 'utf8')); }
  catch { continue; }

  const icon = name.match(/^iconid_(\d+)\.json$/);
  if (icon) {
    const id = Number(icon[1]);
    if (typeof value === 'string' && value) {
      icons[id % BUCKETS][String(id)] = value;
      iconCount += 1;
    }
    continue;
  }
  const pet = name.match(/^pet_([a-z]{2}_[A-Z]{2})_(\d+)\.json$/);
  if (pet) {
    const [, locale, rawId] = pet;
    if (!pets.has(locale)) pets.set(locale, Array.from({ length: BUCKETS }, () => ({})));
    pets.get(locale)[Number(rawId) % BUCKETS][rawId] = value;
    petCount += 1;
    continue;
  }
  const item = name.match(/^([a-z]{2}_[A-Z]{2})_(\d+)\.json$/);
  if (item) {
    const [, locale, rawId] = item;
    if (!items.has(locale)) items.set(locale, Array.from({ length: BUCKETS }, () => ({})));
    items.get(locale)[Number(rawId) % BUCKETS][rawId] = value;
    itemCount += 1;
  }
}

let bytes = 0;
function writeBuckets(dir, buckets) {
  fs.mkdirSync(dir, { recursive: true });
  for (let bucket = 0; bucket < BUCKETS; bucket += 1) {
    const file = path.join(dir, `${bucket}.json`);
    const json = JSON.stringify(buckets[bucket]);
    fs.writeFileSync(file, json);
    bytes += Buffer.byteLength(json);
  }
}
for (const [locale, buckets] of items) writeBuckets(path.join(OUT.meta, locale), buckets);
for (const [locale, buckets] of pets) writeBuckets(path.join(OUT.petmeta, locale), buckets);
writeBuckets(OUT.icons, icons);

console.log(`metadatos: ${itemCount} objetos en ${items.size} locales, ${petCount} mascotas, ${iconCount} iconos`);
console.log(`assets: ${(bytes / 1024 / 1024).toFixed(1)} MB en ${Object.values(OUT).length} directorios`);
