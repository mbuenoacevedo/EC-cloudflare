// Refresco completo de precios/objetos sin depender del cron del Worker.
//
// GitHub Actions ejecuta este script cada 30 minutos. Reutiliza TAL CUAL la
// lógica del cron del Worker (`src/cron.js`, `src/commodities.js`,
// `src/pet-index.js`, `src/dynamic-index.js`), pero le entrega un `env`
// equivalente montado sobre la API REST de Cloudflare:
//
//   env.ITEMS      -> bucket R2 ec-items
//   env.SNAPSHOTS  -> bucket R2 ec-snapshots
//   env.STATE      -> KV STATE
//   env.ASSETS     -> web/data/ (descargado del sitio desplegado si falta)
//
// Así el comportamiento es idéntico al cron anterior (mismos formatos,
// mismos overlays `liveprice_*`/`livevar_*`/`livepets_*`, mismos índices
// `petcross_*` y `dyn:*`) y desaparece el problema de CPU del plan Free.
//
// Variables de entorno:
//
//   BLIZZARD_CLIENT_ID, BLIZZARD_CLIENT_SECRET   (obligatorias)
//   CLOUDFLARE_API_TOKEN                         (R2 + KV: Edit)
//   CLOUDFLARE_ACCOUNT_ID                        (opcional; por defecto la cuenta EC)
//   CLOUDFLARE_KV_NAMESPACE_ID                   (opcional)
//   EC_ASSETS_URL                                (origen de los assets estáticos)
//   CRON_BATCH                                   (reinos por vuelta; por defecto todos)
//   EC_DRY_RUN=1                                 (lee y calcula, pero no escribe)
//   EC_USE_WRANGLER_TOKEN=1                      (solo local: usa el token de Wrangler)
//
// Uso local:
//   $env:EC_USE_WRANGLER_TOKEN='1'; $env:EC_DRY_RUN='1'; node scripts/actions-refresh.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setCoreEnv } from '../src/core/env.js';
import { initializeCore } from '../src/core/index.js';
import { configureWowhead, primeWowheadCache, wowheadCacheSize } from '../src/core/wowhead-levels.js';
import { ensureRealmIds, handleCron } from '../src/cron.js';
import { handleCommodities } from '../src/commodities.js';
import { handlePetIndex } from '../src/pet-index.js';
import { finishCronIndexer, prepareCronIndexer, processDynamicIndex } from '../src/dynamic-index.js';
import { r2GetJson, r2PutJson } from '../src/storage.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.resolve(process.env.EC_ASSETS_DIR || path.join(ROOT, 'web'));
const DRY = process.env.EC_DRY_RUN === '1';

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || '11ad8eb7d7df5b8bde8563d5354ea918';
const KV_NAMESPACE = process.env.CLOUDFLARE_KV_NAMESPACE_ID || '7986d5b9741440deaefc059bf49d5bdc';
const CF_API = 'https://api.cloudflare.com/client/v4';
const ASSETS_URL = (process.env.EC_ASSETS_URL
  || 'https://ec-cloudflare.m-buenoacevedo.workers.dev').replace(/\/+$/, '');
const WOWHEAD_CHUNKS = 12;
const REQUEST_TIMEOUT = 300_000;

const WARMUP_STATE = 'warmup:state.json';
const COMMODITIES_STATE = 'commodities:state.json';
const PETINDEX_STATE = 'petindex:state.json';

// ---------------------------------------------------------------------------
// Credenciales
// ---------------------------------------------------------------------------

function wranglerToken() {
  const candidates = [
    path.join(process.env.APPDATA || '', 'xdg.config', '.wrangler', 'config', 'default.toml'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml'),
    path.join(os.homedir(), '.wrangler', 'config', 'default.toml'),
  ];
  for (const file of candidates) {
    try {
      const match = fs.readFileSync(file, 'utf8').match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m);
      if (match) return match[1];
    } catch { /* siguiente ruta */ }
  }
  return null;
}

// Solo para ejecuciones locales: carga credenciales desde un .env sin
// imprimirlas. En GitHub Actions se usan los secrets del repositorio.
function loadEnvFile() {
  const file = process.env.EC_ENV_FILE;
  if (!file) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]]) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}

function resolveToken() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  if (process.env.EC_USE_WRANGLER_TOKEN === '1') {
    const token = wranglerToken();
    if (token) return token;
  }
  throw new Error('Falta CLOUDFLARE_API_TOKEN (R2 y KV: Edit).');
}

loadEnvFile();
const TOKEN = resolveToken();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// La API REST puede devolver 429/5xx de forma transitoria. Reintenta con
// retroceso exponencial y respeta `Retry-After`.
async function cfFetch(url, init = {}, attempts = 5) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          ...(init.headers || {}),
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT),
      });
      if (response.ok || response.status === 404) return response;
      if (response.status === 429 || response.status >= 500) {
        const wait = Number(response.headers.get('retry-after')) * 1000
          || 800 * (attempt + 1);
        lastError = new Error(`HTTP ${response.status}`);
        await sleep(wait);
        continue;
      }
      const detail = (await response.text()).slice(0, 300);
      throw new Error(`HTTP ${response.status}: ${detail}`);
    } catch (error) {
      lastError = error;
      if (/^HTTP 4\d\d/.test(error.message || '')) throw error;
      await sleep(800 * (attempt + 1));
    }
  }
  throw lastError || new Error('API de Cloudflare sin respuesta');
}

// ---------------------------------------------------------------------------
// Bindings equivalentes a R2 / KV / ASSETS
// ---------------------------------------------------------------------------

function bodyBuffer(value) {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError(`Tipo de cuerpo no soportado: ${typeof value}`);
}

function r2Object(bytes, range) {
  const slice = range
    ? bytes.subarray(range.offset, range.offset + range.length)
    : bytes;
  return {
    async json() { return JSON.parse(slice.toString('utf8')); },
    async text() { return slice.toString('utf8'); },
    async arrayBuffer() {
      return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
    },
    get body() { return slice; },
    get size() { return slice.byteLength; },
  };
}

function createR2(bucket) {
  const base = `${CF_API}/accounts/${ACCOUNT_ID}/r2/buckets/${encodeURIComponent(bucket)}/objects`;
  // El endpoint REST ignora `Range` y devuelve el objeto completo. Se cachea
  // el cuerpo de las lecturas por rango (commodities trocea el mismo JSON
  // crudo ~18 veces) para no descargar 17 MB en cada trozo.
  const rangeCache = new Map();

  return {
    async get(key, options = {}) {
      const range = options?.range || null;
      if (range && rangeCache.has(key)) return r2Object(rangeCache.get(key), range);

      const response = await cfFetch(`${base}/${encodeURIComponent(key)}`);
      if (response.status === 404) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (range) {
        if (rangeCache.size >= 4) rangeCache.clear();
        rangeCache.set(key, bytes);
      }
      return r2Object(bytes, range);
    },

    async put(key, value, options = {}) {
      if (DRY) return;
      const contentType = options?.httpMetadata?.contentType
        || 'application/octet-stream';
      const response = await cfFetch(`${base}/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        body: bodyBuffer(value),
      });
      if (!response.ok) throw new Error(`R2 PUT ${bucket}/${key}: HTTP ${response.status}`);
    },

    async delete(keys) {
      if (DRY) return;
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        const response = await cfFetch(`${base}/${encodeURIComponent(key)}`, {
          method: 'DELETE',
        });
        if (!response.ok && response.status !== 404) {
          throw new Error(`R2 DELETE ${bucket}/${key}: HTTP ${response.status}`);
        }
      }
    },
  };
}

function createKv() {
  const base = `${CF_API}/accounts/${ACCOUNT_ID}/storage/kv/namespaces/${KV_NAMESPACE}/values`;
  return {
    async get(key) {
      const response = await cfFetch(`${base}/${encodeURIComponent(key)}`);
      if (response.status === 404) return null;
      return response.text();
    },
    async put(key, value, options = {}) {
      if (DRY) return;
      const url = new URL(`${base}/${encodeURIComponent(key)}`);
      if (options?.expirationTtl) {
        url.searchParams.set('expiration_ttl', String(options.expirationTtl));
      }
      const response = await cfFetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/plain' },
        body: typeof value === 'string' ? value : JSON.stringify(value),
      });
      if (!response.ok) throw new Error(`KV PUT ${key}: HTTP ${response.status}`);
    },
  };
}

function createAssets() {
  return {
    async fetch(input) {
      const raw = typeof input === 'string' ? input : String(input?.url || input);
      let pathname;
      try {
        pathname = new URL(raw, 'https://assets.local').pathname;
      } catch {
        return new Response('bad request', { status: 400 });
      }
      const relative = decodeURIComponent(pathname).replace(/^\/+/, '');
      const file = path.resolve(DATA_DIR, relative);
      const allowed = path.resolve(DATA_DIR, 'data');
      if (!file.startsWith(allowed + path.sep) && file !== allowed) {
        return new Response('not found', { status: 404 });
      }
      try {
        const buffer = await fs.promises.readFile(file);
        return new Response(buffer, {
          status: 200,
          headers: {
            'content-type': file.endsWith('.json')
              ? 'application/json; charset=utf-8' : 'application/octet-stream',
          },
        });
      } catch {
        return new Response('not found', { status: 404 });
      }
    },
  };
}

function createEnv() {
  return {
    BLIZZARD_REGION: process.env.BLIZZARD_REGION || 'us',
    BLIZZARD_LOCALE: process.env.BLIZZARD_LOCALE || 'es_ES',
    BLIZZARD_CLIENT_ID: process.env.BLIZZARD_CLIENT_ID || '',
    BLIZZARD_CLIENT_SECRET: process.env.BLIZZARD_CLIENT_SECRET || '',
    CRON_BATCH: process.env.CRON_BATCH || '3',
    ITEMS: createR2('ec-items'),
    SNAPSHOTS: createR2('ec-snapshots'),
    STATE: createKv(),
    ASSETS: createAssets(),
  };
}

// ---------------------------------------------------------------------------
// Assets estáticos (el checkout no los incluye: son generados)
// ---------------------------------------------------------------------------

const REQUIRED_ASSETS = [
  'data/dyn-known.json',
  'data/fallback-levels.json',
  'data/level-data.json',
  'data/item-classification.json',
  ...Array.from({ length: WOWHEAD_CHUNKS }, (_, index) => `data/wowhead-cache_${index}.json`),
];

async function downloadAsset(relative) {
  const target = path.join(DATA_DIR, relative);
  if (fs.existsSync(target)) return false;
  const response = await fetch(`${ASSETS_URL}/${relative}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
  });
  if (!response.ok) throw new Error(`No se pudo descargar ${relative}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  await fs.promises.writeFile(temp, bytes);
  await fs.promises.rename(temp, target);
  return true;
}

async function ensureAssets() {
  let downloaded = 0;
  for (const relative of REQUIRED_ASSETS) {
    if (await downloadAsset(relative)) {
      downloaded += 1;
      console.log(`asset descargado: ${relative}`);
    }
  }
  if (downloaded) console.log(`assets descargados: ${downloaded}/${REQUIRED_ASSETS.length}`);
}

async function preloadWowhead(env) {
  configureWowhead(env);
  let loaded = 0;
  for (let index = 0; index < WOWHEAD_CHUNKS; index += 1) {
    const file = path.join(DATA_DIR, 'data', `wowhead-cache_${index}.json`);
    try {
      primeWowheadCache(JSON.parse(await fs.promises.readFile(file, 'utf8')));
      loaded += 1;
    } catch { /* fragmento ausente: se usa el respaldo */ }
  }
  console.log(`caché Wowhead: ${loaded}/${WOWHEAD_CHUNKS} fragmentos, ${wowheadCacheSize()} entradas`);
}

// ---------------------------------------------------------------------------
// Estado y bucles de trabajo
// ---------------------------------------------------------------------------

async function resetCursor(env) {
  const state = await r2GetJson(env.SNAPSHOTS, WARMUP_STATE) || {};
  const cursor = Number(state.cursor || 0);
  const cycleRefreshed = Number(state.cycleRefreshed || 0);
  if (cursor === 0 && cycleRefreshed === 0) return;
  await r2PutJson(env.SNAPSHOTS, WARMUP_STATE, { ...state, cursor: 0, cycleRefreshed: 0 });
  console.log(`cursor normalizado (antes ${cursor}, ciclo parcial ${cycleRefreshed})`);
}

async function drain(label, env, run, stateKey, maxSteps = 200) {
  let previous = null;
  for (let step = 0; step < maxSteps; step += 1) {
    const state = await r2GetJson(env.SNAPSHOTS, stateKey);
    if (!state || state.phase === 'idle') {
      console.log(`${label}: inactivo`);
      return;
    }
    const signature = JSON.stringify(state);
    if (signature === previous) {
      console.log(`${label}: sin progreso (${state.phase})${state.error ? ` — ${state.error}` : ''}`);
      return;
    }
    previous = signature;
    await run(env);
  }
  console.log(`${label}: límite de pasos alcanzado`);
}

async function drainDynamicIndex(env) {
  const indexer = await prepareCronIndexer(env);
  if (!indexer.seeded) {
    console.log('índice dinámico: patrones sin sembrar; se omite');
    return;
  }
  const queued = indexer.state.queue.length;
  if (!queued) {
    console.log('índice dinámico: cola vacía');
    await finishCronIndexer(env, indexer, []);
    return;
  }
  console.log(`índice dinámico: ${queued} entradas; procesando...`);
  let idle = 0;
  for (let step = 0; step < 3000 && indexer.state.queue.length; step += 1) {
    const before = indexer.state.queue.length;
    const stamp = `${indexer.state.lastItemAt}|${indexer.state.lastPetAt}`
      + `|${indexer.state.indexedItems}|${indexer.state.indexedPets}`;
    await processDynamicIndex(env, indexer);
    if ((step + 1) % 25 === 0) await finishCronIndexer(env, indexer, []);
    const after = indexer.state.queue.length;
    const next = `${indexer.state.lastItemAt}|${indexer.state.lastPetAt}`
      + `|${indexer.state.indexedItems}|${indexer.state.indexedPets}`;
    if (after === before && next === stamp) idle += 1;
    else idle = 0;
    if (idle > 40) {
      console.log(`índice dinámico: sin progreso${indexer.state.lastError
        ? ` — ${indexer.state.lastError}` : ''}`);
      break;
    }
  }
  await finishCronIndexer(env, indexer, []);
  console.log(`índice dinámico: quedan ${indexer.state.queue.length}; `
    + `objetos ${indexer.state.indexedItems}, mascotas ${indexer.state.indexedPets}`);
}

// ---------------------------------------------------------------------------
// Entrada
// ---------------------------------------------------------------------------

async function main() {
  const started = Date.now();
  if (DRY) console.log('MODO PRUEBA: no se escribirá en R2 ni KV');
  await ensureAssets();

  const env = createEnv();
  setCoreEnv(env);
  await initializeCore(env);
  await preloadWowhead(env);

  const realmIds = await ensureRealmIds(env);
  console.log(`reinos conectados: ${realmIds.length}`);
  env.CRON_BATCH = String(Math.max(1, Number(process.env.CRON_BATCH || realmIds.length)));

  if (!DRY) await resetCursor(env);

  console.log(`subastas: refrescando en lotes de ${env.CRON_BATCH}...`);
  await handleCron(env);
  const warmup = await r2GetJson(env.SNAPSHOTS, WARMUP_STATE);
  if (warmup) {
    console.log(`subastas: cursor ${warmup.cursor}, ciclo ${warmup.cycleRefreshed}`
      + `, último ${warmup.lastCycleAt || warmup.lastUpdatedAt || 'n/d'}`
      + `${warmup.error ? ` — error ${warmup.error}` : ''}`);
  }

  await drain('commodities', env, handleCommodities, COMMODITIES_STATE);
  await drain('índice de mascotas', env, handlePetIndex, PETINDEX_STATE);
  await drainDynamicIndex(env);

  console.log(`refresco completado en ${Math.round((Date.now() - started) / 1000)}s`);
}

main().catch((error) => {
  console.error(error?.stack || error?.message || error);
  process.exitCode = 1;
});
