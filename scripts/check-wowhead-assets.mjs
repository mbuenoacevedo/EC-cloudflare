// Comprueba que el Worker sirve la caché de Wowhead en 12 fragmentos pequeños.
// La comprobación con `wrangler r2 object list ... --remote` daba falsos
// positivos: `--prefix` no es válido con `--remote` y, al ignorar el error, la
// consulta caía a `realmprice_<id>.json` (~10 MB). Aquí se mide lo que de
// verdad recibe el navegador/el cron. No imprime credenciales.
const BASE = process.argv[2] || 'https://ec-cloudflare.m-buenoacevedo.workers.dev';
const CHUNKS = 12;
const MAX_CHUNK_BYTES = 400 * 1024;

let totalEntries = 0;
let totalBytes = 0;
let ok = 0;
for (let index = 0; index < CHUNKS; index += 1) {
  const url = `${BASE}/data/wowhead-cache_${index}.json`;
  try {
    const response = await fetch(url);
    const text = await response.text();
    const bytes = Buffer.byteLength(text);
    const entries = response.ok ? Object.keys(JSON.parse(text)).length : 0;
    const valid = response.ok && bytes <= MAX_CHUNK_BYTES && entries > 0;
    totalBytes += bytes;
    totalEntries += entries;
    if (valid) ok += 1;
    console.log(`${valid ? 'OK  ' : 'FALLA'} wowhead-cache_${index}.json: HTTP ${response.status}, ${(bytes / 1024).toFixed(0)} KB, ${entries} entradas`);
  } catch (error) {
    console.log(`FALLA wowhead-cache_${index}.json: ${error.message}`);
  }
}
console.log(`fragmentos correctos: ${ok}/${CHUNKS}`);
console.log(`total: ${totalEntries} entradas, ${(totalBytes / 1024 / 1024).toFixed(2)} MB`);
if (ok !== CHUNKS || totalEntries < 70_000) process.exitCode = 1;
