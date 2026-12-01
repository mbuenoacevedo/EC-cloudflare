import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CONFIG_PATH = path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml');
const ACCOUNT_ID = '11ad8eb7d7df5b8bde8563d5354ea918';
const config = fs.readFileSync(CONFIG_PATH, 'utf8');
const token = config.match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m)?.[1];
if (!token) throw new Error('No se encontró oauth_token de Wrangler');
const headers = { Authorization: `Bearer ${token}` };

for (const bucket of ['ec-items', 'ec-snapshots']) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${bucket}/objects?per_page=1000`, { headers });
  const body = await response.json();
  console.log(`${bucket}: HTTP ${response.status}, objetos en primera página=${body.result?.length || 0}, truncado=${body.result_info?.is_truncated}`);
  if (!response.ok) console.log(JSON.stringify(body.errors));
}
