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

const response = await fetch(`${base}/ec-items/objects?limit=5`, { headers });
const body = await response.json();
console.log('keys:', (body.result || []).map((o) => o.key).join(', '));
console.log('result_info:', JSON.stringify(body.result_info));
console.log('headers cursor:', response.headers.get('cursor'), 'truncated:', response.headers.get('truncated'));

const withCursor = await fetch(`${base}/ec-items/objects?limit=5&cursor=${encodeURIComponent(body.result_info?.cursor || '')}`, { headers });
const body2 = await withCursor.json();
console.log('next keys:', (body2.result || []).map((o) => o.key).join(', '));
