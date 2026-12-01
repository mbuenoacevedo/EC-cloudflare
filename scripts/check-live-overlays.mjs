// Comprueba que el cron de Cloudflare está publicando precios/variantes vivos
// y que son más recientes que el índice canónico. No imprime credenciales.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ACCOUNT_ID = '11ad8eb7d7df5b8bde8563d5354ea918';
const BUCKET = 'ec-items';
const CONFIG_PATH = path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml');
const BASE = 'https://ec-cloudflare.m-buenoacevedo.workers.dev';
const args = process.argv.slice(2);
const LIST_ONLY = args[0] === 'list';
const REALMS = (LIST_ONLY ? [] : (args.length ? args : ['1136', '1138', '1427'])).map(String);

const token = fs.readFileSync(CONFIG_PATH, 'utf8')
  .match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m)?.[1];
if (!token) throw new Error('No se encontró oauth_token de Wrangler');
const objectUrl = (key) => `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${BUCKET}/objects/${encodeURIComponent(key)}`;

async function getJson(key) {
  const response = await fetch(objectUrl(key), { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) return null;
  return response.json();
}

if (LIST_ONLY) {
  const prefix = args[1] || 'liveprice_';
  const listUrl = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${BUCKET}/objects`
    + `?prefix=${encodeURIComponent(prefix)}&per_page=1000`;
  const response = await fetch(listUrl, { headers: { Authorization: `Bearer ${token}` } });
  const body = await response.json();
  if (!response.ok || !Array.isArray(body.result)) {
    console.log(`HTTP ${response.status}: ${JSON.stringify(body).slice(0, 500)}`);
    process.exit(1);
  }
  const keys = body.result.map((item) => item.key);
  console.log(`${prefix}: ${keys.length} objetos`);
  console.log(keys.slice(0, 30).join(', '));
  process.exit(0);
}

const status = await (await fetch(`${BASE}/api/status?locale=es_ES`)).json();
const builtAt = Date.parse(String(status.priceIndexBuiltAt || '')) || 0;
console.log(`priceIndexBuiltAt: ${status.priceIndexBuiltAt || '(sin valor)'}`);

let ok = 0;
for (const id of REALMS) {
  const [prices, variants, pets] = await Promise.all([
    getJson(`liveprice_${id}.json`),
    getJson(`livevar_${id}.json`),
    getJson(`livepets_${id}.json`),
  ]);
  const at = Date.parse(String(prices?.snapshot || '')) || 0;
  const fresh = at > builtAt;
  const priceCount = Object.keys(prices?.data || {}).length;
  const variantCount = Object.keys(variants?.data || {}).length;
  const petCount = Array.isArray(pets?.data) ? pets.data.length : 0;
  console.log(`reino ${id}: snapshot=${prices?.snapshot || '-'} precios=${priceCount}`
    + ` variantes=${variantCount} mascotas=${petCount} fresco=${fresh ? 'sí' : 'no'}`);
  if (fresh && priceCount > 0 && variantCount > 0 && petCount > 0) ok += 1;
}
console.log(`overlays frescos: ${ok}/${REALMS.length}`);
if (ok !== REALMS.length) process.exitCode = 1;
