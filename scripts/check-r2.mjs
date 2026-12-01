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
  const url = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${bucket}/objects?per_page=1000`;
  const response = await fetch(url, { headers });
  const body = await response.json();
  const objects = body.result || [];
  console.log(`${bucket}: HTTP ${response.status}, success=${body.success}, primera página=${objects.length}, truncado=${body.result_info?.is_truncated}`);
  if (objects.length) console.log(`  keys: ${objects.slice(0, 3).map((o) => o.key).join(', ')}`);
  if (!response.ok) console.log(`  errors: ${body.errors?.map((e) => e.message).join(', ')}`);
}
