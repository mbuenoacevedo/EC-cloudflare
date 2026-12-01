// Refresco de commodities sin PC. El endpoint global de Blizzard devuelve
// ~16,8 MB (186.583 subastas) e ignora `Range`, así que no se puede parsear en
// una sola invocación de Workers Free (10 ms de CPU). El trabajo se divide:
//
//   fetch  -> guarda el JSON crudo en R2 sin parsearlo
//   chunks -> cada invocación lee 1 MB con Ranged reads, agrega un trozo y
//             guarda un parcial; el offset del siguiente trozo viaja en el estado
//   merge  -> fusiona los parciales y publica `commodities:prices.json`
//
// Los commodities son globales (no por reino) y `realm-price-index.js` los
// superpone antes de los precios vivos del reino, igual que el agregador
// original (`realmAuctions` + `commodityAuctions`).
import { apiRawResponse, hasCredentials } from './blizzard.js';
import { kvPut, r2GetJson, r2PutJson } from './storage.js';

const STATE_KEY = 'commodities:state.json';
const RAW_KEY = 'commodities:raw.json';
const PRICES_KEY = 'commodities:prices.json';
const PART_PREFIX = 'commodities:part_';
const CHUNK_BYTES = 1024 * 1024;
const OVERLAP = 512;
const MAX_PARTS = 64;
// Cada vuelta son ~18 invocaciones de un minuto. Se repite cada hora, como la
// tarea local que sustituye, sin solapar con las subastas por reino.
const REFRESH_MS = 60 * 60 * 1000;

async function getRangeText(env, offset, length) {
  const object = await env.ITEMS.get(RAW_KEY, { range: { offset, length } });
  if (!object) throw new Error('Falta el snapshot crudo de commodities');
  return object.text();
}

async function fetchRaw(env) {
  const response = await apiRawResponse(env, '/data/wow/auctions/commodities');
  // La respuesta viene chunked: R2 exige longitud conocida para streams.
  const body = await response.arrayBuffer();
  await env.ITEMS.put(RAW_KEY, body, {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
  return {
    phase: 'chunks',
    offset: -1,
    part: 0,
    snapshot: response.headers.get('last-modified') || new Date().toISOString(),
    startedAt: new Date().toISOString(),
    error: null,
  };
}

// Agrega un trozo de subastas. Cada fila queda como
// [min, max, cantidad, subastas]; la mediana se deriva del mínimo al fusionar,
// que es el precio que muestra la interfaz y evita guardar 186.583 precios.
function aggregateRows(rows) {
  const data = {};
  for (const raw of rows) {
    const id = Number(raw.item?.id ?? raw.item);
    if (!Number.isFinite(id) || id <= 0) continue;
    const price = Math.max(0, Math.round(Number(raw.unit_price ?? 0)));
    const quantity = Math.max(1, Math.floor(Number(raw.quantity ?? 1)) || 1);
    const row = data[id] || (data[id] = [price, price, 0, 0]);
    if (price < row[0]) row[0] = price;
    if (price > row[1]) row[1] = price;
    row[2] += quantity;
    row[3] += 1;
  }
  return data;
}

async function processChunk(env, state) {
  let offset = Number(state.offset);
  if (offset < 0) {
    const head = await getRangeText(env, 0, 8192);
    offset = head.indexOf('{"id":');
    if (offset < 0) throw new Error('El snapshot de commodities no tiene subastas');
  }

  const window = await getRangeText(env, offset, CHUNK_BYTES + OVERLAP);
  const cut = window.lastIndexOf('},{"id":');
  if (cut < 0) throw new Error(`Trozo ${state.part} sin separador de subastas`);
  const rows = JSON.parse(`[${window.slice(0, cut + 1)}]`);
  await r2PutJson(env.ITEMS, `${PART_PREFIX}${state.part}.json`, aggregateRows(rows));

  const next = window.indexOf('{"id":', cut + 1);
  const atEnd = next < 0 || window.indexOf(']}', cut + 1) >= 0;
  const part = Number(state.part) + 1;
  if (atEnd || part >= MAX_PARTS) {
    return { ...state, phase: 'merge', offset: null, part, parts: part, error: null };
  }
  return { ...state, offset: offset + next, part, error: null };
}

async function mergeParts(env, state) {
  const data = {};
  const parts = Number(state.parts || state.part || 0);
  for (let index = 0; index < parts; index += 1) {
    const partial = await r2GetJson(env.ITEMS, `${PART_PREFIX}${index}.json`);
    if (!partial) continue;
    for (const [id, row] of Object.entries(partial)) {
      const out = data[id] || (data[id] = [row[0], row[0], 0, 0]);
      if (row[0] < out[0]) out[0] = row[0];
      if (row[1] > out[1]) out[1] = row[1];
      out[2] += row[2];
      out[3] += row[3];
    }
  }
  // Formato de `realmprice_*`: [mínimo, mediana, máximo, cantidad, subastas].
  // La mediana exacta exigiría guardar las 186.583 subastas y ordenarlas en una
  // sola invocación; se usa el mínimo, que es el precio que muestra la interfaz.
  for (const row of Object.values(data)) row.splice(1, 0, row[0]);

  const builtAt = new Date().toISOString();
  await r2PutJson(env.ITEMS, PRICES_KEY, {
    snapshot: state.snapshot,
    builtAt,
    items: Object.keys(data).length,
    data,
  });
  await kvPut(env, 'commodity:builtAt', builtAt);
  const keys = Array.from({ length: parts }, (_, index) => `${PART_PREFIX}${index}.json`);
  if (keys.length) await env.ITEMS.delete(keys);

  return {
    phase: 'idle',
    lastAt: Date.now(),
    snapshot: state.snapshot,
    builtAt,
    items: Object.keys(data).length,
    error: null,
  };
}

export async function handleCommodities(env) {
  if (!await hasCredentials(env) || !env.ITEMS || !env.SNAPSHOTS) return;
  let state = await r2GetJson(env.SNAPSHOTS, STATE_KEY) || { phase: 'fetch' };

  if (state.phase === 'idle' && Date.now() - Number(state.lastAt || 0) < REFRESH_MS) return;
  if (state.phase === 'idle') state = { phase: 'fetch' };

  try {
    if (state.phase === 'fetch') state = await fetchRaw(env);
    else if (state.phase === 'chunks') state = await processChunk(env, state);
    else if (state.phase === 'merge') state = await mergeParts(env, state);
  } catch (error) {
    state.error = error.message || String(error);
    console.log('commodities-error', state.error);
  }
  await r2PutJson(env.SNAPSHOTS, STATE_KEY, state);
}
