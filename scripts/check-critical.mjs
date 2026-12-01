import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CONFIG_PATH = path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml');
const ACCOUNT_ID = '11ad8eb7d7df5b8bde8563d5354ea918';
const config = fs.readFileSync(CONFIG_PATH, 'utf8');
const token = config.match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m)?.[1];
if (!token) throw new Error('No se encontró oauth_token de Wrangler');
const headers = { Authorization: `Bearer ${token}` };
const base = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets`;

// Solo artefactos que el Worker lee hoy. Las claves legadas
// (`catresult_*`, `category_*`, `itemdetail_v4_*`, `auctionids_*`) se retiraron
// con `npm run purge:legacy`; `/api/item` reconstruye la ficha desde los índices.
const keys = [
  ['ec-items', 'itemprice_0.json'],
  ['ec-items', 'itemvar_12.json'],
  ['ec-items', 'realmprice_1136.json'],
  ['ec-items', 'realmvar_1136.json'],
  ['ec-items', 'liveprice_1136.json'],
  ['ec-items', 'livevar_1136.json'],
  ['ec-items', 'livepets_1136.json'],
  ['ec-items', 'petcross_1.json'],
  ['ec-items', 'commodities:prices.json'],
  ['ec-items', 'search_en_US_blood knight.json'],
  ['ec-items', 'en_US_10001.json'],
  ['ec-snapshots', '1136.json'],
];

let missing = 0;
for (const [bucket, key] of keys) {
  const response = await fetch(`${base}/${bucket}/objects/${encodeURIComponent(key)}`, { headers });
  if (response.status !== 200) missing += 1;
  console.log(`${response.status === 200 ? 'OK  ' : 'FALTA'} ${bucket}/${key} (${response.status})`);
}
if (missing) {
  console.error(`\n${missing} artefacto(s) crítico(s) no encontrados.`);
  process.exit(1);
}
console.log(`\n${keys.length}/${keys.length} artefactos críticos presentes.`);
