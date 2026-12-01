import { cachedObject } from './cache.js';
import { kvGet, r2GetJson } from '../storage.js';

const parsed = new Map();
let parsedBuiltAt = null;
let cachedCommodities = null;
let cachedCommoditiesAt = 0;

async function priceIndexBuiltAt(env) {
  return Date.parse(String(await kvGet(env, 'priceIndex:builtAt') || '')) || 0;
}

export async function commodityPrices(env) {
  if (cachedCommodities && Date.now() - cachedCommoditiesAt < 60_000) return cachedCommodities;
  const stored = await r2GetJson(env.ITEMS, 'commodities:prices.json');
  const data = {};
  for (const [id, row] of Object.entries(stored?.data || {})) {
    if (!Array.isArray(row)) continue;
    // Los primeros snapshots publicaron cuatro columnas
    // [mínimo, máximo, cantidad, subastas]; se convierten al formato de
    // `realmprice_*`: [mínimo, mediana, máximo, cantidad, subastas].
    data[id] = row.length === 4
      ? [row[0], row[0], row[1], row[2], row[3]]
      : row;
  }
  cachedCommodities = Object.keys(data).length ? data : null;
  cachedCommoditiesAt = Date.now();
  return cachedCommodities;
}

function applyRows(data, source) {
  for (const [key, row] of Object.entries(source || {})) {
    if (!key || key === '0' || (Number(row?.[3]) || 0) <= 0) continue;
    data[key] = [Number(row[0]) || 0, Number(row[1]) || 0, Number(row[2]) || 0,
      Number(row[3]) || 0, Number(row[4]) || 0];
  }
}

// Los commodities son globales; se aplican antes que las subastas del reino
// para que una subasta local vigente siempre gane, igual que en el agregador
// original. `liveprice_<id>.json` lo publica el cron aunque el PC esté apagado.
async function overlayLivePrices(env, id, data) {
  applyRows(data, await commodityPrices(env));
  const live = await r2GetJson(env.ITEMS, `liveprice_${id}.json`);
  if (live) applyRows(data, live.data);
  return data;
}

// `realmprice_<id>.json`: itemId -> [min, median, max, quantity, count] en un
// reino. Generado por `refresh:prices` y superpuesto por el cron.
export async function loadRealmPrices(env, realmId) {
  const id = Number(realmId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const builtAt = await priceIndexBuiltAt(env);
  if (parsedBuiltAt !== builtAt) {
    parsed.clear();
    parsedBuiltAt = builtAt;
  }
  let data = parsed.get(id);
  if (data) return data;
  const object = await cachedObject(env, `realmprice:${id}`);
  if (!object) {
    const live = await r2GetJson(env.ITEMS, `liveprice_${id}.json`);
    if (!live) return null;
    data = {};
    data = await overlayLivePrices(env, id, data);
    parsed.set(id, data);
    return data;
  }
  data = await object.json();
  data = await overlayLivePrices(env, id, data);
  if (parsed.size >= 8) parsed.clear();
  parsed.set(id, data);
  return data;
}

export async function priceForRealmItem(env, realmId, itemId) {
  const data = await loadRealmPrices(env, realmId);
  return data?.[String(Number(itemId))] || null;
}
