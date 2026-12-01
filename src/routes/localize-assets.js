import { loadDynamicItem } from '../dynamic-index.js';

const BUCKETS = 64;
const parsed = new Map();

// Los índices estáticos se parten en cubos para no parsear varios MB por
// petición. Cada cubo se guarda en memoria durante la vida del isolate.
export async function lookupLocalized(env, locale, kind, id) {
  const numericId = Number(id);
  if (!Number.isFinite(numericId) || numericId <= 0) return null;
  const bucket = numericId % BUCKETS;
  const cacheKey = `${locale}:${bucket}`;
  let data = parsed.get(cacheKey);
  if (!data && env.ASSETS) {
    const response = await env.ASSETS.fetch(
      `https://assets.local/data/localize_${locale}_${bucket}.json`,
    );
    if (response.ok) {
      data = await response.json();
      parsed.set(cacheKey, data);
    }
  }
  // Los objetos de parches nuevos no están en el asset estático: su ficha
  // completa vive en `dyn:item:<id>` y se publica desde el cron.
  return data?.[kind]?.[String(numericId)] || await loadDynamicItem(env, locale, kind, numericId);
}
