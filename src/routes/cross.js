import { createConfig, resolveLocale } from '../config.js';
import { cachedObject } from './cache.js';
import { parsePetQuery } from './search.js';
import { lookupFullLocalized } from './full-item-assets.js';
import { lookupLocalized } from './localize-assets.js';
import { pricesForItem, priceObject, mergePriceRows } from './price-index.js';
import { realmNames } from './realm-data.js';
import { variantsForItem } from './variant-index.js';

const PET_ITEM_ID = 82800;
const PET_BUCKETS = 32;
const PET_QUALITIES = { 1: 'POOR', 2: 'COMMON', 3: 'RARE', 4: 'EPIC', 5: 'LEGENDARY' };
const EQUIPPABLE_CLASSES = new Set([2, 4]);

function parseIds(value, limit) {
  const seen = new Set();
  return String(value || '').split(',')
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isFinite(id) && id > 0 && !seen.has(id) && seen.add(id))
    .slice(0, limit);
}

async function loadDetail(env, key) {
  const object = await cachedObject(env, key);
  return object ? object.json() : null;
}

function iconOf(item) {
  return item?.iconUrl || (item?.icon
    ? (/^https?:\/\//.test(item.icon) ? item.icon : `/api/icon/${item.icon}.jpg`)
    : '');
}

function priceOf(value) {
  const entry = value || {};
  return {
    min: Number(entry.min) || 0,
    median: Number(entry.median) || 0,
    max: Number(entry.max) || 0,
    quantity: Number(entry.quantity) || 0,
    count: Number(entry.count) || 0,
    auctions: Array.isArray(entry.auctions) ? entry.auctions : [],
  };
}

function merge(target, source) {
  if (!source) return;
  if (!target.min || source.min < target.min) target.min = source.min;
  if (source.max > target.max) target.max = source.max;
  target.quantity += source.quantity || 0;
  target.count += source.count || 0;
}

function emptyPrice() {
  return { min: 0, median: 0, max: 0, quantity: 0, count: 0, auctions: [] };
}

// Equivalente a `crossRowsFromItemDetail` del servidor original, alimentado por
// la caché `itemdetail:v4` ya calculada. No agrega snapshots en vivo: en Workers
// Free no hay CPU para recorrer los 83 reinos por petición.
function rowsFromDetail(detail, selectedRealmId) {
  if (!detail?.item || !Array.isArray(detail.realms) || !detail.realms.length) return [];
  const item = detail.item;
  const equippable = EQUIPPABLE_CLASSES.has(Number(item.classId));
  const metaLevel = Number(item.itemLevel) || 0;
  const groups = new Map();

  for (const realm of detail.realms) {
    const realmId = Number(realm.id);
    const realmNames = realm.names?.length ? realm.names : [realm.name].filter(Boolean);
    const entries = realm.levels?.length
      ? realm.levels
      : [{ itemLevel: realm.itemLevel ?? item.itemLevel ?? null, price: realm.price, upgradeTrack: null }];

    for (const entry of entries) {
      const parsedLevel = Number(entry.itemLevel);
      const fallbackLevel = equippable ? null : metaLevel;
      const level = Number.isFinite(parsedLevel) && parsedLevel > 0
        ? parsedLevel
        : (Number.isFinite(fallbackLevel) && fallbackLevel > 0 ? fallbackLevel : null);
      const petKey = entry.petKey || item.petKey || null;
      const key = `${item.id}|${level ?? 'unknown'}|${petKey || ''}`;
      let group = groups.get(key);
      if (!group) {
        const row = {
          ...item,
          icon: iconOf(item),
          iconUrl: iconOf(item),
          itemLevel: level,
          ...(item.petSpeciesId ? {
            petKey: petKey || `pet:${item.petSpeciesId}:${level || 0}:${entry.petBreed || item.petBreed || 0}:${entry.petQualityId || item.petQualityId || 0}`,
            petLevel: level,
            petBreed: entry.petBreed ?? item.petBreed ?? null,
            petQualityId: entry.petQualityId ?? item.petQualityId ?? null,
            quality: entry.quality || item.quality,
          } : {}),
          variantKey: `${item.id}|${level ?? '-'}|${petKey || ''}`,
          variant: { bonuses: [], modifiers: [], stats: [] },
          _variantBonuses: Array.isArray(entry.bonuses) ? entry.bonuses.slice() : [],
          upgradeTrack: entry.upgradeTrack || null,
          realms: [],
          realmCount: 0,
          inSelectedRealm: false,
          price: emptyPrice(),
          snapshot: detail.snapshot || null,
        };
        group = { row, realms: new Map(), price: emptyPrice() };
        groups.set(key, group);
      }

      const price = priceOf(entry.price);
      let mergedRealm = group.realms.get(realmId);
      if (!mergedRealm) {
        mergedRealm = {
          id: realmId,
          name: realmNames[0] || `Reino ${realmId}`,
          names: realmNames,
          price: emptyPrice(),
        };
        group.realms.set(realmId, mergedRealm);
      }
      merge(mergedRealm.price, price);
      merge(group.price, price);
      if (selectedRealmId && realmId === Number(selectedRealmId)) group.row.inSelectedRealm = true;
    }
  }

  const rows = [];
  for (const group of groups.values()) {
    const realms = [...group.realms.values()].map((realm) => ({ ...realm }));
    realms.sort((a, b) => a.price.min - b.price.min
      || String(a.name).localeCompare(String(b.name)));
    const cheapest = realms[0];
    const price = { ...group.price };
    price.min = cheapest?.price.min ?? price.min;
    if (price.min && price.median < price.min) price.median = price.min;
    price.quantity = cheapest?.price.quantity ?? 0;

    group.row.realms = realms;
    group.row.realmCount = realms.length;
    group.row.realmId = cheapest?.id ?? null;
    group.row.realmName = cheapest?.name ?? null;
    group.row.realmNames = cheapest?.names ?? [];
    group.row.price = price;
    rows.push(group.row);
  }
  return rows;
}

// Detalle de una especie de mascota a partir del índice `petcross_<cubo>.json`
// que mantiene el cron. Cada reino guarda una fila por combinación real de
// nivel/raza/calidad, así que la tabla entre reinos conserva el breed.
async function petDetailFromIndex(env, locale, speciesId, names, requestedLevel) {
  const numericId = Number(speciesId);
  if (!Number.isFinite(numericId) || numericId <= 0) return null;
  const object = await cachedObject(env, `petcross_${numericId % PET_BUCKETS}`);
  if (!object) return null;
  let stored = null;
  try {
    stored = await object.json();
  } catch {
    return null;
  }
  const byRealm = stored?.data?.[String(numericId)];
  if (!byRealm) return null;

  let pet = null;
  const metaObject = await cachedObject(env, `pet:${locale}:${numericId}`);
  if (metaObject) {
    try {
      pet = await metaObject.json();
    } catch {
      pet = null;
    }
  }
  if (!pet) {
    pet = await lookupFullLocalized(env, locale, 'pets', numericId)
      || await lookupLocalized(env, locale, 'pets', numericId);
  }

  const realmMap = names || await realmNames(env, locale);
  const realms = [];
  for (const [rawRealmId, rows] of Object.entries(byRealm)) {
    const realmId = Number(rawRealmId);
    const realm = realmMap.get(realmId);
    const levels = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 8) continue;
      const level = Number(row[0]) || 0;
      if (requestedLevel && level !== Number(requestedLevel)) continue;
      const breed = Number(row[1]) || 0;
      const qualityId = Number(row[2]) || 0;
      const price = {
        min: Number(row[3]) || 0,
        median: Number(row[4]) || 0,
        max: Number(row[5]) || 0,
        quantity: Number(row[6]) || 0,
        count: Number(row[7]) || 0,
        auctions: [],
      };
      if (!(price.quantity > 0)) continue;
      levels.push({
        itemLevel: level,
        petKey: `pet:${numericId}:${level}:${breed}:${qualityId}`,
        petBreed: breed,
        petQualityId: qualityId,
        quality: PET_QUALITIES[qualityId] || 'RARE',
        price,
        upgradeTrack: null,
      });
    }
    if (!levels.length) continue;
    realms.push({
      id: realmId,
      name: realm?.name || `Reino ${realmId}`,
      names: realm?.names || [realm?.name || `Reino ${realmId}`],
      price: emptyPrice(),
      levels,
    });
  }
  if (!realms.length) return null;
  return {
    item: {
      id: PET_ITEM_ID,
      petSpeciesId: numericId,
      name: pet?.name || `Mascota ${numericId}`,
      quality: 'RARE',
      icon: pet?.iconUrl || pet?.icon || '',
      iconUrl: pet?.iconUrl || pet?.icon || '',
      classId: 17,
      ...(pet?.type ? { subclassName: pet.type } : {}),
    },
    realms,
    snapshot: stored?.builtAt || null,
  };
}

// Último recurso cuando no existe `itemdetail:v6` para ese objeto: se usan los
// índices globales de precios y variantes para reconstruir la presencia por
// reino y los niveles reales. Las mascotas usan `petDetailFromIndex`.
async function fallbackDetail(env, locale, kind, id) {
  if (kind !== 'item') return null;
  const priceRows = await pricesForItem(env, id);
  if (!priceRows.length) return null;
  const object = await cachedObject(env, `${locale}:${id}`);
  const item = object ? await object.json() : await lookupLocalized(env, locale, 'items', id);
  if (!item) return null;
  const names = await realmNames(env, locale);
  const variantLevels = (await variantsForItem(env, id)).map((variant) => {
    const min = Number(variant[3]) || 0;
    return {
      itemLevel: Number(variant[0]) || null,
      bonuses: variant[1] || [],
      upgradeTrack: variant[7] || null,
      price: {
        min,
        median: min,
        max: min,
        quantity: Number(variant[4]) || 0,
        count: Number(variant[5]) || 0,
        auctions: [],
      },
    };
  });
  const realms = priceRows.map((row) => {
    const realmId = Number(row[0]);
    const realm = names.get(realmId);
    return {
      id: realmId,
      name: realm?.name || `Reino ${realmId}`,
      names: realm?.names || [realm?.name || `Reino ${realmId}`],
      price: priceObject(row),
      levels: variantLevels,
    };
  });
  return {
    item,
    price: mergePriceRows(priceRows),
    levels: variantLevels,
    realms,
    snapshot: null,
  };
}

export async function handleCrossLookup(request, env) {
  const url = new URL(request.url);
  const params = url.searchParams;
  const config = createConfig(env);
  const locale = resolveLocale(params.get('locale'), config.locale);

  const query = String(params.get('q') || '').trim();
  const { text, level: petQueryLevel } = parsePetQuery(query);
  const explicitLevel = Number(params.get('level'));
  const level = Number.isFinite(explicitLevel) && explicitLevel > 0
    ? explicitLevel
    : petQueryLevel;
  const selectedRealmId = Number(params.get('realm')) || null;
  const itemIds = parseIds(params.get('ids') || params.get('item'), 12);
  const speciesIds = parseIds(params.get('species') || params.get('pet'), 12);

  const requests = [
    ...itemIds.map((id) => ({ kind: 'item', id })),
    ...speciesIds.map((id) => ({ kind: 'pet', id })),
  ];
  // v6, igual que `/api/item`: los detalles v4 se calcularon con snapshots sin
  // commodities y mostraban precios viejos entre reinos. Si no hay caché v6 se
  // reconstruye desde los índices cloud frescos. Las mascotas se resuelven
  // siempre con `petcross`, así que no gastan una lectura de detalle.
  const details = await Promise.all(requests.map(({ kind, id }) => (kind === 'item'
    ? loadDetail(env, `itemdetail:v6:${locale}:${id}::::`).catch(() => null)
    : null)));

  let names = null;
  const items = [];
  for (let index = 0; index < requests.length; index += 1) {
    const { kind, id } = requests[index];
    let detail = null;
    if (kind === 'pet') {
      if (!names) names = await realmNames(env, locale);
      detail = await petDetailFromIndex(env, locale, id, names, level);
    }
    if (!detail) detail = details[index];
    if (!detail) detail = await fallbackDetail(env, locale, kind, id, names);
    if (!detail) continue;
    if (!names && detail.realms?.length) names = await realmNames(env, locale);
    items.push(...rowsFromDetail(detail, selectedRealmId));
  }

  // El índice local ya resuelve búsquedas por texto; este endpoint es el
  // respaldo para las peticiones por ids/species que llegan del botón.
  return new Response(JSON.stringify({
    items,
    query,
    level,
    itemId: itemIds[0] || 0,
    speciesId: speciesIds[0] || 0,
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
