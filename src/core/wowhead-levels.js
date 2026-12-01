// El tooltip público de Wowhead calcula el item level real de una combinación
// de bonus IDs cuando NO se le pasa `ilvl` (con `ilvl` solo fuerza ese valor).
// Es la fuente permitida que sustituye al estado del reino para las variantes
// modernas. Los objetos legacy se resuelven aparte con wago.tools + el
// modificador de tipo 9 de la subasta (ver item-levels.js).
// El mismo tooltip indica si la variante liga al recogerla o al equiparla: la
// ficha base de Blizzard no aplica los bonus IDs que convierten un objeto BoP
// en BoE (por ejemplo el cinturón Slitherscale Girdle de la raid actual).
//
// La caché en disco del original se sustituye por KV/R2:
//
//   import { configureWowhead } from './wowhead-levels.js';
//   // en worker.js / fetch(request, env, ctx):
//   configureWowhead(env);
//
// Se busca, en orden, `env.WOWHEAD_CACHE` (KV), `env.LEVEL_CACHE` (KV),
// `env.STATE` (KV), `env.ITEMS` (R2) y `env.SNAPSHOTS` (R2). Si no hay ningún
// binding válido la caché persistente se desactiva y todo sigue funcionando
// solo en memoria, sin lanzar. Los sync `getCachedLevel`/`getCachedBinding`
// siguen leyendo únicamente la memoria del isolate: KV/R2 son asíncronos, por
// eso `fetchLevel` hidrata la memoria desde el binding antes de ir a la red.

const ENDPOINT = 'https://nether.wowhead.com/tooltip/item';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 5 * 60 * 1000;
const MAX_CONCURRENCY = 8;
// El asset combinado `wowhead-cache.json` contiene las entradas generadas
// localmente por el pipeline (más de 70.000). El límite anterior descartaba la
// mayoría al hidratarlo, por lo que el cron no podía resolver niveles sin PC.
const MAX_ENTRIES = 100_000;

const memory = new Map();
const inflight = new Map();
let active = 0;
const waiting = [];

let store = null;
let storeKind = 'kv';

function acquireSlot() {
  if (active < MAX_CONCURRENCY) {
    active += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function releaseSlot() {
  const next = waiting.shift();
  if (next) next();
  else active -= 1;
}

function bonusKey(bonusIds) {
  return [...new Set((Array.isArray(bonusIds) ? bonusIds : [])
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0))]
    .sort((a, b) => a - b).join(':');
}

function levelKey(itemId, bonusIds) {
  return `${itemId}|${bonusKey(bonusIds)}`;
}

function parseLevel(html) {
  const match = String(html || '').match(/<!--ilvl-->\s*(\d{1,4})/);
  if (!match) return null;
  const level = Number(match[1]);
  return Number.isFinite(level) && level > 0 ? level : null;
}

function parseBinding(html) {
  const text = String(html || '');
  if (/Binds when equipped/i.test(text)) return 'EQUIPPED';
  if (/Binds when picked up/i.test(text)) return 'PICKUP';
  return null;
}

// Inyección de bindings. No lanza aunque no haya nada configurado.
function configureWowhead(env) {
  store = null;
  storeKind = 'kv';
  if (!env) return null;

  const candidates = [
    ['kv', env.WOWHEAD_CACHE],
    ['kv', env.LEVEL_CACHE],
    ['kv', env.STATE],
    ['r2', env.ITEMS],
    ['r2', env.SNAPSHOTS],
  ];
  for (const [kind, candidate] of candidates) {
    if (candidate && typeof candidate.get === 'function' && typeof candidate.put === 'function') {
      store = candidate;
      storeKind = kind;
      return candidate;
    }
  }
  return null;
}

function remember(key, level, binding) {
  const success = level !== null || binding !== null;
  memory.set(key, {
    level,
    binding,
    expiresAt: Date.now() + (success ? CACHE_TTL_MS : FAILURE_TTL_MS),
  });
  if (memory.size > MAX_ENTRIES) {
    for (const oldKey of memory.keys()) {
      memory.delete(oldKey);
      if (memory.size <= MAX_ENTRIES) break;
    }
  }
}

// Hidrata la memoria desde un asset/R2 ya parseado. Se usa en el cron para
// cargar de una sola lectura la caché completa generada por el pipeline local.
function wowheadCacheSize() {
  return memory.size;
}

function primeWowheadCache(entries) {
  if (!entries || typeof entries !== 'object') return 0;
  const expiresAt = Date.now() + CACHE_TTL_MS;
  let added = 0;
  for (const [key, value] of Object.entries(entries)) {
    if (!value || typeof value !== 'object') continue;
    const level = Number.isFinite(Number(value.level)) && Number(value.level) > 0
      ? Number(value.level) : null;
    const binding = value.binding === 'EQUIPPED' || value.binding === 'PICKUP'
      ? value.binding : null;
    if (level === null && binding === null) continue;
    // Las entradas locales no tienen `expiresAt`; se fuerzan a caducar lejos
    // para que el resolvedor síncrono las considere válidas.
    memory.set(key, { level, binding, expiresAt });
    added += 1;
  }
  return added;
}

function cachedEntry(entry) {
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt) return undefined;
  return entry;
}

// Equivalente al antiguo loadFromDisk(). Solo se escriben entradas correctas,
// con `expiresAt` embebido para que funcione igual en KV y en R2.
async function loadFromStore(key) {
  const binding = store;
  if (!binding) return undefined;
  try {
    const raw = await binding.get(key);
    if (raw === null || raw === undefined) return undefined;

    let parsed;
    if (typeof raw === 'string') parsed = JSON.parse(raw);
    else if (typeof raw?.json === 'function') parsed = await raw.json();
    else if (typeof raw === 'object') parsed = raw;
    if (!parsed || typeof parsed !== 'object') return undefined;

    const expiresAt = Number(parsed.expiresAt);
    if (Number.isFinite(expiresAt) && Date.now() >= expiresAt) return undefined;

    return {
      level: Number.isFinite(parsed.level) && parsed.level > 0 ? parsed.level : null,
      // Las cachés antiguas solo tenían `level`; `binding` queda undefined
      // para que se detecten como incompletas y se refresquen.
      binding: Object.prototype.hasOwnProperty.call(parsed, 'binding') ? parsed.binding : undefined,
    };
  } catch {
    return undefined;
  }
}

async function saveToStore(key, level, binding, expiresAt) {
  if (!store) return;
  try {
    const payload = { level, expiresAt };
    // `undefined` no sobrevive a JSON.stringify: se omite a propósito para
    // distinguirlo de `null` al volver a leer la entrada.
    if (binding !== undefined) payload.binding = binding;

    const options = storeKind === 'kv'
      ? { expirationTtl: Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000)) }
      : { customMetadata: { expiresAt: String(expiresAt) } };
    await store.put(key, JSON.stringify(payload), options);
  } catch {
    // La caché persistente es opcional.
  }
}

// Hidrata la memoria del isolate desde KV/R2. Devuelve undefined si no hay
// entrada válida o no hay binding.
async function hydrateCached(key) {
  const current = cachedEntry(memory.get(key));
  if (current) return current;
  const stored = await loadFromStore(key);
  if (stored === undefined) return undefined;
  remember(key, stored.level, stored.binding);
  return cachedEntry(memory.get(key));
}

// Solo consulta la caché en memoria: lo usa el resolvedor síncrono de filas.
function hasCachedLevel(itemId, bonusIds) {
  const entry = cachedEntry(memory.get(levelKey(itemId, bonusIds)));
  return Boolean(entry && entry.level !== undefined);
}

// Igual que hasCachedLevel, pero exige también la ligadura. Las entradas
// guardadas antes de añadir ese campo se vuelven a pedir una sola vez.
function hasCachedTooltip(itemId, bonusIds) {
  const entry = cachedEntry(memory.get(levelKey(itemId, bonusIds)));
  return Boolean(entry && entry.binding !== undefined);
}

function getCachedLevel(itemId, bonusIds) {
  const entry = cachedEntry(memory.get(levelKey(itemId, bonusIds)));
  return entry ? entry.level || null : null;
}

function getCachedBinding(itemId, bonusIds) {
  const entry = cachedEntry(memory.get(levelKey(itemId, bonusIds)));
  return entry ? entry.binding ?? null : null;
}

// Variantes async: hidratan desde KV/R2 antes de responder.
async function getCachedLevelAsync(itemId, bonusIds) {
  const entry = await hydrateCached(levelKey(itemId, bonusIds));
  return entry ? entry.level || null : null;
}

async function getCachedBindingAsync(itemId, bonusIds) {
  const entry = await hydrateCached(levelKey(itemId, bonusIds));
  return entry ? entry.binding ?? null : null;
}

async function fetchLevel(itemId, bonusIds) {
  const id = Number(itemId);
  const bonus = bonusKey(bonusIds);
  if (!Number.isFinite(id) || id <= 0) return null;
  const key = levelKey(id, bonus ? bonus.split(':').map(Number) : []);
  const entry = cachedEntry(memory.get(key));
  if (entry) return entry.level || null;
  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    await acquireSlot();
    try {
      const stored = await loadFromStore(key);
      if (stored !== undefined) {
        remember(key, stored.level, stored.binding);
        if (stored.level || stored.binding) return stored.level || null;
      }

      const url = `${ENDPOINT}/${encodeURIComponent(id)}?dataEnv=1&locale=0`
        + (bonus ? `&bonus=${encodeURIComponent(bonus)}` : '');
      const response = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EtherealConsortium/1.0)' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Wowhead devolvió ${response.status}`);
      const data = await response.json();
      const level = parseLevel(data.tooltip);
      const binding = parseBinding(data.tooltip);
      remember(key, level, binding);
      if (level || binding) {
        await saveToStore(key, level, binding, Date.now() + CACHE_TTL_MS);
      }
      return level;
    } catch {
      const previous = (await loadFromStore(key)) || {};
      remember(key, previous.level ?? null, null);
      return null;
    } finally {
      releaseSlot();
      inflight.delete(key);
    }
  })();

  inflight.set(key, task);
  return task;
}

// Resuelve de una vez todos los pares pendientes de un conjunto de variantes.
// Dedup por objeto+bonos y cupo de concurrencia para no lanzar miles de
// peticiones cuando se abre una categoría grande. Con `requireBinding` también
// se refrescan las cachés antiguas que solo guardaban el nivel.
async function prewarmPairs(pairs, cap = 150, requireBinding = false) {
  const unique = new Map();
  for (const pair of pairs) {
    const id = Number(pair?.itemId);
    const bonus = bonusKey(pair?.bonuses);
    if (!Number.isFinite(id) || id <= 0 || !bonus) continue;
    const key = `${id}|${bonus}`;
    if (!unique.has(key)) unique.set(key, { itemId: id, bonuses: bonus.split(':').map(Number) });
  }
  const ready = requireBinding ? hasCachedTooltip : hasCachedLevel;
  const pending = [...unique.values()]
    .filter(({ itemId, bonuses }) => !ready(itemId, bonuses))
    .slice(0, cap);
  await Promise.all(pending.map(({ itemId, bonuses }) => fetchLevel(itemId, bonuses)));
  return pending.length;
}

function invalidate() {
  memory.clear();
}

// Alias públicos usados por otros puertos / por server.js.
const getCached = getCachedLevel;
const prewarm = prewarmPairs;

export {
  configureWowhead,
  primeWowheadCache,
  wowheadCacheSize,
  getCached,
  getCachedLevel,
  getCachedLevelAsync,
  getCachedBinding,
  getCachedBindingAsync,
  fetchLevel,
  prewarm,
  prewarmPairs,
  hasCachedLevel,
  hasCachedTooltip,
  bonusKey,
  levelKey,
  invalidate,
};
