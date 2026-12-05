import { createConfig, resolveLocale } from '../config.js';
import { hasCredentials } from '../blizzard.js';
import { json } from '../responses.js';
import { kvGet, r2GetJson } from '../storage.js';

let cachedPriceIndexBuiltAt;

async function priceIndexBuiltAt(env) {
  if (cachedPriceIndexBuiltAt !== undefined) return cachedPriceIndexBuiltAt;
  try {
    const response = await env.ASSETS.fetch('https://assets.local/data/price-index-meta.json');
    cachedPriceIndexBuiltAt = response.ok ? (await response.json()).builtAt || null : null;
  } catch {
    cachedPriceIndexBuiltAt = null;
  }
  return cachedPriceIndexBuiltAt;
}

export async function handleStatus(request, env) {
  const url = new URL(request.url);
  const config = createConfig(env);
  const locale = resolveLocale(url.searchParams.get('locale'), config.locale);

  const [kvCursor, realmIds, kvError, kvLastUpdatedAt, indexBuiltAt, assetBuiltAt, state,
    commodityState, commodityBuiltAt] = await Promise.all([
    kvGet(env, 'warmup:cursor'),
    kvGet(env, 'realmIds'),
    kvGet(env, 'warmup:error'),
    kvGet(env, 'warmup:lastUpdatedAt'),
    kvGet(env, 'priceIndex:builtAt'),
    priceIndexBuiltAt(env),
    env.SNAPSHOTS ? r2GetJson(env.SNAPSHOTS, 'warmup:state.json') : null,
    env.SNAPSHOTS ? r2GetJson(env.SNAPSHOTS, 'commodities:state.json') : null,
    kvGet(env, 'commodity:builtAt'),
  ]);
  const refreshed = Number(state?.cursor ?? kvCursor ?? 0);
  const lastUpdatedAt = state?.lastUpdatedAt || kvLastUpdatedAt;
  const warmupError = state?.error || kvError;
  const total = Array.isArray(realmIds) ? realmIds.length : 246;

  const live = await hasCredentials(env);

  return json({
    mode: live ? 'live' : 'demo',
    region: config.region,
    locale,
    auctionCacheSeconds: config.auctionCacheSeconds,
    // El aviso de la página debe reflejar el refresco completo de precios y
    // objetos, no el latido del cron que solo superpone subastas vivas.
    // `lastCycleAt` cubre el caso de que el pipeline externo no pueda escribir
    // en KV: el estado de R2 ya guarda la fecha del último ciclo completo.
    priceIndexBuiltAt: indexBuiltAt || state?.lastCycleAt || assetBuiltAt || null,
    cachedRealms: refreshed,
    warmup: {
      running: false,
      refreshed,
      total,
      lastFinishedAt: lastUpdatedAt || indexBuiltAt || state?.lastCycleAt
        || assetBuiltAt || null,
      cycleRefreshed: Number(state?.cycleRefreshed || 0),
      lastCycleAt: state?.lastCycleAt || null,
      error: warmupError || null,
    },
    commodities: {
      phase: commodityState?.phase || null,
      builtAt: commodityBuiltAt || commodityState?.builtAt || null,
      items: Number(commodityState?.items || 0),
      part: Number(commodityState?.part || 0),
      error: commodityState?.error || null,
    },
    categoryWarmup: {
      running: false,
      stage: null,
      locales: [locale],
      realms: [],
      refreshed: 0,
      total: 0,
      lastFinishedAt: null,
      error: null,
    },
  });
}
