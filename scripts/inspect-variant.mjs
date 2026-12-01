// Imprime las variantes almacenadas para un objeto en el índice canónico y en
// el overlay vivo. Uso: node scripts/inspect-variant.mjs <itemId> [realmId]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ACCOUNT_ID = '11ad8eb7d7df5b8bde8563d5354ea918';
const CONFIG_PATH = path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml');
const token = fs.readFileSync(CONFIG_PATH, 'utf8')
  .match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m)?.[1];
if (!token) throw new Error('No se encontró oauth_token de Wrangler');

const itemId = String(Number(process.argv[2] || 224631));
const realmId = String(Number(process.argv[3] || 1136));
const bucket = (key) => `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/ec-items/objects/${encodeURIComponent(key)}`;

async function get(key) {
  const response = await fetch(bucket(key), { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) return null;
  return response.json();
}

const keys = [
  `realmvar_${realmId}.json`,
  `livevar_${realmId}.json`,
  `realmprice_${realmId}.json`,
  `liveprice_${realmId}.json`,
];
for (const key of keys) {
  const data = await get(key);
  if (!data) { console.log(`${key}: sin objeto`); continue; }
  const value = data.data?.[itemId] ?? data[itemId] ?? null;
  console.log(`${key}: ${JSON.stringify(value)}`);
}
