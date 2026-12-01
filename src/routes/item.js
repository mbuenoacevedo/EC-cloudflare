import { createConfig, resolveLocale } from '../config.js';
import { canonicalPetKey, canonicalBreed, breedCode } from '../port/pet-breeds.js';
import { error } from '../responses.js';
import { cachedObject } from './cache.js';
import { lookupFullLocalized } from './full-item-assets.js';
import { loadFallbackLevels } from './level-index.js';
import { lookupLocalized } from './localize-assets.js';
import { pricesForItem, priceObject, mergePriceRows } from './price-index.js';
import { realmNames } from './realm-data.js';
import { variantsForItem } from './variant-index.js';

function parsePetKey(value) {
  const parts = String(value || '').split(':');
  if (parts[0] !== 'pet' || parts.length < 5) return null;
  const speciesId = Number(parts[1]);
  if (!Number.isFinite(speciesId) || speciesId <= 0) return null;
  return {
    speciesId,
    level: Number(parts[2]) || 0,
    breed: canonicalBreed(parts[3]),
    qualityId: Number(parts[4]) || 0,
  };
}

async function loadDetail(env, key) {
  const object = await cachedObject(env, key);
  if (!object) return null;
  const value = await object.json();
  if (!value || !Array.isArray(value.levels) || !Array.isArray(value.realms)) return null;
  // Algunas entradas antiguas se guardaron vacías cuando no había subastas; se
  // ignoran para que pueda usarse una versión anterior con datos reales.
  if (!value.levels.length && !value.realms.length && !value.price) return null;
  return value;
}

function replyDetail(value, bonusStat) {
  return new Response(JSON.stringify({ ...value, bonusStat, pending: false }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

// La ficha de Blizzard trae el nivel de la expansión (545, 610…). Al reconstruir
// el detalle sin caché se sustituye por el nivel real de la subasta o por el
// nivel del tooltip, igual que hace el servidor original.
function withDisplayLevel(value, level) {
  const real = Number(level);
  if (!value || !Number.isFinite(real) || real <= 0) return value;
  return {
    ...value,
    itemLevel: real,
    tooltip: value.tooltip ? { ...value.tooltip, itemLevel: real } : value.tooltip,
  };
}

const PET_ITEM_ID = 82800;
const PET_BUCKETS = 32;
const PET_QUALITIES = { 1: 'POOR', 2: 'COMMON', 3: 'RARE', 4: 'EPIC', 5: 'LEGENDARY' };

// Combina filas de `petcross_<cubo>` en un precio con la misma forma que el
// detalle normal. La mediana se pondera por subastas, porque el índice ya trae
// agregados por reino y no las pujas individuales.
function petPrice(rows) {
  let min = 0;
  let max = 0;
  let quantity = 0;
  let count = 0;
  const medians = [];
  for (const row of rows) {
    const rowMin = Number(row[3]) || 0;
    const rowMedian = Number(row[4]) || rowMin;
    const rowMax = Number(row[5]) || rowMedian;
    if (rowMin > 0 && (!min || rowMin < min)) min = rowMin;
    if (rowMax > max) max = rowMax;
    const rowQuantity = Number(row[6]) || 0;
    const rowCount = Number(row[7]) || 0;
    quantity += rowQuantity;
    count += rowCount;
    if (rowMedian > 0) medians.push([rowMedian, rowCount || rowQuantity || 1]);
  }
  let median = 0;
  if (medians.length) {
    medians.sort((a, b) => a[0] - b[0]);
    const total = medians.reduce((sum, [, weight]) => sum + weight, 0);
    let seen = 0;
    for (const [value, weight] of medians) {
      seen += weight;
      if (seen * 2 >= total) {
        median = value;
        break;
      }
    }
  }
  return { min, median, max, quantity, count, auctions: [] };
}

// Detalle de una mascota reconstruido con el índice entre reinos que mantiene
// el cron. La ficha de la jaula (82800) es genérica: especie, nivel, raza y
// calidad viven en la subasta, así que el detalle se arma desde `petcross`.
async function petDetailFromIndex(env, locale, speciesId, requestedLevel, petSpec, petKeyValue) {
  const object = await cachedObject(env, `petcross_${speciesId % PET_BUCKETS}`);
  if (!object) return null;
  let stored = null;
  try {
    stored = await object.json();
  } catch {
    return null;
  }
  const byRealm = stored?.data?.[String(speciesId)];
  if (!byRealm) return null;

  const matches = (row) => {
    if (!Array.isArray(row) || row.length < 8) return false;
    const level = Number(row[0]) || 0;
    if (requestedLevel && level !== requestedLevel) return false;
    if (petSpec) {
      // Nivel/raza/calidad a 0 significan «sin filtrar» (sugerencias y clics
      // sin variante concreta).
      if (petSpec.level > 0 && level !== petSpec.level) return false;
      if (petSpec.breed > 0 && (Number(row[1]) || 0) !== petSpec.breed) return false;
      if (petSpec.qualityId > 0 && (Number(row[2]) || 0) !== petSpec.qualityId) return false;
    }
    return true;
  };

  const names = await realmNames(env, locale);
  const realms = [];
  const levelGroups = new Map();
  const allRows = [];

  for (const [rawRealmId, rows] of Object.entries(byRealm)) {
    const realmId = Number(rawRealmId);
    const filtered = rows.filter(matches);
    if (!filtered.length) continue;
    const levels = [];
    for (const row of filtered) {
      const level = Number(row[0]) || 0;
      const breed = Number(row[1]) || 0;
      const qualityId = Number(row[2]) || 0;
      const groupKey = `${level}|${breed}|${qualityId}`;
      levels.push({
        itemLevel: level,
        petKey: `pet:${speciesId}:${level}:${breed}:${qualityId}`,
        petBreed: breed,
        petQualityId: qualityId,
        quality: PET_QUALITIES[qualityId] || 'RARE',
        price: petPrice([row]),
        upgradeTrack: null,
      });
      let group = levelGroups.get(groupKey);
      if (!group) {
        group = {
          itemLevel: level,
          petBreed: breed,
          petQualityId: qualityId,
          quality: PET_QUALITIES[qualityId] || 'RARE',
          rows: [],
          realms: 0,
        };
        levelGroups.set(groupKey, group);
      }
      group.rows.push(row);
      group.realms += 1;
    }
    const realm = names.get(realmId);
    realms.push({
      id: realmId,
      name: realm?.name || `Reino ${realmId}`,
      names: realm?.names || [realm?.name || `Reino ${realmId}`],
      price: petPrice(filtered),
      levels,
    });
    allRows.push(...filtered);
  }
  if (!realms.length) return null;
  realms.sort((a, b) => (a.price.min || Infinity) - (b.price.min || Infinity));

  const levels = [...levelGroups.values()]
    .sort((a, b) => a.itemLevel - b.itemLevel
      || a.petBreed - b.petBreed || a.petQualityId - b.petQualityId)
    .map((group) => ({
      itemLevel: group.itemLevel,
      petKey: `pet:${speciesId}:${group.itemLevel}:${group.petBreed}:${group.petQualityId}`,
      petBreed: group.petBreed,
      petQualityId: group.petQualityId,
      quality: group.quality,
      upgradeTrack: null,
      realms: group.realms,
      bonuses: [],
      price: petPrice(group.rows),
    }));

  const levelVotes = new Map();
  for (const group of levelGroups.values()) {
    levelVotes.set(group.itemLevel, (levelVotes.get(group.itemLevel) || 0) + group.realms);
  }
  const itemLevel = requestedLevel && levelVotes.has(requestedLevel)
    ? requestedLevel
    : ([...levelVotes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null);

  const metadata = await lookupFullLocalized(env, locale, 'pets', speciesId)
    || await lookupLocalized(env, locale, 'pets', speciesId);
  const primary = petSpec
    ? levels.find((row) => (petSpec.level <= 0 || row.itemLevel === petSpec.level)
      && (petSpec.breed <= 0 || row.petBreed === petSpec.breed)
      && (petSpec.qualityId <= 0 || row.petQualityId === petSpec.qualityId))
    : levels.find((row) => row.itemLevel === itemLevel) || levels[0];
  const breed = primary?.petBreed || petSpec?.breed || 0;
  const qualityId = primary?.petQualityId || 0;
  const quality = primary?.quality || PET_QUALITIES[qualityId] || 'RARE';
  const name = metadata?.name || `Mascota ${speciesId}`;
  const icon = metadata?.iconUrl || metadata?.icon || '';
  const item = {
    id: PET_ITEM_ID,
    petSpeciesId: speciesId,
    petKey: petKeyValue || primary?.petKey || null,
    petBreed: breed || null,
    petQualityId: qualityId || null,
    name,
    quality,
    icon,
    iconUrl: icon,
    classId: 17,
    subclassId: 0,
    itemLevel,
    petLevel: itemLevel,
    tooltip: {
      name,
      quality,
      subclassName: metadata?.type || '',
      binding: [
        'Mascota de batalla',
        itemLevel ? `Nivel ${itemLevel}` : '',
        breed ? `Raza ${breedCode(breed) || breed}` : '',
      ].filter(Boolean).join(' · '),
      description: [metadata?.source, metadata?.description].filter(Boolean).join(' · '),
    },
  };

  return {
    item,
    price: petPrice(allRows),
    levels,
    realms,
    snapshot: {
      snapshot: stored?.builtAt || null,
      totals: {
        auctions: allRows.reduce((sum, row) => sum + (Number(row[7]) || 0), 0),
        listedItems: realms.length,
        quantity: allRows.reduce((sum, row) => sum + (Number(row[6]) || 0), 0),
      },
      ageSeconds: 0,
      stale: false,
    },
  };
}

export async function handleItem(request, env, ctx, match) {
  const itemId = Number(match?.[1]);
  if (!Number.isFinite(itemId) || itemId <= 0) {
    return error('No hay datos para ese objeto.', 404, 'error.noItemData');
  }

  const url = new URL(request.url);
  const params = url.searchParams;
  const config = createConfig(env);
  const locale = resolveLocale(params.get('locale'), config.locale);

  const petKeyValue = canonicalPetKey(params.get('pet')) || null;
  const parsedPet = petKeyValue ? parsePetKey(petKeyValue) : null;
  const speciesId = Number(params.get('petSpecies')) || parsedPet?.speciesId || null;
  const requestedLevel = Number(params.get('ilvl')) > 0 ? Number(params.get('ilvl')) : null;
  const rawBonus = Number.parseInt(params.get('bonusStat') || '', 10);
  const bonusStat = Number.isFinite(rawBonus) && rawBonus > 0 ? rawBonus : null;

  // v6: además de evitar snapshots sin commodities, usa los precios/variantes
  // publicados por el cron en la nube.
  const key = `itemdetail:v6:${locale}:${itemId}:${speciesId || ''}:${petKeyValue || ''}`
    + `:${requestedLevel || ''}:${bonusStat || ''}`;
  const candidates = [key, key.replace(/:\d+:$/, '::')];
  for (const candidate of candidates) {
    const value = await loadDetail(env, candidate);
    if (value) return replyDetail(value, bonusStat);
  }

  // Las mascotas no tienen filas en el índice de precios por objeto (todas
  // comparten el 82800): su detalle sale del índice entre reinos.
  if (itemId === PET_ITEM_ID && speciesId) {
    const value = await petDetailFromIndex(
      env, locale, speciesId, requestedLevel, parsedPet, petKeyValue,
    );
    if (value) return replyDetail(value, bonusStat);
    return error('No hay datos para ese objeto.', 404, 'error.noItemData');
  }

  const metadata = await cachedObject(env, `${locale}:${itemId}`);
  let item = metadata
    ? await metadata.json()
    : await lookupLocalized(env, locale, 'items', itemId);
  if (!item) {
    return error('No hay datos para ese objeto.', 404, 'error.noItemData');
  }
  // Sin detalle cacheado se reconstruye la presencia real por reino desde el
  // índice global de precios y los niveles desde el índice de variantes, ambos
  // precalculados. No se inventan niveles ni bonus.
  const priceRows = await pricesForItem(env, itemId);
  const names = priceRows.length ? await realmNames(env, locale) : new Map();
  const realms = priceRows.map((row) => {
    const realmId = Number(row[0]);
    const realm = names.get(realmId);
    return {
      id: realmId,
      name: realm?.name || `Reino ${realmId}`,
      names: realm?.names || [realm?.name || `Reino ${realmId}`],
      price: priceObject(row),
      levels: [],
    };
  });
  const levels = [];
  const byLevel = new Map();
  for (const variant of await variantsForItem(env, itemId)) {
    const level = Number(variant[0]) || null;
    const key = level ?? 'unknown';
    let group = byLevel.get(key);
    if (!group) {
      group = {
        itemLevel: level,
        upgradeTrack: variant[7] || null,
        bonuses: variant[1] || [],
        realms: 0,
        min: 0,
        quantity: 0,
        count: 0,
      };
      byLevel.set(key, group);
      levels.push(group);
    }
    group.realms = Math.max(group.realms, Number(variant[6]) || 0);
    const min = Number(variant[3]) || 0;
    if (!group.min || (min && min < group.min)) group.min = min;
    group.quantity += Number(variant[4]) || 0;
    group.count += Number(variant[5]) || 0;
  }
  const pricedLevels = levels.map((group) => ({
    itemLevel: group.itemLevel,
    upgradeTrack: group.upgradeTrack,
    bonuses: group.bonuses,
    realms: group.realms,
    price: {
      min: group.min,
      median: group.min,
      max: group.min,
      quantity: group.quantity,
      count: group.count,
      auctions: [],
    },
  })).sort((a, b) => (a.itemLevel || 0) - (b.itemLevel || 0));
  if (!item.petSpeciesId) {
    if (requestedLevel) {
      item = withDisplayLevel(item, requestedLevel);
    } else {
      const fallbackLevels = await loadFallbackLevels(env);
      const realLevel = pricedLevels.find((row) => Number(row.itemLevel) > 0)?.itemLevel
        || Number(fallbackLevels?.[String(itemId)]) || null;
      item = withDisplayLevel(item, realLevel);
    }
  }
  return new Response(JSON.stringify({
    item,
    price: mergePriceRows(priceRows),
    bonusStat,
    levels: pricedLevels,
    realms,
    snapshot: null,
    pending: false,
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
