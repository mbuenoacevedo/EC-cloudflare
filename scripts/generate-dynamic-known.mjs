// Genera el asset `web/data/dyn-known.json` con los IDs ya cubiertos por los
// índices estáticos. El cron lo usa como semilla para no indexar 29k objetos ya
// existentes cuando descubre un parche nuevo.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve('web/data');
const OUT = path.join(ROOT, 'dyn-known.json');

function makeKnown(max = 0) {
  return { max, bits: Buffer.alloc(Math.ceil((max + 1) / 8)) };
}

function add(known, id) {
  const numeric = Number(id);
  if (!Number.isFinite(numeric) || numeric < 0) return;
  const byte = numeric >> 3;
  if (byte >= known.bits.length) {
    const next = Buffer.alloc(byte + 1);
    known.bits.copy(next);
    known.bits = next;
  }
  known.bits[byte] |= 1 << (numeric & 7);
  if (numeric > known.max) known.max = numeric;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readMaybeGzip(file) {
  const raw = fs.readFileSync(file);
  return JSON.parse(zlib.gunzipSync(raw).toString('utf8'));
}

const search = readJson(path.join(ROOT, 'searchindex_en_US.json'));
const known = makeKnown(0);
for (const row of search.items || []) add(known, row[0]);
const pets = [...new Set((search.pets || []).map((row) => Number(row[0])).filter((id) => id > 0))]
  .sort((a, b) => a - b);

const localizeDir = path.join(ROOT);
for (const name of fs.readdirSync(localizeDir)) {
  if (!/^localize_en_US_\d+\.json$/.test(name)) continue;
  const data = readJson(path.join(localizeDir, name));
  for (const id of Object.keys(data.items || {})) add(known, id);
}

const output = {
  version: 1,
  builtAt: new Date().toISOString(),
  max: known.max,
  bits: known.bits.toString('base64'),
  pets,
};
fs.writeFileSync(OUT, JSON.stringify(output));
console.log(`dyn-known: items<=${known.max} bytes=${known.bits.length} pets=${pets.length} -> ${OUT}`);