import { loadDynamicRows } from '../dynamic-index.js';

const parsed = new Map();

// Cubos `cat/<locale>/<class>__<subclass>.json` y `class_<class>.json`
// generados desde el índice de búsqueda. Cada fila es la misma tupla compacta
// del índice principal.
async function loadAsset(env, locale, basename) {
  const key = `${locale}:${basename}`;
  let data = parsed.get(key);
  if (data) return data;
  if (!env.ASSETS) return null;
  const response = await env.ASSETS.fetch(
    `https://assets.local/data/cat/${locale}/${basename}.json`,
  );
  if (!response.ok) return null;
  data = await response.json();
  if (parsed.size > 96) parsed.clear();
  parsed.set(key, data);
  return data;
}

function loadChunk(env, locale, classId, subclassId) {
  return loadAsset(env, locale, `${classId}__${subclassId ?? ''}`);
}

function loadClassChunk(env, locale, classId) {
  return loadAsset(env, locale, `class_${classId}`);
}

function itemObject(row) {
  return {
    id: Number(row[0]),
    name: row[1],
    quality: row[3],
    icon: row[4],
    iconUrl: row[4],
    itemLevel: row[5] || null,
    classId: row[6] ?? null,
    subclassId: row[7] ?? null,
    inventoryType: row[8] || null,
  };
}

function petObject(row) {
  return {
    id: 82800,
    petSpeciesId: Number(row[0]),
    name: row[1],
    quality: 'RARE',
    icon: row[3],
    iconUrl: row[3],
    itemLevel: null,
    classId: 17,
    petTypeId: Number(row[4]) || 0,
    petType: row[5] || '',
  };
}

function collectRows(chunk, found, { inventoryTypes = [], petType = null } = {}) {
  if (!chunk) return;
  for (const row of chunk.items || []) {
    const item = itemObject(row);
    if (inventoryTypes.length && !inventoryTypes.includes(item.inventoryType)) continue;
    found.set(`i:${item.id}`, item);
  }
  for (const row of chunk.pets || []) {
    const pet = petObject(row);
    if (petType !== null && pet.petTypeId !== Number(petType)) continue;
    found.set(`p:${pet.petSpeciesId}`, pet);
  }
}

function collectDynamicRows(dynamic, found, filters) {
  const { classId, subclassIds, inventoryTypes = [], petType = null } = filters;
  for (const row of dynamic?.items || []) {
    if (Number(row?.[6]) !== Number(classId)) continue;
    if (subclassIds.length && !subclassIds.includes(Number(row?.[7]))) continue;
    const item = itemObject(row);
    if (inventoryTypes.length && !inventoryTypes.includes(item.inventoryType)) continue;
    const key = `i:${item.id}`;
    if (!found.has(key)) found.set(key, item);
  }
  if (Number(classId) === 17) {
    for (const row of dynamic?.pets || []) {
      const pet = petObject(row);
      if (petType !== null && pet.petTypeId !== Number(petType)) continue;
      const key = `p:${pet.petSpeciesId}`;
      if (!found.has(key)) found.set(key, pet);
    }
  }
}

export async function categoryRows(env, locale, filters) {
  const { classId, subclassIds } = filters;
  const found = new Map();
  if (!subclassIds.length) {
    const all = await loadClassChunk(env, locale, classId);
    if (all) collectRows(all, found, filters);
  }
  if (!subclassIds.length && found.size) {
    collectDynamicRows(await loadDynamicRows(env, locale), found, filters);
    return [...found.values()];
  }
  const keys = subclassIds.length ? subclassIds : [null];
  for (const subclassId of keys.slice(0, 8)) {
    collectRows(await loadChunk(env, locale, classId, subclassId), found, filters);
  }
  collectDynamicRows(await loadDynamicRows(env, locale), found, filters);
  return [...found.values()];
}
