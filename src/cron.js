import { apiGet, auctionsPath, connectedRealmsPath, hasCredentials } from './blizzard.js';
import { aggregateAuctions, snapshotToJson } from './aggregate.js';
import { aggregateAuctions as fullAggregate } from './core/aggregator.js';
import { resolveItemLevel } from './core/item-levels.js';
import {
  configureWowhead,
  getCachedBinding,
  primeWowheadCache,
  wowheadCacheSize,
} from './core/wowhead-levels.js';
import { enqueueItem, enqueuePet, finishCronIndexer, prepareCronIndexer, processDynamicIndex } from './dynamic-index.js';
import { loadFallbackLevels } from './routes/level-index.js';
import { kvGet, kvPut, r2GetJson, r2PutJson } from './storage.js';

function realmIdFromHref(href = '') {
  try {
    // Blizzard añade `?namespace=dynamic-eu` al final del href, así que hay que
    // leer solo el pathname antes de extraer el ID.
    const pathname = new URL(String(href), 'https://eu.api.blizzard.com').pathname;
    const match = pathname.match(/\/(\d+)\/?$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export async function ensureRealmIds(env) {
  let ids = await kvGet(env, 'realmIds');
  if (Array.isArray(ids) && ids.length) return ids;

  const data = await apiGet(env, connectedRealmsPath());
  ids = (data.connected_realms || [])
    .map((entry) => entry.id || realmIdFromHref(entry.href))
    .filter(Boolean)
    .map(String);
  await kvPut(env, 'realmIds', ids);
  return ids;
}

const STATE_KEY = 'warmup:state.json';
const WOWHEAD_CHUNKS = 12;
let wowheadChunk = 0;

// El estado del warmup vive en R2: KV Free solo permite 1.000 escrituras/día.
async function loadState(env) {
  const stored = env.SNAPSHOTS ? await r2GetJson(env.SNAPSHOTS, STATE_KEY) : null;
  if (stored && typeof stored === 'object') return stored;
  return {
    cursor: Number(await kvGet(env, 'warmup:cursor') || 0),
    lastUpdatedAt: await kvGet(env, 'warmup:lastUpdatedAt') || null,
    error: await kvGet(env, 'warmup:error') || null,
  };
}

// Un fragmento por ejecución mantiene el parse por debajo del límite de CPU
// del plan Free. Después de doce minutos el isolate tiene la caché completa.
async function warmWowhead(env) {
  configureWowhead(env);
  if (wowheadCacheSize() >= 70_000 || !env.ASSETS) return;
  const index = wowheadChunk % WOWHEAD_CHUNKS;
  wowheadChunk += 1;
  try {
    const response = await env.ASSETS.fetch(
      `https://assets.local/data/wowhead-cache_${index}.json`,
    );
    if (response.ok) primeWowheadCache(await response.json());
  } catch { /* la caché es opcional: sin ella se usan los niveles de respaldo */ }
}

function buildLiveData(snapshot, fallbackLevels, canonicalVariants = null) {
  const prices = {};
  const variants = {};

  // El índice canónico ya resolvió nivel real y ligadura con la caché completa
  // de Wowhead. El isolate del cron solo carga esa caché en fragmentos, así que
  // para combinaciones conocidas se reutiliza la fila canónica: recalcularlas
  // daría el nivel de respaldo (p. ej. 79 en vez de 35/36).
  const known = new Map();
  for (const [rawId, rows] of Object.entries(canonicalVariants || {})) {
    const id = String(Number(rawId));
    for (const row of rows || []) {
      const bonuses = (row?.[1] || []).map(Number)
        .filter((id) => Number.isFinite(id) && id > 0)
        .sort((a, b) => a - b);
      const key = `${id}|${bonuses.join(':')}`;
      if (bonuses.length && !known.has(key)) known.set(key, row);
    }
  }
  for (const [rawId, entry] of snapshot.items || []) {
    const id = String(Number(rawId));
    // `aggregateAuctions` ya devuelve las entradas finalizadas.
    const price = entry;
    prices[id] = [price.min || 0, price.median || 0, price.max || 0,
      price.quantity || 0, price.count || 0];
  }
  for (const [rawId, entries] of snapshot.variants || []) {
    const id = Number(rawId);
    const rows = [];
    for (const variant of entries || []) {
      const level = resolveItemLevel(null, variant, id,
        Number(fallbackLevels?.[String(id)]), null);
      if (!Number.isFinite(level) || level <= 0) continue;
      const bonuses = (variant.bonuses || []).map(Number)
        .filter((bonus) => Number.isFinite(bonus) && bonus > 0)
        .sort((a, b) => a - b);
      const canonical = known.get(`${id}|${bonuses.join(':')}`);
      if (canonical) {
        rows.push([Number(canonical[0]) || level, bonuses,
          Number(variant.count) || 0, canonical[3] || null, canonical[4] || null]);
        continue;
      }
      const rawBinding = getCachedBinding(id, bonuses);
      // `PICKUP` es un valor incompleto del tooltip: el original lo trata como
      // desconocido y nunca descarta una subasta real por él.
      const binding = rawBinding === 'PICKUP' ? 'UNKNOWN' : (rawBinding || null);
      rows.push([level, bonuses, Number(variant.count) || 0, binding, null]);
    }
    if (rows.length) variants[String(id)] = rows;
  }
  return { prices, variants };
}

export async function handleCron(env) {
  if (!(await hasCredentials(env))) return;
  const state = await loadState(env);
  await warmWowhead(env);
  const indexer = await prepareCronIndexer(env);
  const touchedRealms = [];

  try {
    const ids = await ensureRealmIds(env);
    if (!ids.length) return;

    const cursor = Number(state.cursor || 0) % ids.length;
    const batchSize = Math.max(1, Number(env.CRON_BATCH || 3));
    const batch = ids.slice(cursor, cursor + batchSize);
    const fallbackLevels = await loadFallbackLevels(env);

    let snapshotAt = null;
    let refreshed = 0;
    let lastError = null;
    for (const id of batch) {
      try {
        const raw = await apiGet(env, auctionsPath(id));
        snapshotAt = raw.lastModified || new Date().toISOString();

        // Snapshot vivo clásico (solo subastas de reino), para compatibilidad
        // con las respuestas que todavía leen `live:<id>.json`.
        const quick = aggregateAuctions({
          auctions: raw.auctions || [],
          commodities: [],
          snapshot: snapshotAt,
        });
        await r2PutJson(env.SNAPSHOTS, `live:${id}.json`, snapshotToJson(quick));

        // Snapshot completo del agregador portado: conserva variantes, bonus
        // IDs y mascotas. Se publica en claves propias para no mezclarlo con
        // los índices canónicos generados por `refresh-all.cmd`.
        const snapshot = fullAggregate({
          realmAuctions: raw.auctions || [],
          commodityAuctions: [],
          snapshot: snapshotAt,
        });
        const canonicalVariants = await r2GetJson(env.ITEMS, `realmvar_${id}.json`);
        const live = buildLiveData(snapshot, fallbackLevels, canonicalVariants);
        await r2PutJson(env.ITEMS, `liveprice_${id}.json`, {
          snapshot: snapshotAt,
          data: live.prices,
        });
        await r2PutJson(env.ITEMS, `livevar_${id}.json`, {
          snapshot: snapshotAt,
          data: live.variants,
        });
        // Las mascotas enjauladas comparten el item 82800: la especie, nivel,
        // raza y calidad solo existen en cada subasta. Se publican por reino para
        // que el índice entre reinos pueda reconstruirlas sin el PC.
        const petRows = [...(snapshot.pets?.values() || [])].map((pet) => [
          Number(pet.speciesId) || 0,
          Number(pet.level) || 0,
          Number(pet.breed) || 0,
          Number(pet.qualityId) || 0,
          Number(pet.min) || 0,
          Number(pet.median) || 0,
          Number(pet.max) || 0,
          Number(pet.quantity) || 0,
          Number(pet.count) || 0,
        ]);
        await r2PutJson(env.ITEMS, `livepets_${id}.json`, {
          snapshot: snapshotAt,
          data: petRows,
        });
        touchedRealms.push({
          realmId: Number(id),
          prices: live.prices,
          variants: live.variants,
        });
        for (const [itemId, price] of Object.entries(live.prices || {})) {
          enqueueItem(indexer, itemId, id, price, live.variants?.[itemId] || []);
        }
        for (const pet of petRows) {
          enqueuePet(indexer, pet[0], id);
        }
        refreshed += 1;
      } catch (error) {
        // Un reino caído no debe detener el lote ni dejar el cursor parado.
        lastError = `${id}: ${error.message || String(error)}`;
      }
    }
    if (snapshotAt) state.lastUpdatedAt = snapshotAt;

    const next = cursor + batch.length;
    const completedCycle = next >= ids.length;
    // Acumula primero y reinicia después: si se reiniciara al cerrar el ciclo,
    // la comparación con el total de reinos nunca se cumpliría.
    const cycleTotal = Number(state.cycleRefreshed || 0) + refreshed;
    state.cycleRefreshed = cycleTotal;
    state.cursor = completedCycle ? 0 : next;
    state.error = lastError && !refreshed ? lastError : null;

    // El aviso de «Última actualización de precios» debe reflejar una
    // regeneración real y completa, no el latido de cada minuto. Un ciclo
    // completo del cron ya refrescó los 83 reinos, así que puede moverlo sin
    // depender del pipeline local.
    if (completedCycle) {
      if (cycleTotal >= ids.length * 0.95) {
        const cycleAt = new Date().toISOString();
        state.lastCycleAt = cycleAt;
        await kvPut(env, 'priceIndex:builtAt', cycleAt);
      }
      state.cycleRefreshed = 0;
    }
  } catch (error) {
    state.error = error.message || String(error);
  }
  try {
    await processDynamicIndex(env, indexer);
  } catch (error) {
    indexer.state.lastError = error.message || String(error);
    indexer.dirty = true;
  }
  try {
    await finishCronIndexer(env, indexer, touchedRealms);
  } catch (error) {
    indexer.state.lastError = error.message || String(error);
    indexer.dirty = true;
    try { await finishCronIndexer(env, indexer, []); } catch {}
  }
  await r2PutJson(env.SNAPSHOTS, STATE_KEY, state);
}
