import { dynamicPriceRows } from '../dynamic-index.js';
import { cachedObject } from './cache.js';
import { commodityPrices } from './realm-price-index.js';

const BUCKETS = 512;
const parsed = new Map();

// Índice global item -> [[realmId, min, median, max, quantity, count], ...].
// Generado desde los snapshots y subido a R2 como `itemprice_<bucket>.json`.
async function loadBucket(env, itemId) {
  const bucket = Number(itemId) % BUCKETS;
  let data = parsed.get(bucket);
  if (data) return data;
  const object = await cachedObject(env, `itemprice:${bucket}`);
  if (!object) return null;
  data = await object.json();
  if (parsed.size >= 96) parsed.clear();
  parsed.set(bucket, data);
  return data;
}

export async function pricesForItem(env, itemId) {
  const data = await loadBucket(env, itemId);
  let rows = data?.[String(Number(itemId))] || [];
  // Los objetos de parches nuevos no están en `itemprice_*`: sus precios se
  // agregan por reino en `dyn:market_<bucket>` desde el cron. Solo se consulta
  // ese cubo cuando el índice estático no conoce el objeto.
  if (!rows.length) rows = await dynamicPriceRows(env, itemId);
  const commodity = (await commodityPrices(env))?.[String(Number(itemId))];
  if (!commodity || !rows.length) return rows;
  // Los objetos de subasta global aparecen con el mismo precio en los 83
  // reinos. El índice global se generó con el pipeline local: se sustituye esa
  // fila por el snapshot de commodities publicado por el cron en la nube.
  return rows.map((row) => [row[0], commodity[0], commodity[1], commodity[2],
    commodity[3], commodity[4]]);
}

export async function priceForRealm(env, itemId, realmId) {
  const rows = await pricesForItem(env, itemId);
  return rows.find((row) => Number(row[0]) === Number(realmId)) || null;
}

export function priceObject(row) {
  if (!row) return null;
  return {
    min: Number(row[1]) || 0,
    median: Number(row[2]) || 0,
    max: Number(row[3]) || 0,
    quantity: Number(row[4]) || 0,
    count: Number(row[5]) || 0,
    auctions: [],
  };
}

export function mergePriceRows(rows) {
  const price = { min: 0, median: 0, max: 0, quantity: 0, count: 0, auctions: [] };
  for (const row of rows) {
    const value = priceObject(row);
    if (!value) continue;
    if (!price.min || value.min < price.min) price.min = value.min;
    if (value.max > price.max) price.max = value.max;
    price.quantity += value.quantity;
    price.count += value.count;
  }
  return price;
}
