import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CONFIG_PATH = path.join(os.homedir(), 'AppData', 'Roaming', 'xdg.config', '.wrangler', 'config', 'default.toml');
const ACCOUNT_ID = '11ad8eb7d7df5b8bde8563d5354ea918';
const TMP = path.join(os.tmpdir(), 'opencode');
const CONCURRENCY = Number(process.env.UPLOAD_CONCURRENCY || 8);
const LIST_TIMEOUT = Number(process.env.LIST_TIMEOUT_MS || 30_000);
const PUT_TIMEOUT = Number(process.env.PUT_TIMEOUT_MS || 120_000);

const text = fs.readFileSync(CONFIG_PATH, 'utf8');
const token = text.match(/^\s*oauth_token\s*=\s*["']([^"']+)["']/m)?.[1];
if (!token) throw new Error('No se encontró oauth_token de Wrangler');

const headers = { Authorization: `Bearer ${token}` };
const api = (bucket, suffix = '') => `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/r2/buckets/${bucket}/objects${suffix}`;

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

// Lista las claves ya subidas para poder reanudar sin volver a enviarlas.
async function existingKeys(bucket) {
  const keys = new Set();
  let cursor = '';
  for (;;) {
    const query = new URLSearchParams({ per_page: '1000' });
    if (cursor) query.set('cursor', cursor);
    let response = await fetch(api(bucket, `?${query}`), {
      headers,
      signal: AbortSignal.timeout(LIST_TIMEOUT),
    });
    for (let attempt = 0; attempt < 8 && response.status === 429; attempt += 1) {
      const retryAfter = Number(response.headers.get('retry-after') || 0);
      await response.arrayBuffer().catch(() => {});
      console.log(`list ${bucket} limitada; esperando ${retryAfter || 5}s`);
      await sleep((retryAfter || 5) * 1000);
      response = await fetch(api(bucket, `?${query}`), {
        headers,
        signal: AbortSignal.timeout(LIST_TIMEOUT),
      });
    }
    if (!response.ok) throw new Error(`list ${bucket}: HTTP ${response.status}`);
    const data = await response.json();
    for (const object of data.result || []) keys.add(object.key);
    if (!data.result_info?.is_truncated) break;
    cursor = data.result_info.cursor || '';
    if (!cursor) break;
  }
  return keys;
}

function wantedItemFile(name) {
  // Los iconos se sirven por assets (data/icons/<cubo>.json): subir 28.000
  // objetos iconid:* a R2 no aporta nada y llena la cuota de escrituras.
  if (/^(?:missing|iconid)_/.test(name)) return false;
  // Solo se sube lo que el Worker lee: índice de nombres y metadatos por
  // objeto. `catresult`, `category`, `itemdetail`, `petindex` y `auctionids`
  // son artefactos legados con precios congelados; se retiraron con
  // `npm run purge:legacy` y no deben resucitar en cada subida.
  if (/^search_/.test(name)) return true;
  return /^(?:pet_)?[a-z]{2}_[A-Z]{2}_\d+\.json$/.test(name);
}

// Primero el índice de nombres; los metadatos por objeto pueden ir después.
function priorityOf(name, bucket) {
  if (bucket === 'ec-snapshots') return 6;
  if (/^search_/.test(name)) return 3;
  return 7;
}

const jobs = [];
const itemDir = path.join(TMP, 'item-metadata-cache');
if (fs.existsSync(itemDir)) {
  for (const name of fs.readdirSync(itemDir)) {
    if (!name.endsWith('.json') || !wantedItemFile(name)) continue;
    jobs.push({ file: path.join(itemDir, name), bucket: 'ec-items', key: name, priority: priorityOf(name, 'ec-items') });
  }
}
const snapshotDir = path.join(TMP, 'auction-snapshot-cache');
if (fs.existsSync(snapshotDir)) {
  for (const name of fs.readdirSync(snapshotDir)) {
    if (!name.endsWith('.json')) continue;
    jobs.push({ file: path.join(snapshotDir, name), bucket: 'ec-snapshots', key: name, priority: priorityOf(name, 'ec-snapshots') });
  }
}
jobs.sort((a, b) => a.priority - b.priority || a.key.localeCompare(b.key));

console.log(`archivos candidatos: ${jobs.length}`);
const existing = {
  'ec-items': await existingKeys('ec-items'),
  'ec-snapshots': await existingKeys('ec-snapshots'),
};
const pending = jobs.filter((job) => !existing[job.bucket].has(job.key));
console.log(`ya subidos: ${jobs.length - pending.length}; pendientes: ${pending.length}`);

let next = 0;
let done = 0;
let skipped = 0;
let failed = 0;
let lastProgressAt = Date.now();

async function upload(job) {
  const body = await fs.promises.readFile(job.file);
  const url = api(job.bucket, `/${encodeURIComponent(job.key)}`);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
        body,
        signal: AbortSignal.timeout(PUT_TIMEOUT),
      });
      if (response.ok) return true;
      if (response.status === 409 || response.status === 429 || response.status >= 500) {
        const retryAfter = Number(response.headers.get('retry-after') || 0);
        await response.arrayBuffer().catch(() => {});
        await sleep(retryAfter ? retryAfter * 1000 : 400 * (attempt + 1));
        continue;
      }
      return false;
    } catch {
      await sleep(400 * (attempt + 1));
    }
  }
  return false;
}

async function worker() {
  while (next < pending.length) {
    const job = pending[next++];
    const ok = await upload(job);
    if (ok) done += 1;
    else {
      failed += 1;
      console.log(`FALLO ${job.key}`);
    }
    const now = Date.now();
    if ((done + failed) % 100 === 0 || now - lastProgressAt > 60_000) {
      console.log(`progreso: ${done + failed}/${pending.length} (fallos ${failed}, en vuelo ${CONCURRENCY})`);
      lastProgressAt = now;
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
console.log(`FIN: ${done} subidos, ${skipped} ya existentes, ${failed} fallidos`);
