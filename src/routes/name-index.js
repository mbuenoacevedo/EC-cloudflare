import {
  bucketOf, chooseQueryKey, normalizeSearchText,
} from '../core/name-tokens.js';
import { loadDynamicRows } from '../dynamic-index.js';

const PET_ITEM_ID = 82800;
const parsed = new Map();
const frequencies = new Map();

export { normalizeSearchText };

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Coincidencia exacta → prefijo → palabra → substring → todas las palabras.
function suggestionRank(query, name) {
  const text = normalizeSearchText(query);
  const candidate = normalizeSearchText(name);
  if (!text || !candidate) return 9;
  if (candidate === text) return 0;
  if (candidate.startsWith(text)) return 1;
  if (candidate.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(text))) return 2;
  if (candidate.includes(text)) return 3;
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length && tokens.every((token) => candidate.includes(token))) return 4;
  return 9;
}

function itemObject(row) {
  return {
    id: Number(row[0]),
    name: row[1],
    quality: row[3],
    icon: row[4],
    iconUrl: row[4],
    itemLevel: row[5] || null,
    classId: row[6] || null,
    subclassId: row[7] || null,
    inventoryType: row[8] || null,
  };
}

function petObject(row) {
  return {
    id: PET_ITEM_ID,
    petSpeciesId: Number(row[0]),
    name: row[1],
    quality: 'RARE',
    icon: row[3],
    iconUrl: row[3],
    itemLevel: null,
    classId: 17,
    petTypeId: row[4],
    petType: row[5],
  };
}

function rankRows(rows, expressions, tokens, locale, limit) {
  const seen = new Set();
  const matches = [];
  for (const row of rows) {
    const normalized = row[2];
    // Un objeto de un parche puede reutilizar el nombre de uno antiguo (por
    // ejemplo 90795 y 62082 en coreano). Deduplicar solo por nombre ocultaba
    // el objeto nuevo, así que la clave incluye el ID.
    const key = `${row[0]}|${normalized}`;
    if (!normalized || seen.has(key)) continue;
    let found = true;
    for (let index = 0; index < expressions.length; index += 1) {
      if (!expressions[index].test(normalized) && !normalized.includes(tokens[index])) {
        found = false;
        break;
      }
    }
    if (!found) continue;
    const rank = suggestionRank(tokens.join(' '), normalized);
    if (rank > 4) continue;
    seen.add(key);
    matches.push({ row, rank });
  }
  matches.sort((a, b) => a.rank - b.rank
    || a.row[1].length - b.row[1].length
    || a.row[1].localeCompare(b.row[1], locale.replace('_', '-')));
  return matches.slice(0, limit).map(({ row }) => row);
}

async function loadFrequency(env, locale) {
  let frequency = frequencies.get(locale);
  if (frequency) return frequency;
  if (!env.ASSETS) return null;
  const response = await env.ASSETS.fetch(
    `https://assets.local/data/name/${locale}/_freq.json`,
  );
  if (!response.ok) return null;
  frequency = new Map(Object.entries(await response.json()));
  frequencies.set(locale, frequency);
  return frequency;
}

async function loadChunk(env, locale, prefix) {
  const cacheKey = `${locale}:${prefix}`;
  let data = parsed.get(cacheKey);
  if (data) return data;
  if (!env.ASSETS || !/^\d{3}$/.test(prefix)) return null;
  const response = await env.ASSETS.fetch(
    `https://assets.local/data/name/${locale}/${prefix}.json`,
  );
  if (!response.ok) return null;
  data = await response.json();
  if (parsed.size > 96) parsed.clear();
  parsed.set(cacheKey, data);
  return data;
}

// Equivale a `searchLocal` del servidor original: lee la frecuencia de los
// n-gramas y un único cubo con el n-grama más raro de la consulta. El filtrado
// final sigue exigiendo que todas las palabras coincidan, así que no cambia
// el resultado, pero el cubo tiene como máximo unas pocas centenas de filas.
export async function searchNameIndex(env, locale, query, options = {}) {
  const empty = { items: [], pets: [], suggestions: [], levelHint: options.levelHint ?? null };
  const text = normalizeSearchText(query);
  if (!text || text.length < 2) return empty;
  const tokens = text.split(/\s+/).filter(Boolean);
  const expressions = tokens.map((token) =>
    new RegExp(`(?:^|\\s)\\W*${escapeRegExp(token)}`, 'iu'));

  // Los objetos de parches nuevos se buscan en `dyn:rows:<locale>`. No se
  // asignan a cubos por n-grama: son pocos y así una consulta no necesita
  // reconstruir la tabla de frecuencias.
  const [frequency, dynamic] = await Promise.all([
    loadFrequency(env, locale),
    loadDynamicRows(env, locale),
  ]);

  let staticItems = [];
  let staticPets = [];
  if (frequency && env.ASSETS) {
    const key = chooseQueryKey(tokens, frequency);
    if (key) {
      const chunk = await loadChunk(env, locale,
        String(bucketOf(key)).padStart(3, '0'));
      staticItems = chunk?.items || [];
      staticPets = chunk?.pets || [];
    }
  }

  const staticItemIds = new Set(staticItems.map((row) => Number(row[0])));
  const staticPetIds = new Set(staticPets.map((row) => Number(row[0])));
  const dynamicItems = (dynamic?.items || [])
    .filter((row) => row && !staticItemIds.has(Number(row[0])));
  const dynamicPets = (dynamic?.pets || [])
    .filter((row) => row && !staticPetIds.has(Number(row[0])));

  const items = rankRows([...staticItems, ...dynamicItems], expressions, tokens, locale,
    options.itemLimit ?? 30).map(itemObject);
  const pets = rankRows([...staticPets, ...dynamicPets], expressions, tokens, locale,
    options.petLimit ?? 8).map(petObject);
  const levelHint = options.levelHint ?? null;
  const suggestions = levelHint && pets.length
    ? pets.concat(items)
    : items.concat(pets);
  return { items, pets, suggestions, levelHint };
}
