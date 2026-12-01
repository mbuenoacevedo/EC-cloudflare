// Añade al índice de búsqueda los objetos que tienen precio en las subastas
// pero no aparecían en searchindex_<locale>.json. Usa solo nombres de Blizzard
// para el locale destino; nunca aplica fallback entre idiomas.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeSearchText as normalize } from '../src/core/name-tokens.js';

const SRC_ROOT = path.resolve('..', 'EC');
const TMP = path.join(os.tmpdir(), 'opencode');
const DATA_DIR = path.resolve('web', 'data');
const CACHE_FILE = path.join(TMP, 'all-locales-items.json');
const LOCALES = [
  'en_US', 'es_ES', 'es_MX', 'fr_FR', 'de_DE',
  'it_IT', 'pt_BR', 'ru_RU', 'ko_KR', 'zh_CN', 'zh_TW',
];
const BUCKETS = 512;
const CONCURRENCY = 8;

function loadEnv() {
  const env = {};
  for (const line of fs.readFileSync(path.join(SRC_ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
  return env;
}
const env = loadEnv();
const auth = Buffer.from(`${env.BLIZZARD_CLIENT_ID}:${env.BLIZZARD_CLIENT_SECRET}`).toString('base64');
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
  return (await response.json()).access_token;
}
const token = await getToken();

async function fetchItem(id, locale) {
  const url = `https://us.api.blizzard.com/data/wow/item/${id}?namespace=static-us&locale=${locale}`;
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(45000),
    });
    if (response.ok) return response.json();
    if (response.status === 429 && attempt < 5) {
      await sleep(Math.min(Number(response.headers.get('retry-after')) || 1, 10) * 1000);
      continue;
    }
    if (response.status === 404) return null;
    throw new Error(`Blizzard ${response.status} item ${id} ${locale}`);
  }
}

const priceIds = new Set();
const priceDir = path.join(TMP, 'refresh-price-index');
for (const name of fs.readdirSync(priceDir).filter((file) => /^itemprice_\d+\.json$/.test(file))) {
  const bucket = JSON.parse(fs.readFileSync(path.join(priceDir, name), 'utf8'));
  for (const key of Object.keys(bucket)) {
    const id = Number(key);
    if (Number.isFinite(id) && id > 0 && id !== 82800) priceIds.add(id);
  }
}
console.log(`objetos con precio: ${priceIds.size}`);

const cached = new Map(JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')));
const classification = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'item-classification.json'), 'utf8'));
const classes = new Map();
for (const [id, raw] of Object.entries(classification.items || {})) {
  const parts = String(raw).split(',').map(Number);
  classes.set(Number(id), { iconId: parts[5] || 0 });
}
// `media.id` es el ID del objeto, no el del archivo de icono: usarlo generaba
// URLs como /icons/56/106390.jpg que devuelven 404.
const itemIcons = new Map();
const iconDir = path.join(DATA_DIR, 'icons');
if (fs.existsSync(iconDir)) {
  for (const name of fs.readdirSync(iconDir).filter((file) => /^\d+\.json$/.test(file))) {
    const data = JSON.parse(fs.readFileSync(path.join(iconDir, name), 'utf8'));
    for (const [id, url] of Object.entries(data)) {
      if (typeof url === 'string' && url) itemIcons.set(Number(id), url);
    }
  }
}
function iconUrl(id) {
  if (itemIcons.has(id)) return itemIcons.get(id);
  const iconId = classes.get(id)?.iconId || 0;
  return iconId > 0 ? `https://render.worldofwarcraft.com/us/icons/56/${iconId}.jpg` : '';
}

const indices = new Map();
for (const locale of LOCALES) {
  indices.set(locale, JSON.parse(fs.readFileSync(path.join(DATA_DIR, `searchindex_${locale}.json`), 'utf8')));
}

const needed = new Map();
for (const locale of LOCALES) {
  const have = new Set((indices.get(locale).items || []).map((row) => Number(row[0])));
  const missing = [...priceIds].filter((id) => !have.has(id) && (!cached.has(id) || !cached.get(id).name?.[locale]));
  for (const id of missing) {
    if (!needed.has(id)) needed.set(id, new Set());
    needed.get(id).add(locale);
  }
}
console.log(`objetos a consultar en Blizzard: ${needed.size}`);

const fetched = new Map();
let next = 0;
let done = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (next < needed.size) {
    const id = [...needed.keys()][next++];
    fetched.set(id, new Map());
    for (const locale of needed.get(id)) {
      try {
        const row = await fetchItem(id, locale);
        if (row?.name) fetched.get(id).set(locale, row);
      } catch (error) {
        console.log(`aviso: item ${id} ${locale}: ${error.message}`);
      }
    }
    done += 1;
    if (done % 25 === 0) console.log(`progreso: ${done}/${needed.size}`);
  }
}));

let addedTotal = 0;
for (const locale of LOCALES) {
  const index = indices.get(locale);
  const rows = index.items || [];
  const have = new Set(rows.map((row) => Number(row[0])));
  let added = 0;
  for (const id of priceIds) {
    if (have.has(id)) continue;
    const row = cached.get(id) || fetched.get(id)?.get(locale);
    const name = row?.name?.[locale] || row?.name;
    if (!name || typeof name !== 'string') continue;
    rows.push([
      id,
      name,
      normalize(name),
      row.quality?.type || 'COMMON',
      iconUrl(id),
      Number(row.level) || 0,
      Number(row.item_class?.id) || 0,
      Number(row.item_subclass?.id) || 0,
      row.inventory_type?.type || '',
      '',
    ]);
    have.add(id);
    added += 1;
  }
  rows.sort((a, b) => Number(a[0]) - Number(b[0]));
  index.items = rows;
  index.builtAt = Date.now();
  fs.writeFileSync(path.join(DATA_DIR, `searchindex_${locale}.json`), JSON.stringify(index));
  console.log(`${locale}: ${added} objetos añadidos, total ${rows.length}`);
  addedTotal += added;
}
console.log(`índices actualizados: ${addedTotal} filas nuevas`);
