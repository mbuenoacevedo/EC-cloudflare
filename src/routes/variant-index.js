import { dynamicVariantRows } from '../dynamic-index.js';
import { cachedObject } from './cache.js';

const BUCKETS = 512;
const parsed = new Map();

// `itemvar_<bucket>.json`: item -> variantes agregadas de los 83 snapshots con
// nivel resuelto desde la caché local de Wowhead y los datos de wago.tools.
async function loadBucket(env, itemId) {
  const bucket = Number(itemId) % BUCKETS;
  let data = parsed.get(bucket);
  if (data) return data;
  const object = await cachedObject(env, `itemvar:${bucket}`);
  if (!object) return null;
  data = await object.json();
  if (parsed.size >= 96) parsed.clear();
  parsed.set(bucket, data);
  return data;
}

export async function variantsForItem(env, itemId) {
  const data = await loadBucket(env, itemId);
  const rows = data?.[String(Number(itemId))] || [];
  // Igual que los precios: solo los IDs nuevos necesitan el índice dinámico.
  return rows.length ? rows : await dynamicVariantRows(env, itemId);
}
