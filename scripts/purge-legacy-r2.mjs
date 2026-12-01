// Borra de R2 los artefactos legados que el Worker actual ya no lee:
//   - catresult_*      resultados de categoría del servidor original (precios congelados)
//   - category_*       índices de categoría antiguos (hoy salen de web/data/cat)
//   - itemdetail_v4_*  fichas calculadas con snapshots sin commodities
//   - itemdetail_<locale>_*  fichas del formato anterior a v6
//   - petindex_en_US.json    índice de mascotas anterior a `petindex:state.json`
// Uso: node purge-legacy-r2.mjs [--apply]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const APPLY = process.argv.includes('--apply');
const CONFIG_PATH = path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml');
const ACCOUNT_ID = '11ad8eb7d7df5b8bde8563d5354ea918';
const BUCKET = 'ec-items';
const PREFIXES = ['catresult_', 'category_', 'itemdetail_v4', 'itemdetail_es_ES',
  'petindex_en_US', 'auctionids_'];
const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${BUCKET}/objects`;

const token = fs.readFileSync(CONFIG_PATH, 'utf8')
  .match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m)?.[1];
if (!token) throw new Error('No se encontró oauth_token de Wrangler');
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

async function listKeys(prefix) {
  const keys = [];
  let bytes = 0;
  let cursor = null;
  do {
    const url = new URL(API);
    url.searchParams.set('per_page', '1000');
    url.searchParams.set('prefix', prefix);
    if (cursor) url.searchParams.set('cursor', cursor);
    const response = await fetch(url, { headers });
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(`list ${prefix}: ${response.status}`);
    for (const object of body.result || []) {
      keys.push(object.key);
      bytes += object.size || 0;
    }
    cursor = body.result_info?.cursor;
  } while (cursor);
  return { keys, bytes };
}

let totalKeys = 0;
let totalBytes = 0;
for (const prefix of PREFIXES) {
  const { keys, bytes } = await listKeys(prefix);
  totalKeys += keys.length;
  totalBytes += bytes;
  console.log(`${prefix.padEnd(20)} claves=${String(keys.length).padStart(5)} MB=${(bytes / 1048576).toFixed(2)}`);
  if (!APPLY || !keys.length) continue;
  for (let index = 0; index < keys.length; index += 1000) {
    const batch = keys.slice(index, index + 1000);
    const response = await fetch(API, { method: 'DELETE', headers, body: JSON.stringify(batch) });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.success) {
      throw new Error(`delete ${prefix}: ${response.status} ${JSON.stringify(body.errors)}`);
    }
    console.log(`  borradas ${Math.min(index + batch.length, keys.length)}/${keys.length}`);
  }
  const after = await listKeys(prefix);
  console.log(`  verificación: quedan ${after.keys.length}`);
}

console.log(`${APPLY ? 'Borrado' : 'Encontrado'}: ${totalKeys} claves, ${(totalBytes / 1048576).toFixed(2)} MB`);
if (!APPLY) console.log('Ejecuta con --apply para borrar.');
