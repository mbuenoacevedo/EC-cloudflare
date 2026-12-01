// Sube la caché local de Wowhead a R2 con las claves que usa
// `src/core/wowhead-levels.js` (`<itemId>|<bonus>:<bonus>`). Así el cron puede
// resolver niveles y ligaduras reales sin depender de la caché en disco.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = path.join(os.tmpdir(), 'opencode', 'wowhead-level-cache');
const BUCKET = process.env.BUCKET || 'ec-items';
const CONFIG_PATH = path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml');
const ACCOUNT_ID = '11ad8eb7d7df5b8bde8563d5354ea918';
const CONCURRENCY = Number(process.env.UPLOAD_CONCURRENCY || 12);
const TIMEOUT = Number(process.env.PUT_TIMEOUT_MS || 120_000);

const token = fs.readFileSync(CONFIG_PATH, 'utf8')
  .match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m)?.[1];
if (!token) throw new Error('No se encontró oauth_token de Wrangler');
const headers = { Authorization: `Bearer ${token}` };
const api = (suffix = '') => `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${BUCKET}/objects${suffix}`;

const files = [];
for (const name of fs.readdirSync(DIR)) {
  const match = name.match(/^(\d+)_([\d_]+)\.json$/);
  if (!match) continue;
  const bonuses = match[2].split('_').map(Number)
    .filter((id) => Number.isFinite(id) && id > 0)
    .sort((a, b) => a - b);
  files.push({ name, key: `${match[1]}|${bonuses.join(':')}` });
}
console.log(`${BUCKET}: ${files.length} entradas de Wowhead`);

let next = 0;
let done = 0;
let failed = 0;
async function worker() {
  while (next < files.length) {
    const file = files[next++];
    const body = await fs.promises.readFile(path.join(DIR, file.name));
    let ok = false;
    let reason = '';
    for (let attempt = 0; attempt < 5 && !ok; attempt += 1) {
      try {
        const response = await fetch(api(`/${encodeURIComponent(file.key)}`), {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
          body,
          signal: AbortSignal.timeout(TIMEOUT),
        });
        if (response.ok) ok = true;
        else reason = `HTTP ${response.status}`;
      } catch (error) {
        reason = String(error?.message || error);
      }
      if (!ok) await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
    if (ok) done += 1;
    else { failed += 1; console.log(`FALLO ${file.key}: ${reason}`); }
    if ((done + failed) % 2000 === 0) {
      console.log(`progreso: ${done + failed}/${files.length} (fallos ${failed})`);
    }
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
console.log(`FIN: ${done} subidas, ${failed} fallidas`);
if (failed) process.exitCode = 1;
