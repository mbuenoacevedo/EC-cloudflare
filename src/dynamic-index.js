// Índice dinámico en R2 para objetos y mascotas que aparecen después de la
// última regeneración de assets estáticos. El cron descubre los IDs nuevos en
// las subastas, descarga sus metadatos de Blizzard en los 11 locales y los
// publica como filas de búsqueda/categoría, fichas completas y precios
// agregados entre reinos. Así un parche no obliga a encender el PC para que los
// objetos nuevos sean buscables.
//
// El plan Free limita las subrequests por invocación, así que cada ejecución
// avanza un único paso: un locale de un objeto o de una mascota. El estado de
// la cola guarda en qué locale va cada entrada para continuar en el minuto
// siguiente sin volver a descargar lo ya publicado.
import { SUPPORTED_LOCALES } from './config.js';
import { apiGet, hasCredentials } from './blizzard.js';
import { r2GetJson, r2PutJson } from './storage.js';
import { normalizeSearchText } from './core/name-tokens.js';
import { extractTooltip, localizedName } from './core/item-tooltip.js';

const MARKET_BUCKETS = 64;
const MAX_QUEUE = 600;
const MAX_MARKET_BUCKETS_PER_RUN = 1;
const MAX_VARIANTS_PER_ENTRY = 40;
const MAX_FAILURES = 5;
const CACHE_TTL_MS = 30_000;
const KNOWN_ASSET = 'data/dyn-known.json';
const PROCESS_LOCALES = ['en_US', ...SUPPORTED_LOCALES.filter((locale) => locale !== 'en_US')];

const STATE_KEY = 'dyn:state.json';
const KNOWN_ITEMS_KEY = 'dyn:known-items.json';
const KNOWN_PETS_KEY = 'dyn:known-pets.json';
const ACTIVE_ITEMS_KEY = 'dyn:active-items.json';
const itemRowsKey = (locale) => `dyn:items:${locale}.json`;
const petRowsKey = (locale) => `dyn:pets:${locale}.json`;
const itemKey = (locale, id) => `dyn:item:${locale}:${Number(id)}.json`;
const petKey = (locale, id) => `dyn:pet:${locale}:${Number(id)}.json`;
const marketKey = (bucket) => `dyn:market:${bucket}.json`;

const rowsCache = new Map();
const itemCache = new Map();
const marketCache = new Map();
let stateCache = null;
let knownCache = null;
let knownPetsCache = null;
let activeCache = null;

function cacheGet(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at >= CACHE_TTL_MS) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function cacheSet(map, key, value, max = 128) {
  if (map.size >= max) map.clear();
  map.set(key, { value, at: Date.now() });
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(String(value || ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function makeKnownItems(max = 0) {
  return { max, bits: new Uint8Array(Math.ceil((max + 1) / 8)) };
}

export function knownHas(known, id) {
  const numeric = Number(id);
  if (!known || !Number.isFinite(numeric) || numeric < 0) return false;
  const byte = numeric >> 3;
  if (byte >= known.bits.length) return false;
  return (known.bits[byte] & (1 << (numeric & 7))) !== 0;
}

export function knownAdd(known, id) {
  const numeric = Number(id);
  if (!known || !Number.isFinite(numeric) || numeric < 0) return;
  const byte = numeric >> 3;
  if (byte >= known.bits.length) {
    const bits = new Uint8Array(byte + 1);
    bits.set(known.bits);
    known.bits = bits;
  }
  known.bits[byte] |= 1 << (numeric & 7);
  if (numeric > known.max) known.max = numeric;
}

function encodeKnown(known) {
  return { max: known.max, bits: bytesToBase64(known.bits) };
}

function decodeKnown(value) {
  const bits = base64ToBytes(value?.bits || '');
  return { max: Number(value?.max) || 0, bits };
}

// El asset `data/dyn-known.json` se genera con los índices estáticos ya
// publicados. Solo se lee una vez: después el bitset vive en R2 y el cron lo
// amplía con cada objeto nuevo.
async function seedKnownItems(env) {
  if (!env.ASSETS) return null;
  try {
    const response = await env.ASSETS.fetch(`https://assets.local/${KNOWN_ASSET}`);
    if (!response.ok) return null;
    return decodeKnown(await response.json());
  } catch {
    return null;
  }
}

export async function loadKnownItems(env) {
  if (knownCache) return knownCache;
  const stored = await r2GetJson(env.ITEMS, KNOWN_ITEMS_KEY);
  if (stored) {
    knownCache = decodeKnown(stored);
    return knownCache;
  }
  knownCache = await seedKnownItems(env);
  if (knownCache) await r2PutJson(env.ITEMS, KNOWN_ITEMS_KEY, encodeKnown(knownCache));
  return knownCache;
}

async function saveKnownItems(env, known) {
  knownCache = known;
  await r2PutJson(env.ITEMS, KNOWN_ITEMS_KEY, encodeKnown(known));
}

export async function loadKnownPets(env) {
  if (knownPetsCache) return knownPetsCache;
  const stored = await r2GetJson(env.ITEMS, KNOWN_PETS_KEY);
  if (stored) {
    knownPetsCache = new Set((stored.ids || []).map(Number).filter((id) => id > 0));
    return knownPetsCache;
  }
  if (env.ASSETS) {
    try {
      const response = await env.ASSETS.fetch(`https://assets.local/${KNOWN_ASSET}`);
      if (response.ok) {
        const data = await response.json();
        knownPetsCache = new Set((data?.pets || []).map(Number).filter((id) => id > 0));
        await r2PutJson(env.ITEMS, KNOWN_PETS_KEY, {
          version: 1,
          ids: [...knownPetsCache].sort((a, b) => a - b),
          builtAt: new Date().toISOString(),
        });
        return knownPetsCache;
      }
    } catch {
      // Sin asset se vuelve a intentar en la siguiente invocación.
    }
  }
  knownPetsCache = new Set();
  return knownPetsCache;
}

async function saveKnownPets(env, pets) {
  knownPetsCache = pets;
  await r2PutJson(env.ITEMS, KNOWN_PETS_KEY, {
    version: 1,
    ids: [...pets].sort((a, b) => a - b),
    builtAt: new Date().toISOString(),
  });
}

export async function loadActiveItems(env) {
  if (activeCache) return activeCache;
  const stored = await r2GetJson(env.ITEMS, ACTIVE_ITEMS_KEY);
  activeCache = (stored?.ids || []).map(Number)
    .filter((id) => Number.isFinite(id) && id > 0);
  return activeCache;
}

async function saveActiveItems(env, ids) {
  activeCache = ids;
  await r2PutJson(env.ITEMS, ACTIVE_ITEMS_KEY, {
    version: 1,
    ids: [...ids].sort((a, b) => a - b),
    builtAt: new Date().toISOString(),
  });
}

function emptyState() {
  return {
    version: 2,
    queue: [],
    failed: [],
    skipped: [],
    marketCursor: 0,
    turn: 'item',
    indexedItems: 0,
    indexedPets: 0,
    lastItemAt: null,
    lastPetAt: null,
    lastError: null,
    builtAt: null,
  };
}

export async function loadIndexState(env) {
  if (stateCache) return stateCache;
  const stored = await r2GetJson(env.ITEMS, STATE_KEY);
  stateCache = stored && typeof stored === 'object'
    ? { ...emptyState(), ...stored }
    : emptyState();
  return stateCache;
}

async function saveIndexState(env, state) {
  state.builtAt = new Date().toISOString();
  stateCache = state;
  await r2PutJson(env.ITEMS, STATE_KEY, state);
}

function queueId(entry) {
  return `${entry.kind}:${Number(entry.id)}`;
}

export async function prepareCronIndexer(env) {
  const [known, knownPets, state, activeIds] = await Promise.all([
    loadKnownItems(env),
    loadKnownPets(env),
    loadIndexState(env),
    loadActiveItems(env),
  ]);
  return {
    known,
    knownPets,
    state,
    activeIds,
    seeded: Boolean(known) && Boolean(knownPets),
    queueIds: new Set((state.queue || []).map(queueId)),
    failedIds: new Set((state.failed || []).map(queueId)),
    dirty: false,
    activeDirty: false,
    pendingMarketSeeds: [],
  };
}

function enqueue(indexer, entry) {
  const key = queueId(entry);
  if (indexer.queueIds.has(key) || indexer.failedIds.has(key)) return false;
  if (indexer.state.queue.length >= MAX_QUEUE) return false;
  indexer.state.queue.push(entry);
  indexer.queueIds.add(key);
  indexer.dirty = true;
  return true;
}

export function enqueueItem(indexer, itemId, realmId, price, variants) {
  const id = Number(itemId);
  if (!Number.isFinite(id) || id <= 0) return false;
  if (!indexer.seeded || knownHas(indexer.known, id)) return false;
  const rows = (Array.isArray(variants) ? variants : [])
    .slice(0, MAX_VARIANTS_PER_ENTRY)
    .map((row) => [
      Number(row?.[0]) || 0,
      (row?.[1] || []).map(Number).filter((value) => value > 0).sort((a, b) => a - b),
      Number(row?.[2]) || 0,
      row?.[3] || null,
      row?.[4] || null,
    ]);
  const top = [...rows].sort((a, b) => (b?.[2] || 0) - (a?.[2] || 0))[0];
  const added = enqueue(indexer, {
    kind: 'item',
    id,
    realmId: Number(realmId) || null,
    price: Array.isArray(price) ? price.slice(0, 5) : null,
    variants: rows,
    level: Number(top?.[0]) || null,
    bonuses: (top?.[1] || []).map(Number).filter((value) => value > 0),
    localeIndex: 0,
    icon: null,
    attempts: 0,
    addedAt: new Date().toISOString(),
  });
  if (added && !indexer.activeIds.includes(id)) {
    indexer.activeIds.push(id);
    indexer.activeIds.sort((a, b) => a - b);
    indexer.activeDirty = true;
  }
  return added;
}

export function enqueuePet(indexer, speciesId, realmId) {
  const id = Number(speciesId);
  if (!Number.isFinite(id) || id <= 0) return false;
  if (!indexer.seeded || indexer.knownPets.has(id)) return false;
  return enqueue(indexer, {
    kind: 'pet',
    id,
    realmId: Number(realmId) || null,
    localeIndex: 0,
    attempts: 0,
    addedAt: new Date().toISOString(),
  });
}

// Cubos `dyn:market_<bucket>`: precios y variantes de los objetos dinámicos,
// separados por reino. `updateDynamicMarket` aplica el lote que acaba de
// refrescar el cron; `seedMarket` añade el reino del que se descubrió el objeto.
function marketIdsByBucket(indexer) {
  const byBucket = new Map();
  for (const id of indexer.activeIds) {
    const bucket = id % MARKET_BUCKETS;
    if (!byBucket.has(bucket)) byBucket.set(bucket, []);
    byBucket.get(bucket).push(id);
  }
  return byBucket;
}

export async function updateDynamicMarket(env, realms, indexer) {
  if (!indexer.activeIds.length || !realms.length) return false;
  const activeSet = new Set(indexer.activeIds);
  const touched = new Set();
  for (const realm of realms) {
    for (const rawId of Object.keys(realm.prices || {})) {
      const id = Number(rawId);
      if (activeSet.has(id)) touched.add(id % MARKET_BUCKETS);
    }
  }
  if (!touched.size) return false;

  const buckets = [...touched].sort((a, b) => a - b);
  const start = Number(indexer.state.marketCursor || 0) % buckets.length;
  const selected = [...buckets.slice(start), ...buckets.slice(0, start)]
    .slice(0, MAX_MARKET_BUCKETS_PER_RUN);
  const byBucket = marketIdsByBucket(indexer);

  for (const bucket of selected) {
    const key = marketKey(bucket);
    const data = await r2GetJson(env.ITEMS, key) || { prices: {}, variants: {} };
    data.prices ||= {};
    data.variants ||= {};
    const ids = byBucket.get(bucket) || [];
    for (const realm of realms) {
      const realmId = Number(realm.realmId);
      for (const id of ids) {
        if (data.prices[id]) delete data.prices[id][realmId];
        if (data.variants[id]) delete data.variants[id][realmId];
        const price = realm.prices?.[String(id)];
        if (Array.isArray(price)) (data.prices[id] ||= {})[realmId] = price.slice(0, 5);
        const variants = realm.variants?.[String(id)];
        if (Array.isArray(variants) && variants.length) {
          (data.variants[id] ||= {})[realmId] = variants;
        }
      }
    }
    data.builtAt = new Date().toISOString();
    await r2PutJson(env.ITEMS, key, data);
    marketCache.delete(bucket);
  }
  indexer.state.marketCursor = (start + selected.length) % buckets.length;
  return true;
}

export async function finishCronIndexer(env, indexer, realms) {
  if (indexer.activeDirty) {
    await saveActiveItems(env, indexer.activeIds);
    indexer.activeDirty = false;
  }
  const seeded = await flushPendingMarketSeeds(env, indexer);
  const market = await updateDynamicMarket(env, realms, indexer);
  if (indexer.dirty || seeded || market) {
    await saveIndexState(env, indexer.state);
    indexer.dirty = false;
  }
}

export async function loadDynamicRows(env, locale) {
  const cached = cacheGet(rowsCache, locale);
  if (cached) return cached;
  const [items, pets] = await Promise.all([
    r2GetJson(env.ITEMS, itemRowsKey(locale)),
    r2GetJson(env.ITEMS, petRowsKey(locale)),
  ]);
  const value = {
    version: Math.max(Number(items?.version) || 0, Number(pets?.version) || 0) || 1,
    locale,
    builtAt: items?.builtAt || pets?.builtAt || null,
    items: Array.isArray(items?.items) ? items.items : [],
    pets: Array.isArray(pets?.pets) ? pets.pets : [],
  };
  cacheSet(rowsCache, locale, value);
  return value;
}

export async function loadDynamicItem(env, locale, kind, id) {
  const numeric = Number(id);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  const key = `${kind === 'pets' ? 'pet' : 'item'}:${locale}:${numeric}`;
  const cached = cacheGet(itemCache, key);
  if (cached) return cached;
  const stored = await r2GetJson(env.ITEMS, kind === 'pets'
    ? petKey(locale, numeric) : itemKey(locale, numeric));
  if (stored) cacheSet(itemCache, key, stored);
  return stored || null;
}

async function loadMarketBucket(env, bucket) {
  const cached = cacheGet(marketCache, bucket);
  if (cached) return cached;
  const value = await r2GetJson(env.ITEMS, marketKey(bucket));
  if (value) cacheSet(marketCache, bucket, value, 64);
  return value;
}

export async function dynamicPriceRows(env, itemId) {
  const numeric = Number(itemId);
  if (!Number.isFinite(numeric) || numeric <= 0) return [];
  const data = await loadMarketBucket(env, numeric % MARKET_BUCKETS);
  const byRealm = data?.prices?.[String(numeric)];
  if (!byRealm) return [];
  return Object.entries(byRealm)
    .map(([realmId, row]) => [Number(realmId), ...(row || [])])
    .filter((row) => Number.isFinite(row[0]) && row[0] > 0);
}

export async function dynamicVariantRows(env, itemId) {
  const numeric = Number(itemId);
  if (!Number.isFinite(numeric) || numeric <= 0) return [];
  const data = await loadMarketBucket(env, numeric % MARKET_BUCKETS);
  const byRealm = data?.variants?.[String(numeric)];
  if (!byRealm) return [];

  // Los precios por reino no guardan nivel, pero sí el mínimo y la cantidad.
  // Se usan como columnas de respaldo para que la ficha no muestre un nivel con
  // precio 0 cuando la variante solo existe en el índice dinámico.
  let min = 0;
  let quantity = 0;
  for (const row of Object.values(data?.prices?.[String(numeric)] || {})) {
    const value = Number(row?.[0]) || 0;
    if (value > 0 && (!min || value < min)) min = value;
    quantity += Number(row?.[3]) || 0;
  }

  const groups = new Map();
  for (const [realmId, rows] of Object.entries(byRealm)) {
    for (const row of rows || []) {
      const level = Number(row?.[0]);
      if (!Number.isFinite(level) || level <= 0) continue;
      const bonuses = (row?.[1] || []).map(Number)
        .filter((value) => Number.isFinite(value) && value > 0)
        .sort((a, b) => a - b);
      const key = `${level}|${bonuses.join(':')}`;
      let group = groups.get(key);
      if (!group) {
        group = { level, bonuses, count: 0, realms: new Set() };
        groups.set(key, group);
      }
      group.count += Number(row?.[2]) || 0;
      group.realms.add(Number(realmId));
    }
  }
  return [...groups.values()]
    .sort((a, b) => a.level - b.level
      || a.bonuses.join(':').localeCompare(b.bonuses.join(':')))
    .map((group) => [group.level, group.bonuses, null, min, quantity,
      group.count, group.realms.size, null, null]);
}

function staticNamespace(env) {
  const region = ['us', 'eu', 'kr', 'tw'].includes(String(env.BLIZZARD_REGION || '').toLowerCase())
    ? String(env.BLIZZARD_REGION).toLowerCase() : 'us';
  return `static-${region}`;
}

function itemRecord(id, locale, data, iconUrl) {
  const name = localizedName(data.name, locale);
  if (!name) return null;
  const tooltip = extractTooltip(data, locale);
  const itemLevel = Number(data.level) || Number(tooltip?.itemLevel) || null;
  const rawClass = Number(data.item_class?.id);
  const classId = Number.isFinite(rawClass) ? rawClass : null;
  const rawSubclass = Number(data.item_subclass?.id);
  const subclassId = Number.isFinite(rawSubclass) ? rawSubclass : null;
  const inventoryType = data.inventory_type?.type || null;
  const quality = data.quality?.type || 'COMMON';
  const meta = {
    id,
    name,
    quality,
    icon: iconUrl,
    iconUrl,
    itemLevel,
    classId,
    subclassId,
    inventoryType,
    inventoryName: localizedName(data.inventory_type?.name, locale)
      || tooltip?.inventoryName || null,
    tooltip,
  };
  const row = [
    id, name, normalizeSearchText(name), quality, iconUrl,
    itemLevel || 0, classId ?? 0, subclassId ?? 0, inventoryType || '', '',
  ];
  return { meta, row };
}

function petRecord(id, locale, data) {
  const name = localizedName(data.name, locale);
  if (!name) return null;
  const icon = typeof data.icon === 'string'
    ? data.icon : (localizedName(data.icon, locale) || '');
  const type = localizedName(data.battle_pet_type?.name, locale) || '';
  const petTypeId = Number(data.battle_pet_type?.id) || 0;
  const meta = {
    id,
    name,
    icon,
    iconUrl: icon,
    description: localizedName(data.description, locale) || '',
    source: localizedName(data.source, locale) || '',
    type,
    petTypeId,
    creatureName: localizedName(data.creature?.name, locale) || '',
  };
  const row = [id, name, normalizeSearchText(name), icon, petTypeId, type, ''];
  return { meta, row };
}

async function appendDynamicRow(env, locale, kind, row) {
  const key = kind === 'pets' ? petRowsKey(locale) : itemRowsKey(locale);
  const field = kind === 'pets' ? 'pets' : 'items';
  const data = await r2GetJson(env.ITEMS, key)
    || { version: 1, locale, builtAt: null, [field]: [] };
  const list = Array.isArray(data[field]) ? data[field] : (data[field] = []);
  const index = list.findIndex((entry) => Number(entry?.[0]) === Number(row[0]));
  if (index >= 0) list[index] = row;
  else list.push(row);
  data.version = 1;
  data.locale = locale;
  data.builtAt = new Date().toISOString();
  await r2PutJson(env.ITEMS, key, data);
  rowsCache.delete(locale);
}

async function seedMarket(env, entry) {
  const id = Number(entry.id);
  if (!Number.isFinite(id) || id <= 0 || !entry.realmId) return;
  if (!Array.isArray(entry.price) && !(entry.variants || []).length) return;
  const bucket = id % MARKET_BUCKETS;
  const key = marketKey(bucket);
  const data = await r2GetJson(env.ITEMS, key) || { prices: {}, variants: {} };
  data.prices ||= {};
  data.variants ||= {};
  if (Array.isArray(entry.price)) {
    (data.prices[id] ||= {})[entry.realmId] = entry.price.slice(0, 5);
  }
  if ((entry.variants || []).length) {
    (data.variants[id] ||= {})[entry.realmId] = entry.variants;
  }
  data.builtAt = new Date().toISOString();
  await r2PutJson(env.ITEMS, key, data);
  marketCache.delete(bucket);
}

async function flushPendingMarketSeeds(env, indexer) {
  const pending = indexer.pendingMarketSeeds || [];
  if (!pending.length) return false;
  indexer.pendingMarketSeeds = [];
  const byBucket = new Map();
  for (const entry of pending) {
    const id = Number(entry.id);
    if (!Number.isFinite(id) || id <= 0 || !entry.realmId) continue;
    if (!Array.isArray(entry.price) && !(entry.variants || []).length) continue;
    const bucket = id % MARKET_BUCKETS;
    if (!byBucket.has(bucket)) byBucket.set(bucket, []);
    byBucket.get(bucket).push(entry);
  }
  for (const [bucket, entries] of byBucket) {
    const key = marketKey(bucket);
    const data = await r2GetJson(env.ITEMS, key) || { prices: {}, variants: {} };
    data.prices ||= {};
    data.variants ||= {};
    for (const entry of entries) {
      const id = Number(entry.id);
      if (Array.isArray(entry.price)) {
        (data.prices[id] ||= {})[entry.realmId] = entry.price.slice(0, 5);
      }
      if ((entry.variants || []).length) {
        (data.variants[id] ||= {})[entry.realmId] = entry.variants;
      }
    }
    data.builtAt = new Date().toISOString();
    await r2PutJson(env.ITEMS, key, data);
    marketCache.delete(bucket);
  }
  return true;
}

function removeQueueEntry(state, entry) {
  const key = queueId(entry);
  state.queue = (state.queue || []).filter((value) => queueId(value) !== key);
}

function markFailure(state, entry, error) {
  const message = String(error?.message || error || 'Error');
  const status = Number(error?.status);
  // 404/410 = el objeto/mascota ya no existe en la API de Blizzard: no tiene
  // sentido reintentar ni dejar la cola atascada.
  if (status === 404 || status === 410) {
    removeQueueEntry(state, entry);
    state.skipped = [...(state.skipped || []), {
      kind: entry.kind,
      id: entry.id,
      status,
      error: message,
      skippedAt: new Date().toISOString(),
    }].slice(-200);
    return true;
  }
  entry.attempts = Number(entry.attempts || 0) + 1;
  entry.lastError = message;
  if (entry.attempts < MAX_FAILURES) return false;
  removeQueueEntry(state, entry);
  state.failed = [...(state.failed || []), {
    kind: entry.kind,
    id: entry.id,
    error: entry.lastError,
    failedAt: new Date().toISOString(),
  }].slice(-100);
  return true;
}

async function completeItem(env, indexer, entry) {
  const id = Number(entry.id);
  if (indexer.known) {
    knownAdd(indexer.known, id);
    await saveKnownItems(env, indexer.known);
  }
  removeQueueEntry(indexer.state, entry);
  indexer.queueIds.delete(queueId(entry));
  indexer.pendingMarketSeeds.push({
    id,
    realmId: entry.realmId,
    price: entry.price,
    variants: entry.variants,
  });
  indexer.state.indexedItems = Number(indexer.state.indexedItems || 0) + 1;
  indexer.state.lastItemAt = new Date().toISOString();
  indexer.state.lastError = null;
  indexer.dirty = true;
}

async function completePet(env, indexer, entry) {
  const id = Number(entry.id);
  if (indexer.knownPets) {
    indexer.knownPets.add(id);
    await saveKnownPets(env, indexer.knownPets);
  }
  removeQueueEntry(indexer.state, entry);
  indexer.queueIds.delete(queueId(entry));
  indexer.state.indexedPets = Number(indexer.state.indexedPets || 0) + 1;
  indexer.state.lastPetAt = new Date().toISOString();
  indexer.state.lastError = null;
  indexer.dirty = true;
}

function advance(entry) {
  entry.localeIndex = Number(entry.localeIndex || 0) + 1;
  return entry.localeIndex >= PROCESS_LOCALES.length;
}

async function stepItem(env, indexer, entry) {
  const id = Number(entry.id);
  const locale = PROCESS_LOCALES[Number(entry.localeIndex || 0)] || 'en_US';
  const namespace = staticNamespace(env);

  if (locale === 'en_US' && !entry.icon) {
    const media = await apiGet(env, `/data/wow/media/item/${id}`, {
      namespace, locale: 'en_US',
    }).catch(() => null);
    entry.icon = (media?.assets || []).find((asset) => asset.key === 'icon')?.value || '';
  }

  let data = null;
  try {
    data = await apiGet(env, `/data/wow/item/${id}`, { namespace, locale });
  } catch (error) {
    if (locale === 'en_US') throw error;
    if (advance(entry)) await completeItem(env, indexer, entry);
    else indexer.dirty = true;
    return;
  }

  const record = itemRecord(id, locale, data,
    entry.icon || (typeof data?.icon === 'string' ? data.icon : ''));
  if (!record) {
    if (locale === 'en_US') throw new Error('Blizzard no devolvió nombre en_US');
    if (advance(entry)) await completeItem(env, indexer, entry);
    else indexer.dirty = true;
    return;
  }

  await r2PutJson(env.ITEMS, itemKey(locale, id), record.meta);
  await appendDynamicRow(env, locale, 'items', record.row);
  if (advance(entry)) {
    await completeItem(env, indexer, entry);
  } else {
    indexer.state.lastError = null;
    indexer.dirty = true;
  }
}

async function stepPet(env, indexer, entry) {
  const id = Number(entry.id);
  const locale = PROCESS_LOCALES[Number(entry.localeIndex || 0)] || 'en_US';
  let data = null;
  try {
    data = await apiGet(env, `/data/wow/pet/${id}`, {
      namespace: staticNamespace(env), locale,
    });
  } catch (error) {
    if (locale === 'en_US') throw error;
    if (advance(entry)) await completePet(env, indexer, entry);
    else indexer.dirty = true;
    return;
  }

  const record = petRecord(id, locale, data);
  if (!record) {
    if (locale === 'en_US') throw new Error('Blizzard no devolvió nombre en_US');
    if (advance(entry)) await completePet(env, indexer, entry);
    else indexer.dirty = true;
    return;
  }

  await r2PutJson(env.ITEMS, petKey(locale, id), record.meta);
  await appendDynamicRow(env, locale, 'pets', record.row);
  if (advance(entry)) {
    await completePet(env, indexer, entry);
  } else {
    indexer.state.lastError = null;
    indexer.dirty = true;
  }
}

// Avanza una sola entrada por invocación. Cuando hay objetos y mascotas a la
// vez se alternan para que un parche con muchos objetos no deje las mascotas
// sin índice durante horas.
export async function processDynamicIndex(env, indexer) {
  if (!await hasCredentials(env)) return;
  const state = indexer.state;
  if (!state.queue?.length || !indexer.seeded) return;

  const hasItems = state.queue.some((entry) => entry.kind === 'item');
  const hasPets = state.queue.some((entry) => entry.kind === 'pet');
  let kind = null;
  if (hasItems && hasPets) {
    kind = state.turn === 'pet' ? 'pet' : 'item';
    state.turn = kind === 'item' ? 'pet' : 'item';
  } else if (hasItems) kind = 'item';
  else if (hasPets) kind = 'pet';
  if (!kind) return;

  const entry = state.queue.find((value) => value.kind === kind);
  if (!entry) return;
  try {
    if (entry.kind === 'pet') await stepPet(env, indexer, entry);
    else await stepItem(env, indexer, entry);
  } catch (error) {
    const dropped = markFailure(state, entry, error);
    state.lastError = `${entry.kind}:${entry.id}: ${error?.message || String(error)}`;
    indexer.dirty = true;
    if (dropped) indexer.queueIds.delete(queueId(entry));
  }
}
