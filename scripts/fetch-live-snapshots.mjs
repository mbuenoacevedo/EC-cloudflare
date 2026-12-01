// Obtiene snapshots completos y frescos de Blizzard con el mismo agregador del
// servidor original: subastas de reino + commodities globales, variantes, pets
// y bonus IDs. Sustituye la caché canónica local solo cuando TODOS los reinos
// se han descargado correctamente, para no publicar datos a medias.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { apiGet, auctionsPath } = await import(pathToFileURL(
  path.resolve('src', 'blizzard.js')).href);
const { aggregateAuctions, finalizeEntry } = require(path.resolve('..', 'EC', 'src', 'aggregator.js'));

const TMP = path.join(os.tmpdir(), 'opencode');
const CACHE_DIR = path.join(TMP, 'auction-snapshot-cache');
const STAGING_DIR = path.join(TMP, 'auction-snapshot-cache-live');
const CONCURRENCY = Number(process.env.FETCH_CONCURRENCY || 3);
const ONLY = process.env.FETCH_REALMS
  ? process.env.FETCH_REALMS.split(/[,\s]+/).filter(Boolean) : null;

const env = {
  BLIZZARD_REGION: process.env.BLIZZARD_REGION || 'us',
  BLIZZARD_LOCALE: process.env.BLIZZARD_LOCALE || 'es_ES',
  STATE: {
    values: new Map(),
    async get(key) { return this.values.get(key) || null; },
    async put(key, value) { this.values.set(key, value); },
  },
};
for (const line of fs.readFileSync(path.resolve('..', 'EC', '.env'), 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (!match) continue;
  if (match[1] === 'BLIZZARD_CLIENT_ID') {
    env.BLIZZARD_CLIENT_ID = match[2].replace(/^["']|["']$/g, '');
  } else if (match[1] === 'BLIZZARD_CLIENT_SECRET') {
    env.BLIZZARD_CLIENT_SECRET = match[2].replace(/^["']|["']$/g, '');
  }
}

async function apiWithRetry(pathname) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await apiGet(env, pathname);
    } catch (error) {
      if (attempt < 5 && /devolvió (429|500|502|503|504)/.test(error.message)) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
}

function compactEntry(entry) {
  const price = finalizeEntry(entry);
  return {
    min: price.min || 0,
    median: price.median || 0,
    max: price.max || 0,
    quantity: price.quantity || 0,
    count: price.count || 0,
  };
}

function serialize(snapshot, fetchedAt) {
  return {
    version: 2,
    snapshot: snapshot.snapshot,
    fetchedAt,
    totals: snapshot.totals,
    items: [...snapshot.items].map(([id, entry]) => [id, entry.min, entry.median,
      entry.max, entry.quantity, entry.count]),
    variants: [...snapshot.variants].map(([id, entries]) => [id, entries.map((entry) => {
      const price = compactEntry(entry);
      return [entry.bonuses, entry.modifiers, [...entry.stats],
        price.min, price.quantity, price.count];
    })]),
    pets: [...snapshot.pets].map(([key, entry]) => [key, entry.speciesId, entry.level,
      entry.breed, entry.qualityId, entry.quality, entry.min, entry.median,
      entry.max, entry.quantity, entry.count]),
    bonusStatItems: [...snapshot.bonusStatItems].map(([stat, ids]) => [stat, [...ids]]),
  };
}

fs.rmSync(STAGING_DIR, { recursive: true, force: true });
fs.mkdirSync(STAGING_DIR, { recursive: true });

console.log('descargando commodities globales…');
const commoditiesRaw = await apiWithRetry('/data/wow/auctions/commodities');
const commodityAuctions = commoditiesRaw.auctions || [];
console.log(`commodities: ${commodityAuctions.length} subastas`);

const realmIds = ONLY || fs.readdirSync(CACHE_DIR)
  .filter((name) => /^\d+\.json$/.test(name))
  .map((name) => path.basename(name, '.json'))
  .sort((a, b) => Number(a) - Number(b));
if (!realmIds.length) throw new Error('No hay reinos conocidos en la caché local');

let next = 0;
let done = 0;
let failed = 0;
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, realmIds.length) }, async () => {
  for (;;) {
    const index = next++;
    if (index >= realmIds.length) break;
    const realmId = realmIds[index];
    try {
      const raw = await apiWithRetry(auctionsPath(realmId));
      const snapshot = aggregateAuctions({
        realmAuctions: raw.auctions || [],
        commodityAuctions,
        snapshot: raw.lastModified || commoditiesRaw.lastModified || new Date().toISOString(),
      });
      const json = serialize(snapshot, Date.now());
      fs.writeFileSync(path.join(STAGING_DIR, `${realmId}.json`), JSON.stringify(json));
      done += 1;
      if (done % 10 === 0 || done === realmIds.length) {
        console.log(`progreso: ${done}/${realmIds.length} reinos`);
      }
    } catch (error) {
      failed += 1;
      console.log(`error en reino ${realmId}: ${error.stack || error.message || error}`);
    }
  }
}));

if (failed) throw new Error(`${failed} reinos fallaron; la caché anterior se conserva`);
if (!ONLY) {
  // Sustitución atómica: mientras se genera el índice nadie ve un reino a medias.
  const backup = CACHE_DIR + '-previous';
  fs.rmSync(backup, { recursive: true, force: true });
  fs.renameSync(CACHE_DIR, backup);
  fs.renameSync(STAGING_DIR, CACHE_DIR);
  fs.rmSync(backup, { recursive: true, force: true });
  console.log(`caché canónica actualizada: ${done} reinos`);
} else {
  for (const name of fs.readdirSync(STAGING_DIR)) {
    fs.copyFileSync(path.join(STAGING_DIR, name), path.join(CACHE_DIR, name));
  }
  console.log(`reinos actualizados: ${done}`);
}
