import { createConfig, resolveLocale } from '../config.js';
import { INVENTORY_TYPES } from '../port/inventory-types.js';
import { error } from '../responses.js';
import { cachedJson } from './cache.js';
import { categoryRows } from './category-index.js';
import { filterBoundItems } from './bound-filter.js';
import { enrichRows } from './enrich.js';
import { levelsForItem, loadFallbackLevels } from './level-index.js';
import { pricesForItem, mergePriceRows, priceObject } from './price-index.js';
import { loadRealmPrices } from './realm-price-index.js';

const INVENTORY_NAMES = new Set(Object.values(INVENTORY_TYPES));
// El servidor original no limita las listas por reino; «todos los reinos» sí.
const REALM_RESULT_LIMIT = 50_000;
const ALL_REALMS_RESULT_LIMIT = 120;

function parseIds(value) {
  return String(value || '').split(',')
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((id) => Number.isFinite(id) && id > 0);
}

function inStock(rows, includeOutOfStock) {
  if (includeOutOfStock) return rows;
  return rows.filter((row) => row?.petSpeciesId || row?.petKey
    || (row?.price && Number(row.price.quantity) > 0));
}

function isPetRow(row) {
  return Boolean(row?.petSpeciesId || row?.petKey || row?.petType || Number(row?.id) === 82800);
}

// El original construye las filas de categoría desde los objetos con subastas
// del snapshot y solo después ordena y recorta a los primeros 120. Aquí hacemos
// lo mismo: filtrar por existencias antes de recortar, para que un objeto caro
// o con nombre tardío no quede fuera por el límite del índice estático.
async function rowsWithStock(env, rows, realmId) {
  const prices = await loadRealmPrices(env, realmId);
  return rows.filter((row) => isPetRow(row)
    || Number(prices?.[String(Number(row?.id))]?.[3]) > 0);
}

export async function handleCategoryItems(request, env) {
  const url = new URL(request.url);
  const params = url.searchParams;
  const config = createConfig(env);
  const locale = resolveLocale(params.get('locale'), config.locale);

  const realmParam = params.get('realm');
  const isAllRealms = realmParam === 'all';
  const realmId = isAllRealms ? null : Number(realmParam);
  if (!isAllRealms && (!Number.isFinite(realmId) || realmId <= 0)) {
    return error('Falta un reino válido.', 400, 'error.invalidRealm');
  }

  const classId = Number.parseInt(params.get('class') || '', 10);
  if (!Number.isFinite(classId)) {
    return error('Falta una categoría válida.', 400, 'error.invalidCategory');
  }

  const rawSubclasses = params.get('subclasses') || params.get('subclass') || '';
  const subclassParts = rawSubclasses.split(',').map((part) => part.trim()).filter(Boolean);
  const subclassIds = subclassParts.map((part) => Number.parseInt(part, 10));
  if (subclassIds.some((id) => !Number.isFinite(id))) {
    return error('Subcategoría no válida.', 400, 'error.invalidSubcategory');
  }

  const inventoryTypes = String(params.get('inventory') || '').split(',')
    .map((value) => value.trim())
    .filter((value) => INVENTORY_NAMES.has(value));

  const rawBonus = Number.parseInt(params.get('bonusStat') || '', 10);
  const bonusStat = Number.isFinite(rawBonus) && rawBonus > 0 ? rawBonus : null;

  const rawPetType = Number.parseInt(params.get('petType') || '', 10);
  const petType = classId === 17 && Number.isFinite(rawPetType) && rawPetType >= 0
    ? rawPetType : null;

  const includeOutOfStock = params.get('all') === '1';
  const suffix = `${locale}:${classId}:${subclassIds.join(',')}:${inventoryTypes.join(',')}`
    + `:${bonusStat || ''}:${petType ?? ''}:${includeOutOfStock ? 1 : 0}`;
  // v9: las mascotas se expanden a sus combinaciones reales con raza y calidad.
  const key = isAllRealms ? `catresult:v9:all:${suffix}` : `catresult:v9:${realmId}:${suffix}`;

  const cached = await cachedJson(env, key);
  if (cached) return cached;

  // Cache miss: se reconstruye la lista desde el índice estático. Los precios
  // del reino y los niveles reales se leen en dos bloques, así se enriquece
  // toda la lista sin abrir un cubo por objeto.
  if (bonusStat) {
    return replyCategory([], { classId, subclassIds, inventoryTypes, bonusStat });
  }
  const rows = await categoryRows(env, locale, {
    classId,
    subclassIds,
    inventoryTypes,
    petType,
  });
  // «Todos los reinos» usa el índice global por objeto, con subpeticiones
  // limitadas: se mantiene el recorte previo para no agotar el presupuesto
  // del Worker. En un reino sí podemos recorrer la categoría completa porque
  // los precios llegan en un único objeto de R2.
  let candidates;
  if (isAllRealms) {
    rows.sort((a, b) => String(a.name).localeCompare(String(b.name), locale.replace('_', '-')));
    candidates = rows.slice(0, ALL_REALMS_RESULT_LIMIT);
  } else {
    candidates = includeOutOfStock ? rows : await rowsWithStock(env, rows, realmId);
  }
  let items;
  if (isAllRealms) {
    items = [];
    const fallbackLevels = await loadFallbackLevels(env);
    const auctionable = await filterBoundItems(env, locale, null, candidates);
    for (const row of auctionable) {
      const levels = await levelsForItem(env, row.id);
      const priceRows = await pricesForItem(env, row.id);
      const fallbackLevel = Number(fallbackLevels?.[String(Number(row.id))]);
      items.push({
        ...row,
        itemLevel: Number(levels[0]) || (Number.isFinite(fallbackLevel) && fallbackLevel > 0
          ? fallbackLevel : row.itemLevel) || null,
        price: priceRows.length ? mergePriceRows(priceRows) : null,
        levels: levels.map((level) => ({ itemLevel: level })),
        realmCount: priceRows.length,
      });
    }
  } else {
    items = await enrichRows(env, realmId, candidates, locale);
  }
  items = inStock(items, includeOutOfStock);
  items.sort((a, b) => (a.price?.min ?? Infinity) - (b.price?.min ?? Infinity)
    || String(a.name).localeCompare(String(b.name), locale.replace('_', '-')));
  items = items.slice(0, isAllRealms ? ALL_REALMS_RESULT_LIMIT : REALM_RESULT_LIMIT);
  return replyCategory(items, {
    classId,
    subclassIds,
    inventoryTypes,
    bonusStat,
    ...(isAllRealms ? { allRealms: true } : {}),
  });
}

function replyCategory(items, category) {
  return new Response(JSON.stringify({ items, snapshot: null, category }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
