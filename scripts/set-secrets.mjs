import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CONFIG_PATH = path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml');
const ENV_PATH = 'C:\\Users\\Manuel\\Desktop\\EC\\.env';
const ACCOUNT_ID = '11ad8eb7d7df5b8bde8563d5354ea918';
const SCRIPT_NAME = 'ec-cloudflare';
const NAMES = ['BLIZZARD_CLIENT_ID', 'BLIZZARD_CLIENT_SECRET'];

const config = fs.readFileSync(CONFIG_PATH, 'utf8');
const token = config.match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m)?.[1];
if (!token) throw new Error('No se encontró oauth_token de Wrangler');

const values = {};
for (const line of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (match && NAMES.includes(match[1])) {
    values[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
const missing = NAMES.filter((name) => !values[name]);
if (missing.length) throw new Error(`Faltan en .env: ${missing.join(', ')}`);

const secrets = Object.fromEntries(NAMES.map((name) => [name, {
  type: 'secret_text',
  name,
  text: values[name],
}]));

const response = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/scripts/${SCRIPT_NAME}/secrets-bulk`,
  {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ secrets }),
  },
);
const body = await response.json();
if (!response.ok || !body.success) {
  throw new Error(`Cloudflare devolvió ${response.status}: ${body.errors?.map((e) => e.message).join(', ') || 'error desconocido'}`);
}
console.log(`Secretos configurados: ${Object.keys(body.result || {}).join(', ')}`);
