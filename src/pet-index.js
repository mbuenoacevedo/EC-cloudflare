// Índice entre reinos de mascotas. Las mascotas enjauladas usan todas el mismo
// item (82800) y su especie/nivel/raza/calidad viajan en cada subasta, así que
// el cron publica `livepets_<reino>.json` al refrescar cada reino. Este módulo
// los recoge en parciales y publica cubos `petcross_<n>.json` con la forma
// especie -> reino -> filas. Así `/api/cross/lookup?species=...` lee un solo
// cubo en vez de recorrer los 83 reinos.
import { ensureRealmIds } from './cron.js';
import { r2GetJson, r2PutJson } from './storage.js';

const STATE_KEY = 'petindex:state.json';
const PART_PREFIX = 'petindex:part_';
const BUCKETS = 32;
const COLLECT_BATCH = 8;
const MERGE_BATCH = 8;
// Se reconstruye cada dos horas; el ciclo de reinos tarda menos que eso.
const REBUILD_MS = 2 * 60 * 60 * 1000;

// Los objetos de mascota se pueden repetir entre lotes si el reino se refresca
// a mitad de la reconstrucción; el último lote gana y no se duplican filas.
function appendRows(target, realmId, rows) {
  const current = target[realmId] || (target[realmId] = []);
  for (const row of rows) current.push(row);
}

async function collect(env, state) {
  const ids = await ensureRealmIds(env);
  const offset = Number(state.offset || 0);
  const batch = ids.slice(offset, offset + COLLECT_BATCH);
  const data = {};
  let realms = 0;
  let rows = 0;

  for (const id of batch) {
    const stored = await r2GetJson(env.ITEMS, `livepets_${id}.json`);
    if (!stored || !Array.isArray(stored.data) || !stored.data.length) continue;
    realms += 1;
    const byRealm = {};
    for (const row of stored.data) {
      if (!Array.isArray(row) || row.length < 9) continue;
      const speciesId = Number(row[0]);
      if (!Number.isFinite(speciesId) || speciesId <= 0) continue;
      const key = String(speciesId);
      let target = data[key];
      if (!target) {
        target = data[key] = {};
      }
      let realmRows = byRealm[key];
      if (!realmRows) realmRows = byRealm[key] = [];
      // [nivel, raza, calidad, mínimo, mediana, máximo, cantidad, subastas]
      realmRows.push([
        Number(row[1]) || 0,
        Number(row[2]) || 0,
        Number(row[3]) || 0,
        Number(row[4]) || 0,
        Number(row[5]) || 0,
        Number(row[6]) || 0,
        Number(row[7]) || 0,
        Number(row[8]) || 0,
      ]);
      rows += 1;
    }
    for (const [speciesId, realmRows] of Object.entries(byRealm)) {
      appendRows(data[speciesId], id, realmRows);
    }
  }

  await r2PutJson(env.SNAPSHOTS, `${PART_PREFIX}${state.part || 0}.json`, {
    realmIds: batch.map(String),
    data,
  });
  const nextOffset = offset + batch.length;
  const part = Number(state.part || 0) + 1;
  const totals = {
    realms: Number(state.realms || 0) + realms,
    rows: Number(state.rows || 0) + rows,
  };
  if (nextOffset >= ids.length) {
    return {
      ...state, ...totals, phase: 'merge', mergeBucket: 0, parts: part, offset: nextOffset,
      error: null,
    };
  }
  return { ...state, ...totals, offset: nextOffset, part, error: null };
}

async function merge(env, state) {
  const parts = Number(state.parts || state.part || 0);
  const start = Number(state.mergeBucket || 0);
  const end = Math.min(BUCKETS, start + MERGE_BATCH);
  const buckets = Array.from({ length: end - start }, () => ({}));

  for (let index = 0; index < parts; index += 1) {
    const part = await r2GetJson(env.SNAPSHOTS, `${PART_PREFIX}${index}.json`);
    if (!part?.data) continue;
    for (const [speciesId, realms] of Object.entries(part.data)) {
      const bucket = Number(speciesId) % BUCKETS;
      if (bucket < start || bucket >= end) continue;
      const target = buckets[bucket - start];
      const entry = target[speciesId] || (target[speciesId] = {});
      for (const [realmId, rows] of Object.entries(realms)) {
        appendRows(entry, realmId, rows);
      }
    }
  }

  const builtAt = new Date().toISOString();
  for (let bucket = start; bucket < end; bucket += 1) {
    await r2PutJson(env.ITEMS, `petcross_${bucket}.json`, {
      builtAt,
      data: buckets[bucket - start],
    });
  }

  if (end >= BUCKETS) {
    const keys = Array.from({ length: parts }, (_, index) => `${PART_PREFIX}${index}.json`);
    if (keys.length) await env.SNAPSHOTS.delete(keys);
    return {
      phase: 'idle',
      builtAt,
      lastAt: Date.now(),
      parts,
      realms: Number(state.realms || 0),
      rows: Number(state.rows || 0),
      error: null,
    };
  }
  return { ...state, mergeBucket: end, error: null };
}

export async function handlePetIndex(env) {
  if (!env?.ITEMS || !env?.SNAPSHOTS) return;
  let state = await r2GetJson(env.SNAPSHOTS, STATE_KEY);
  if (!state || typeof state !== 'object') state = { phase: 'idle', lastAt: 0 };

  if (state.phase === 'idle' && Date.now() - Number(state.lastAt || 0) < REBUILD_MS) return;
  if (state.phase === 'idle') {
    state = { phase: 'collect', offset: 0, part: 0, realms: 0, rows: 0, startedAt: new Date().toISOString() };
  }

  try {
    if (state.phase === 'collect') state = await collect(env, state);
    else if (state.phase === 'merge') state = await merge(env, state);
  } catch (error) {
    // Un fallo no debe dejar el estado a medias: se reintenta en la siguiente
    // invocación desde la misma fase.
    state = { ...state, error: error.message || String(error) };
  }
  await r2PutJson(env.SNAPSHOTS, STATE_KEY, state);
}
