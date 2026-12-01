// Genera searchindex/localize/name/cat para los 8 idiomas que no tenían
// metadatos locales. Usa /data/wow/search/item: una sola respuesta trae los
// nombres de los 11 locales, así que la consulta se hace en el índice en_US
// solo como clave de partición; el nombre guardado es siempre el del locale
// destino. Nunca se copia un nombre de otro idioma al índice de un locale.
//
// Ejecutar una sola vez con las credenciales locales del proyecto original.
// No imprime credenciales ni tokens.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  NAME_BUCKETS, bucketOf, chooseRowKey, ngramsOfToken, normalizeSearchText as normalize,
} from '../src/core/name-tokens.js';

const SRC_ROOT = path.resolve('..', 'EC');
const TMP = path.join(os.tmpdir(), 'opencode');
const META_DIR = path.join(TMP, 'item-metadata-cache');
const SNAP_DIR = path.join(TMP, 'auction-snapshot-cache');
const DATA_DIR = path.resolve('web', 'data');
const MISSING = ['fr_FR', 'de_DE', 'it_IT', 'pt_BR', 'ru_RU', 'ko_KR', 'zh_CN', 'zh_TW'];
const BUCKETS = 64;
const CONCURRENCY = 8;
const CACHE_FILE = path.join(TMP, 'all-locales-items.json');

function loadEnv() {
  const env = {};
  for (const line of fs.readFileSync(path.join(SRC_ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

const envFile = loadEnv();
const region = ['us', 'eu', 'kr', 'tw'].includes(envFile.BLIZZARD_REGION)
  ? envFile.BLIZZARD_REGION : 'eu';
const apiBase = `https://${region}.api.blizzard.com`;
const auth = Buffer.from(`${envFile.BLIZZARD_CLIENT_ID}:${envFile.BLIZZARD_CLIENT_SECRET}`).toString('base64');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getToken() {
  const response = await fetch('https://oauth.battle.net/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error(`OAuth ${response.status}`);
  const data = await response.json();
  if (!data.access_token) throw new Error('Blizzard no devolvió token');
  return data.access_token;
}

const token = await getToken();
async function apiGet(pathname, params = {}) {
  const url = new URL(`${apiBase}${pathname}`);
  url.searchParams.set('namespace', `static-${region}`);
  url.searchParams.set('locale', 'en_US');
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(45000),
    });
    if (response.ok) return response.json();
    if (response.status === 429 && attempt < 6) {
      const retryAfter = Number(response.headers.get('retry-after'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 10000) : 800 * (attempt + 1));
      continue;
    }
    throw new Error(`Blizzard ${response.status} ${pathname}`);
  }
}

// Solo se publican objetos con subastas reales; así se mantiene el mismo
// criterio del índice original y se limita el tamaño de los assets.
const auctionIds = new Set();
for (const name of fs.readdirSync(SNAP_DIR).filter((file) => file.endsWith('.json'))) {
  const raw = JSON.parse(fs.readFileSync(path.join(SNAP_DIR, name), 'utf8'));
  for (const row of raw.items || []) {
    const id = Number(row?.[0] ?? row?.id);
    if (Number.isFinite(id) && id > 0) auctionIds.add(id);
  }
}
console.log(`objetos con subastas: ${auctionIds.size}`);

const classification = JSON.parse(fs.readFileSync(
  path.resolve('web', 'data', 'item-classification.json'), 'utf8'));
const classes = new Map();
for (const [id, raw] of Object.entries(classification.items || {})) {
  const parts = String(raw).split(',').map(Number);
  classes.set(Number(id), { bonding: parts[4], iconId: parts[5] || 0 });
}
function iconUrl(id, mediaId) {
  const iconId = classes.get(id)?.iconId || 0;
  if (iconId > 0) return `https://render.worldofwarcraft.com/us/icons/56/${iconId}.jpg`;
  if (mediaId > 0) return `https://render.worldofwarcraft.com/us/icons/56/${mediaId}.jpg`;
  return '';
}

const enIndex = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'searchindex_en_US.json'), 'utf8'));
const words = new Set();
for (const row of enIndex.items || []) {
  for (const word of normalize(row[1]).split(/[^a-z0-9]+/)) {
    if (word.length >= 2) words.add(word);
  }
}
console.log(`palabras a consultar: ${words.size}`);

let found = new Map();
let next = 0;
let done = 0;
async function worker() {
  while (next < words.size) {
    const word = [...words][next++];
    try {
      const first = await apiGet('/data/wow/search/item', {
        orderby: 'id', _page: '1', _pageSize: '500', 'name.en_US': word,
      });
      const pages = Math.min(Number(first.pageCount) || 1, 2);
      for (let page = 1; page <= pages; page += 1) {
        const data = page === 1 ? first : await apiGet('/data/wow/search/item', {
          orderby: 'id', _page: String(page), _pageSize: '500', 'name.en_US': word,
        });
        for (const entry of data.results || []) {
          const row = entry.data || {};
          const id = Number(row.id);
          if (Number.isFinite(id) && id > 0) found.set(id, row);
        }
      }
    } catch (error) {
      console.log(`aviso: ${word}: ${error.message}`);
    }
    done += 1;
    if (done % 500 === 0) console.log(`progreso: ${done}/${words.size}, objetos=${found.size}`);
  }
}
if (fs.existsSync(CACHE_FILE)) {
  found = new Map(JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')));
  console.log(`objetos recuperados de caché: ${found.size}`);
} else {
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  // Las primeras 1000 filas sin filtro cubren nombres sin tokens útiles.
  for (let page = 1; page <= 2; page += 1) {
    const data = await apiGet('/data/wow/search/item', {
      orderby: 'id', _page: String(page), _pageSize: '500',
    });
    for (const entry of data.results || []) {
      const row = entry.data || {};
      const id = Number(row.id);
      if (Number.isFinite(id) && id > 0) found.set(id, row);
    }
  }
  fs.writeFileSync(CACHE_FILE, JSON.stringify([...found]));
  console.log(`objetos obtenidos: ${found.size}`);
}

const items = [];
for (const [id, row] of found) {
  if (!auctionIds.has(id) || id === 82800) continue;
  const info = classes.get(id);
  if (info?.bonding === 1 && !auctionIds.has(id)) continue;
  items.push({
    id,
    names: row.name || {},
    quality: row.quality?.type || 'COMMON',
    icon: iconUrl(id, Number(row.media?.id) || 0),
    level: Number(row.level) || 0,
    classId: Number(row.item_class?.id) || 0,
    subclassId: Number(row.item_subclass?.id) || 0,
    inventoryType: row.inventory_type?.type || null,
  });
}
console.log(`objetos publicables: ${items.length}`);

// Mascotas: el índice de cada idioma da el nombre local; el icono y el tipo se
// toman de las fichas cacheadas (el tipo se localiza con battle-pet-type).
const petIndexEn = JSON.parse(fs.readFileSync(path.join(META_DIR, 'petindex_en_US.json'), 'utf8'));
const petDetails = new Map();
for (const name of fs.readdirSync(META_DIR)) {
  const match = name.match(/^pet_en_US_(\d+)\.json$/);
  if (!match) continue;
  try {
    const value = JSON.parse(fs.readFileSync(path.join(META_DIR, name), 'utf8'));
    petDetails.set(Number(match[1]), value);
  } catch { /* ficha opcional */ }
}
const species = new Set();
for (const name of fs.readdirSync(SNAP_DIR).filter((file) => file.endsWith('.json'))) {
  const raw = JSON.parse(fs.readFileSync(path.join(SNAP_DIR, name), 'utf8'));
  for (const row of raw.pets || []) {
    const id = Number(row?.[1] ?? String(row?.[0] || '').split(':')[1]);
    if (Number.isFinite(id) && id > 0) species.add(id);
  }
}
console.log(`especies con subastas: ${species.size}`);

const petIds = [...species];
const pets = new Map();
for (const locale of MISSING) {
  // Blizzard no publica un índice de tipos de mascota, así que el nombre del
  // tipo se deja vacío en los idiomas sin ficha individual: nunca se copia el
  // inglés. El ID numérico del tipo sí se conserva desde la caché local.
  const index = await apiGet('/data/wow/pet/index', { locale });
  const names = new Map((index.pets || []).map((row) => [Number(row.id), row.name]));
  const rows = [];
  for (const id of petIds) {
    const name = names.get(id);
    if (!name) continue;
    const detail = petDetails.get(id) || {};
    const typeId = Number(detail.petTypeId) || 0;
    rows.push([
      id,
      name,
      normalize(name),
      detail.iconUrl || detail.icon || '',
      typeId,
      '',
      '',
    ]);
  }
  pets.set(locale, rows);
  console.log(`${locale}: ${rows.length} mascotas`);
}

let written = 0;
for (const locale of MISSING) {
  const rows = items
    .filter((item) => item.names[locale])
    .map((item) => [
      item.id,
      item.names[locale],
      normalize(item.names[locale]),
      item.quality,
      item.icon,
      item.level,
      item.classId,
      item.subclassId,
      item.inventoryType,
      '',
    ]);
  rows.sort((a, b) => a[0] - b[0]);
  fs.writeFileSync(path.join(DATA_DIR, `searchindex_${locale}.json`), JSON.stringify({
    version: 8, locale, builtAt: Date.now(), items: rows, pets: pets.get(locale) || [],
  }));

  const buckets = Array.from({ length: BUCKETS }, () => ({ items: {}, pets: {} }));
  for (const row of rows) {
    buckets[row[0] % BUCKETS].items[String(row[0])] = {
      id: row[0], name: row[1], icon: row[4], iconUrl: row[4], itemLevel: row[5] || null,
      quality: row[3], classId: row[6], subclassId: row[7], inventoryType: row[8],
    };
  }
  for (const row of pets.get(locale) || []) {
    buckets[row[0] % BUCKETS].pets[String(row[0])] = {
      id: row[0], petSpeciesId: row[0], name: row[1], icon: row[3], iconUrl: row[3], type: row[5],
    };
  }
  for (let bucket = 0; bucket < BUCKETS; bucket += 1) {
    fs.writeFileSync(path.join(DATA_DIR, `localize_${locale}_${bucket}.json`),
      JSON.stringify(buckets[bucket]));
    written += 1;
  }

  const nameDir = path.join(DATA_DIR, 'name', locale);
  const catDir = path.join(DATA_DIR, 'cat', locale);
  fs.rmSync(nameDir, { recursive: true, force: true });
  fs.mkdirSync(nameDir, { recursive: true });
  fs.mkdirSync(catDir, { recursive: true });
  const nameRows = [
    ...rows.map((row) => ({ row, kind: 'items' })),
    ...(pets.get(locale) || []).map((row) => ({ row, kind: 'pets' })),
  ];
  const frequency = new Map();
  const keysPerRow = [];
  for (const { row } of nameRows) {
    const keys = new Set();
    for (const token of normalize(row[2] || row[1]).split(/\s+/).filter(Boolean)) {
      for (const key of ngramsOfToken(token)) keys.add(key);
    }
    keysPerRow.push(keys);
    for (const key of keys) frequency.set(key, (frequency.get(key) || 0) + 1);
  }
  const nameChunks = Array.from({ length: NAME_BUCKETS }, () => ({ items: [], pets: [] }));
  for (let index = 0; index < nameRows.length; index += 1) {
    const key = chooseRowKey(keysPerRow[index], frequency);
    if (!key) continue;
    const { row, kind } = nameRows[index];
    nameChunks[bucketOf(key)][kind].push(row);
  }
  fs.writeFileSync(path.join(nameDir, '_freq.json'),
    JSON.stringify(Object.fromEntries(frequency)));
  written += 1;
  for (let bucket = 0; bucket < nameChunks.length; bucket += 1) {
    fs.writeFileSync(path.join(nameDir, `${String(bucket).padStart(3, '0')}.json`),
      JSON.stringify(nameChunks[bucket]));
    written += 1;
  }
  const catChunks = new Map();
  for (const row of rows) {
    const key = `${row[6]}__${row[7] ?? ''}`;
    if (!catChunks.has(key)) catChunks.set(key, { items: [], pets: [] });
    catChunks.get(key).items.push(row);
  }
  if (!catChunks.has('17__')) catChunks.set('17__', { items: [], pets: [] });
  for (const row of pets.get(locale) || []) catChunks.get('17__').pets.push(row);
  for (const [key, value] of catChunks) {
    fs.writeFileSync(path.join(catDir, `${key}.json`), JSON.stringify(value));
    written += 1;
  }
  console.log(`${locale}: ${rows.length} objetos, ${nameChunks.length} cubos de nombre, ${frequency.size} claves, ${catChunks.size} categorías`);
}
console.log(`generados ${written} archivos para ${MISSING.length} locales`);
