import { cachedObject } from './cache.js';
import { kvGet, r2GetJson } from '../storage.js';

const parsed = new Map();
let parsedBuiltAt = null;

async function priceIndexBuiltAt(env) {
  return Date.parse(String(await kvGet(env, 'priceIndex:builtAt') || '')) || 0;
}

// `realmvar_<id>.json` se genera en el pipeline local. `livevar_<id>.json` lo
// publica siempre el cron en la nube y manda cuando existe. El propio cron
// conserva nivel y ligadura canónicos para las combinaciones ya conocidas.
async function overlayLiveVariants(env, id, data) {
  const live = await r2GetJson(env.ITEMS, `livevar_${id}.json`);
  if (!live) return data;
  return { ...(data || {}), ...(live.data || {}) };
}

// `realmvar_<id>.json`: itemId -> [[level, bonusIds, count, binding, track], ...].
export async function loadRealmVariants(env, realmId) {
  const id = Number(realmId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const builtAt = await priceIndexBuiltAt(env);
  if (parsedBuiltAt !== builtAt) {
    parsed.clear();
    parsedBuiltAt = builtAt;
  }
  let data = parsed.get(id);
  if (data) return data;
  const object = await cachedObject(env, `realmvar:${id}`);
  if (!object) {
    const live = await r2GetJson(env.ITEMS, `livevar_${id}.json`);
    if (!live) return null;
    data = live.data || {};
    parsed.set(id, data);
    return data;
  }
  data = await object.json();
  data = await overlayLiveVariants(env, id, data);
  if (parsed.size >= 8) parsed.clear();
  parsed.set(id, data);
  return data;
}

export async function variantsForRealmItem(env, realmId, itemId) {
  const data = await loadRealmVariants(env, realmId);
  return data?.[String(Number(itemId))] || [];
}
