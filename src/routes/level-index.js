let cached = null;

// `web/data/item-levels.json`: itemId -> niveles reales obtenidos de las
// variantes de las subastas. Se sirve como asset estático y se parsea una sola
// vez por isolates, así fijar el iLvl de una lista no abre 512 cubos.
export async function loadItemLevels(env) {
  if (cached) return cached;
  if (!env.ASSETS) return null;
  const response = await env.ASSETS.fetch('https://assets.local/data/item-levels.json');
  if (!response.ok) return null;
  cached = await response.json();
  return cached;
}

export async function levelsForItem(env, itemId) {
  const data = await loadItemLevels(env);
  return data?.[String(Number(itemId))] || [];
}

let fallbackCached = null;

// `web/data/fallback-levels.json`: itemId -> nivel del tooltip de Blizzard.
// Se usa solo si no hay ninguna variante resuelta para el objeto.
export async function loadFallbackLevels(env) {
  if (fallbackCached) return fallbackCached;
  if (!env.ASSETS) return null;
  const response = await env.ASSETS.fetch('https://assets.local/data/fallback-levels.json');
  if (!response.ok) return null;
  fallbackCached = await response.json();
  return fallbackCached;
}
