// Precalienta la caché de borde (30 s) y las cachés en memoria del isolate con
// las rutas más visitadas. No escribe en R2: las listas guardan precios vivos.
// Uso: node scripts/warm-edge-cache.mjs [base]
const BASE = process.argv[2] || process.env.SMOKE_BASE || 'https://ec-cloudflare.m-buenoacevedo.workers.dev';
const LOCALES = ['es_ES', 'en_US'];
const REALMS = [1136, 1427];
const CATEGORIES = [0, 1, 2, 4, 15, 17];

async function warm(path) {
  const started = Date.now();
  const response = await fetch(`${BASE}${path}`);
  await response.arrayBuffer();
  return {
    status: response.status,
    cache: response.headers.get('X-EC-Cache') || '-',
    ms: Date.now() - started,
    bytes: Number(response.headers.get('Content-Length')) || 0,
  };
}

const targets = [];
for (const locale of LOCALES) {
  for (const realm of REALMS) {
    for (const classId of CATEGORIES) {
      targets.push(`/api/category/items?locale=${locale}&realm=${realm}&class=${classId}`);
    }
    targets.push(`/api/search?locale=${locale}&realm=${realm}&q=oro`);
    targets.push(`/api/cross/lookup?locale=${locale}&realm=${realm}&ids=271436`);
  }
}

let ok = 0;
for (const path of targets) {
  try {
    const result = await warm(path);
    if (result.status === 200) ok += 1;
    console.log(`${result.status === 200 ? 'OK  ' : 'FAIL'} ${result.cache.padEnd(4)} ${String(result.ms).padStart(5)} ms ${path}`);
  } catch (caught) {
    console.log(`FAIL ---- ${path} (${caught.message})`);
  }
}
console.log(`\n${ok}/${targets.length} rutas precalentadas en ${BASE}`);
if (ok !== targets.length) process.exit(1);
