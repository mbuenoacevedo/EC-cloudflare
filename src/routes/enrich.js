import { filterBoundItems } from './bound-filter.js';
import { cachedObject } from './cache.js';
import { loadFallbackLevels, loadItemLevels } from './level-index.js';
import { loadRealmVariants } from './realm-variant-index.js';
import { loadRealmPrices } from './realm-price-index.js';

const PET_ITEM_ID = 82800;
const PET_QUALITIES = { 1: 'POOR', 2: 'COMMON', 3: 'RARE', 4: 'EPIC', 5: 'LEGENDARY' };

// Las mascotas enjauladas comparten el objeto 82800: la especie, el nivel, la
// raza y la calidad solo existen en la subasta. El cron publica una fila por
// combinación real en `livepets_<reino>.json`.
async function loadRealmPets(env, realmId) {
  const object = await cachedObject(env, `livepets_${realmId}`);
  if (!object) return null;
  try {
    const stored = await object.json();
    return Array.isArray(stored?.data) ? stored.data : null;
  } catch {
    return null;
  }
}

// Fija precio e iLvl reales en las filas que devuelven búsqueda y categorías.
// Con dos únicas lecturas (precios del reino y niveles globales) se enriquece
// toda la lista, no solo las primeras 16 filas. Si un objeto tiene varios
// niveles reales se devuelve una fila por nivel, igual que hace la ficha.
export async function enrichRows(env, realmId, rows, locale) {
  const [prices, globalLevels, fallbackLevels, realmVariants] = await Promise.all([
    loadRealmPrices(env, realmId),
    loadItemLevels(env),
    loadFallbackLevels(env),
    loadRealmVariants(env, realmId),
  ]);
  const auctionedIds = new Set();
  for (const [id, priceRow] of Object.entries(prices || {})) {
    if (Number(priceRow?.[3]) > 0) auctionedIds.add(String(Number(id)));
  }
  const candidates = await filterBoundItems(env, locale, realmId, rows, realmVariants, auctionedIds);
  // Solo se lee el índice de mascotas si la lista trae alguna.
  const hasPets = candidates.some((row) => row
    && (row.petSpeciesId || row.petKey || Number(row.id) === PET_ITEM_ID));
  const realmPets = hasPets ? await loadRealmPets(env, realmId) : null;
  const out = [];
  for (const row of candidates) {
    if (!row || row.petSpeciesId || Number(row.id) === PET_ITEM_ID) {
      const speciesId = Number(row?.petSpeciesId)
        || Number(String(row?.petKey || '').split(':')[1]) || 0;
      const matches = speciesId && realmPets
        ? realmPets.filter((pet) => Number(pet?.[0]) === speciesId)
        : [];
      if (!matches.length) {
        out.push(row);
        continue;
      }
      // Una fila por combinación nivel/raza/calidad, con su precio en este reino.
      for (const pet of matches) {
        const level = Number(pet[1]) || 0;
        const breed = Number(pet[2]) || 0;
        const qualityId = Number(pet[3]) || 0;
        out.push({
          ...row,
          petSpeciesId: speciesId,
          petKey: `pet:${speciesId}:${level}:${breed}:${qualityId}`,
          petLevel: level,
          petBreed: breed,
          petQualityId: qualityId,
          quality: PET_QUALITIES[qualityId] || row.quality || 'RARE',
          itemLevel: null,
          variantKey: `${speciesId}|${level}|`,
          price: {
            min: Number(pet[4]) || 0,
            median: Number(pet[5]) || 0,
            max: Number(pet[6]) || 0,
            quantity: Number(pet[7]) || 0,
            count: Number(pet[8]) || 0,
            auctions: [],
          },
          levels: [{ itemLevel: level }],
          realmCount: 1,
        });
      }
      continue;
    }
    const id = Number(row.id);
    if (!Number.isFinite(id) || id <= 0) {
      out.push(row);
      continue;
    }
    // realmprice_* guarda [min, median, max, quantity, count]: el precio que
    // muestra la lista es el mínimo, igual que en el servidor original.
    const priceRow = prices?.[String(id)];
    const price = priceRow ? {
      min: Number(priceRow[0]) || 0,
      median: Number(priceRow[1]) || 0,
      max: Number(priceRow[2]) || 0,
      quantity: Number(priceRow[3]) || 0,
      count: Number(priceRow[4]) || 0,
      auctions: [],
    } : null;
    // Solo se muestra el nivel que realmente se subasta en este reino. El
    // listado global se usa únicamente si no hay variantes locales.
    const localVariants = realmVariants?.[String(id)] || [];
    const localLevels = [...new Set(localVariants
      .map((variant) => Number(variant[0]))
      .filter((level) => Number.isFinite(level) && level > 0))].sort((a, b) => a - b);
    const itemLevels = localLevels.length
      ? localLevels : (globalLevels?.[String(id)] || []);
    const base = {
      ...row,
      price,
      realmCount: price ? 1 : 0,
      levels: itemLevels.map((level) => ({ itemLevel: level })),
    };
    if (!itemLevels.length) {
      const fallbackLevel = Number(fallbackLevels?.[String(id)]);
      out.push(Number.isFinite(fallbackLevel) && fallbackLevel > 0
        ? { ...base, itemLevel: fallbackLevel } : base);
      continue;
    }
    for (const level of itemLevels) {
      out.push({ ...base, itemLevel: level });
    }
  }
  return out;
}
