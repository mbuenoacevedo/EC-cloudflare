// Sube un directorio de índices a R2 con claves iguales al nombre de archivo.
// Uso: node scripts/upload-dir.mjs <directorio> <bucket>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [, , rawDir, bucket] = process.argv;
if (!rawDir || !bucket) throw new Error('Uso: node scripts/upload-dir.mjs <directorio> <bucket>');

const DIR = path.resolve(rawDir);
const CONFIG_PATH = path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml');
const ACCOUNT_ID = '11ad8eb7d7df5b8bde8563d5354ea918';
const CONCURRENCY = Number(process.env.UPLOAD_CONCURRENCY || 8);
const TIMEOUT = Number(process.env.PUT_TIMEOUT_MS || 120_000);

const token = fs.readFileSync(CONFIG_PATH, 'utf8')
  .match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m)?.[1];
if (!token) throw new Error('No se encontró oauth_token de Wrangler');
const headers = { Authorization: `Bearer ${token}` };
const api = (suffix = '') => `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${bucket}/objects${suffix}`;

async function existingKeys() {
  const keys = new Set();
  let cursor = '';
  for (;;) {
    const query = new URLSearchParams({ per_page: '1000' });
    if (cursor) query.set('cursor', cursor);
    const response = await fetch(api(`?${query}`), { headers, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`list ${bucket}: HTTP ${response.status}`);
    const data = await response.json();
    for (const object of data.result || []) keys.add(object.key);
    if (!data.result_info?.is_truncated) break;
    cursor = data.result_info.cursor || '';
    if (!cursor) break;
  }
  return keys;
}

const prefix = process.env.UPLOAD_PREFIX || '';
const files = fs.readdirSync(DIR)
  .filter((name) => name.endsWith('.json') && name.startsWith(prefix)).sort();
const overwrite = process.env.UPLOAD_OVERWRITE === '1';
const existing = overwrite ? new Set() : await existingKeys();
const pending = files.filter((name) => !existing.has(name));
console.log(`${bucket}: ${files.length} archivos, ${files.length - pending.length} ya subidos, ${pending.length} pendientes`);

let next = 0;
let done = 0;
let failed = 0;
async function worker() {
  while (next < pending.length) {
    const name = pending[next++];
    const body = await fs.promises.readFile(path.join(DIR, name));
    let ok = false;
    let reason = '';
    for (let attempt = 0; attempt < 5 && !ok; attempt += 1) {
      try {
        const response = await fetch(api(`/${encodeURIComponent(name)}`), {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
          body,
          signal: AbortSignal.timeout(TIMEOUT),
        });
        if (response.ok) ok = true;
        else {
          reason = `HTTP ${response.status} ${(await response.text()).slice(0, 200)}`;
        }
      } catch (error) {
        reason = String(error?.message || error);
      }
      if (!ok) await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
    if (ok) done += 1;
    else { failed += 1; console.log(`FALLO ${name}: ${reason}`); }
    if ((done + failed) % 100 === 0) console.log(`progreso: ${done + failed}/${pending.length} (fallos ${failed})`);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
console.log(`FIN: ${done} subidos, ${failed} fallidos`);
