import { loadDynamicItem } from '../dynamic-index.js';

const BUCKETS = 64;
const parsed = new Map();

// Cachés locales de EC publicadas como assets estáticos: ficha completa con
// tooltip, mascotas con origen/descripción y URLs de iconos de Blizzard. Se
// usan cuando R2 no tiene el objeto, sin depender de un archivo por objeto.
export async function lookupFullLocalized(env, locale, kind, id) {
  const numericId = Number(id);
  if (!Number.isFinite(numericId) || numericId <= 0) return null;
  const dir = kind === 'pets' ? 'petmeta' : 'meta';
  const key = `${dir}:${locale}:${numericId % BUCKETS}`;
  let data = parsed.get(key);
  if (!data && env.ASSETS) {
    const response = await env.ASSETS.fetch(
      `https://assets.local/data/${dir}/${locale}/${numericId % BUCKETS}.json`,
    );
    if (response.ok) {
      data = await response.json();
      if (parsed.size > 96) parsed.clear();
      parsed.set(key, data);
    }
  }
  return data?.[String(numericId)] || await loadDynamicItem(env, locale, kind, numericId);
}

export async function lookupIconAsset(env, id) {
  const numericId = Number(id);
  if (!Number.isFinite(numericId) || numericId <= 0) return null;
  const key = `icons:${numericId % BUCKETS}`;
  let data = parsed.get(key);
  if (!data && env.ASSETS) {
    const response = await env.ASSETS.fetch(
      `https://assets.local/data/icons/${numericId % BUCKETS}.json`,
    );
    if (response.ok) {
      data = await response.json();
      if (parsed.size > 96) parsed.clear();
      parsed.set(key, data);
    }
  }
  if (data?.[String(numericId)]) return data[String(numericId)];
  // El icono de un objeto nuevo puede venir en su ficha dinámica en_US.
  const dynamic = await loadDynamicItem(env, 'en_US', 'items', numericId);
  return dynamic?.iconUrl || dynamic?.icon || null;
}
