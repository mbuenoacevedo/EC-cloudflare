// Verifica que el refresco troceado de commodities ya publicó precios y que
// la API los está usando. No imprime credenciales.
import { execSync } from 'node:child_process';

const BASE = 'https://ec-cloudflare.m-buenoacevedo.workers.dev';
const SAMPLE = [243581, 245807, 243600, 243599, 243602];
// Wrangler refresca su propio OAuth; leer el token del archivo caduca a los
// pocos minutos. `--pipe` devuelve el JSON sin escribir un archivo temporal.
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const getR2 = async (bucket, key) => {
  try {
    const text = execSync(`${npx} wrangler r2 object get "${bucket}/${key}" --remote --pipe`, {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 120000,
      windowsHide: true,
    });
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const status = await (await fetch(`${BASE}/api/status?locale=es_ES`)).json();
console.log(`estado: ${JSON.stringify(status.commodities || {})}`);

const prices = await getR2('ec-items', 'commodities:prices.json');
if (!prices) {
  console.log('FALTA commodities:prices.json');
  process.exit(1);
}
const data = {};
for (const [id, raw] of Object.entries(prices.data || {})) {
  if (!Array.isArray(raw)) continue;
  data[id] = raw.length === 4
    ? [raw[0], raw[0], raw[1], raw[2], raw[3]]
    : raw;
}
const entries = Object.entries(data);
const bad = entries.filter(([, row]) => !(Number(row?.[3]) > 0) || !(Number(row?.[0]) > 0));
console.log(`snapshot=${prices.snapshot} builtAt=${prices.builtAt} objetos=${entries.length} filasInválidas=${bad.length}`);
if (entries.length < 9000 || bad.length) process.exitCode = 1;

for (const id of SAMPLE) {
  const row = data[String(id)];
  const response = await fetch(`${BASE}/api/item/${id}?locale=es_ES&realm=1136`);
  const body = await response.json();
  // La ficha global suma el mismo precio de los 83 reinos; el precio por reino
  // es el que debe coincidir con el snapshot global de commodities.
  const price = body?.realms?.find((realm) => Number(realm.id) === 1136)?.price || {};
  const expected = {
    min: Number(row?.[0]) || 0,
    median: Number(row?.[1]) || 0,
    max: Number(row?.[2]) || 0,
    quantity: Number(row?.[3]) || 0,
    count: Number(row?.[4]) || 0,
  };
  const ok = response.status === 200 && Array.isArray(row)
    && Object.entries(expected).every(([key, value]) => Number(price[key]) === value)
    && Number(body?.price?.min) === expected.min
    && Number(body?.price?.max) === expected.max;
  console.log(`${ok ? 'OK  ' : 'FALLA'} ${id}: min=${price.min} max=${price.max} cantidad=${price.quantity} subastas=${price.count}`);
  if (!ok) {
    console.log(`       esperado=${JSON.stringify(expected)}`);
    process.exitCode = 1;
  }
}
