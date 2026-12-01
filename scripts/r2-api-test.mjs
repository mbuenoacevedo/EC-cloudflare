import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const configPath = path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml');
const text = fs.readFileSync(configPath, 'utf8');
const token = text.match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m)?.[1];
if (!token) throw new Error('No se encontró oauth_token de Wrangler');

const accountId = '11ad8eb7d7df5b8bde8563d5354ea918';
const bucket = 'ec-items';
const key = 'upload-test.json';
const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucket}/objects/${key}`;
const response = await fetch(url, {
  method: 'PUT',
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ ok: true }),
});
console.log(`PUT ${key}: ${response.status} ${(await response.text()).slice(0, 200)}`);
