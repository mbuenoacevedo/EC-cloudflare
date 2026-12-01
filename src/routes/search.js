import { createConfig, resolveLocale } from '../config.js';
import { error } from '../responses.js';
import { cachedJson } from './cache.js';
import { enrichRows } from './enrich.js';
import { searchNameIndex } from './name-index.js';

export function parsePetQuery(query) {
  const text = String(query || '');
  const match = text.match(/\b(?:lvl|nivel|level)\s*(\d{1,2})\b/i);
  if (!match) return { text: text.trim(), level: null };
  const level = Number(match[1]);
  return {
    text: text.replace(match[0], ' ').replace(/\s+/g, ' ').trim(),
    level: level >= 1 && level <= 25 ? level : null,
  };
}

function reply(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

// El servidor original oculta las filas sin existencias salvo `all=1`. Las
// mascotas del índice de nombres no traen precio, pero se conservan para no
// perder la sugerencia de la ficha; su listado con precio se resuelve aparte.
function inStock(rows, includeOutOfStock) {
  if (includeOutOfStock) return rows;
  return rows.filter((row) => row?.petSpeciesId || row?.petKey
    || (row?.price && Number(row.price.quantity) > 0));
}

export async function handleSearch(request, env) {
  const url = new URL(request.url);
  const params = url.searchParams;
  const config = createConfig(env);
  const locale = resolveLocale(params.get('locale'), config.locale);

  const realmParam = params.get('realm');
  if (realmParam === 'all') {
    return error('En «Todos los reinos» usa el autocompletar para elegir un objeto.', 400, 'error.allRealmsSuggest');
  }
  const realmId = Number(realmParam);
  if (!Number.isFinite(realmId) || realmId <= 0) {
    return error('Falta un reino válido.', 400, 'error.invalidRealm');
  }

  const query = String(params.get('q') || '').trim();
  const { text: nameQuery, level } = parsePetQuery(query);
  if (nameQuery.length < 2) {
    return reply({ items: [], snapshot: null, query, level });
  }

  const includeOutOfStock = params.get('all') === '1';
  // v8: expande las mascotas a sus combinaciones reales (nivel/raza/calidad).
  const key = `searchresult:v8:${locale}:${realmId}:${nameQuery.toLocaleLowerCase()}`
    + `:${includeOutOfStock ? 1 : 0}`;
  const cached = await cachedJson(env, key);
  if (cached) return cached;

  // La búsqueda de nombres del servidor original se guarda como `search:<locale>:<nombre>`.
  // Reutilizarla permite responder incluso antes de que exista un snapshot del reino.
  const names = await cachedJson(env, `search:${locale}:${nameQuery.toLocaleLowerCase()}`);
  if (names) {
    const value = await names.json();
    const items = inStock(await enrichRows(env, realmId, value || [], locale), includeOutOfStock);
    return reply({ items, snapshot: null, query, nameQuery, level });
  }

  const local = await searchNameIndex(env, locale, nameQuery, {
    levelHint: level,
    itemLimit: 50,
    petLimit: 8,
  });
  const items = inStock(await enrichRows(env, realmId, local.items, locale), includeOutOfStock);
  // Las mascotas se enriquecen aparte: el índice de nombres solo conoce la
  // especie, y `enrichRows` las expande a nivel/raza/calidad reales del reino.
  const petRows = local.pets.length
    ? await enrichRows(env, realmId, local.pets, locale)
    : [];
  for (const pet of petRows) {
    if (level && pet.petLevel && pet.petLevel !== level) continue;
    items.push({
      ...pet,
      petKey: pet.petKey || `pet:${pet.petSpeciesId}:${pet.petLevel || 0}:0:0`,
      petLevel: pet.petLevel || level || 1,
      petBreed: pet.petBreed || 0,
      petQualityId: pet.petQualityId || 0,
      variantKey: `${pet.petSpeciesId}|${pet.petLevel || level || 1}|`,
      price: pet.price || null,
      levels: pet.levels || [],
      realmCount: pet.realmCount || 0,
    });
  }
  return reply({ items, snapshot: null, query, nameQuery, level });
}
