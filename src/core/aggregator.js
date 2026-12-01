import { statsForBonus } from './bonus-stats.js';
import { canonicalBreed } from './pet-breeds.js';

const TOP_AUCTIONS = 10;
const PET_ITEM_ID = 82800;
const PET_QUALITIES = { 1: 'POOR', 2: 'COMMON', 3: 'RARE', 4: 'EPIC', 5: 'LEGENDARY' };

function formatCopper(value) {
  const copper = Math.max(0, Math.floor(Number(value) || 0));
  const gold = Math.floor(copper / 10_000);
  const silver = Math.floor((copper % 10_000) / 100);
  const bronze = copper % 100;
  const parts = [];

  if (gold) parts.push(`${gold.toLocaleString('es-ES')}g`);
  if (silver) parts.push(`${silver}s`);
  if (bronze || parts.length === 0) parts.push(`${bronze}c`);

  return parts.join(' ');
}

function medianOf(sortedPrices) {
  if (sortedPrices.length === 0) return 0;
  const middle = Math.floor(sortedPrices.length / 2);
  if (sortedPrices.length % 2 === 1) return sortedPrices[middle];
  return Math.round((sortedPrices[middle - 1] + sortedPrices[middle]) / 2);
}

function emptyEntry() {
  return { prices: [], quantity: 0, count: 0, top: [] };
}

function auctionFrom(raw, unitPrice, quantity, source) {
  return {
    unitPrice,
    total: unitPrice * quantity,
    quantity,
    timeLeft: raw.time_left || '',
    source,
  };
}

function addAuction(entry, raw, unitPrice, quantity, source) {
  entry.prices.push(unitPrice);
  entry.quantity += quantity;
  entry.count += 1;
  entry.top.push(auctionFrom(raw, unitPrice, quantity, source));
  if (entry.top.length > TOP_AUCTIONS * 2) {
    entry.top.sort((a, b) => a.unitPrice - b.unitPrice || a.total - b.total);
    entry.top.length = TOP_AUCTIONS;
  }
}

function finalizeEntry(entry) {
  const prices = [...entry.prices].sort((a, b) => a - b);
  const top = [...entry.top].sort((a, b) => a.unitPrice - b.unitPrice || a.total - b.total);
  return {
    min: prices[0],
    median: medianOf(prices),
    max: prices[prices.length - 1],
    quantity: entry.quantity,
    count: entry.count,
    auctions: top.slice(0, TOP_AUCTIONS),
  };
}

function variantKey(item) {
  const bonuses = (item?.bonus_lists || []).slice().sort((a, b) => a - b).join('.');
  const modifiers = (item?.modifiers || [])
    .filter((modifier) => [9, 28, 38].includes(modifier.type))
    .map((modifier) => `${modifier.type}:${modifier.value}`)
    .sort()
    .join('.');
  return `${bonuses}|${modifiers}`;
}

function petIdentity(rawItem) {
  const speciesId = Number(rawItem?.pet_species_id ?? 0);
  if (!Number.isFinite(speciesId) || speciesId <= 0) return null;
  return {
    speciesId,
    level: Number(rawItem?.pet_level ?? 0) || 0,
    breed: canonicalBreed(rawItem?.pet_breed_id ?? 0),
    qualityId: Number(rawItem?.pet_quality_id ?? 0) || 0,
  };
}

function petKey(identity) {
  if (!identity || !identity.speciesId) return '';
  return `pet:${identity.speciesId}:${identity.level}:${identity.breed}:${identity.qualityId}`;
}

function petMatches(entry, identity) {
  return String(entry?.key || '') === petKey(identity);
}

function aggregateAuctions({ realmAuctions = [], commodityAuctions = [], snapshot }) {
  const byItem = new Map();
  const byVariant = new Map();
  const byPet = new Map();
  const bonusStatItems = new Map();
  let totalAuctions = 0;
  let totalQuantity = 0;

  const groups = [
    ['realm', realmAuctions],
    ['commodity', commodityAuctions],
  ];

  for (const [source, auctions] of groups) {
    if (!Array.isArray(auctions)) continue;

    for (const raw of auctions) {
      const itemId = Number(raw.item?.id ?? raw.item);
      if (!Number.isFinite(itemId)) continue;

      const quantity = Math.max(1, Math.floor(Number(raw.quantity ?? 1)) || 1);
      const rawUnitPrice = raw.unit_price != null
        ? Number(raw.unit_price)
        : Number(raw.buyout ?? 0) / quantity;
      const unitPrice = Number.isFinite(rawUnitPrice) ? Math.max(0, Math.round(rawUnitPrice)) : 0;

      let entry = byItem.get(itemId);
      if (!entry) {
        entry = emptyEntry();
        byItem.set(itemId, entry);
      }
      addAuction(entry, raw, unitPrice, quantity, source);

      let variants = byVariant.get(itemId);
      if (!variants) {
        variants = new Map();
        byVariant.set(itemId, variants);
      }
      const bonuses = Array.isArray(raw.item?.bonus_lists) ? raw.item.bonus_lists.slice() : [];
      const stats = new Set();
      for (const bonusId of bonuses) {
        for (const stat of statsForBonus(bonusId)) {
          const statId = Number(stat);
          if (!Number.isFinite(statId)) continue;
          stats.add(statId);
          if (!bonusStatItems.has(statId)) bonusStatItems.set(statId, new Set());
          bonusStatItems.get(statId).add(itemId);
        }
      }

      const key = variantKey(raw.item);
      let variant = variants.get(key);
      if (!variant) {
        variant = {
          bonuses,
          modifiers: (raw.item?.modifiers || []).slice(),
          stats,
          ...emptyEntry(),
        };
        variants.set(key, variant);
      }
      addAuction(variant, raw, unitPrice, quantity, source);

      // Blizzard publica todas las mascotas enjauladas con el mismo ID 82800.
      // La especie, nivel, raza y calidad viajan dentro de cada subasta, así
      // que se agrupan por separado para no mostrar una única fila genérica.
      const identity = itemId === PET_ITEM_ID ? petIdentity(raw.item) : null;
      if (identity) {
        const key = petKey(identity);
        let pet = byPet.get(key);
        if (!pet) {
          pet = { ...identity, key, ...emptyEntry() };
          byPet.set(key, pet);
        }
        addAuction(pet, raw, unitPrice, quantity, source);
      }

      totalAuctions += 1;
      totalQuantity += quantity;
    }
  }

  const items = new Map();
  for (const [itemId, entry] of byItem) {
    items.set(itemId, finalizeEntry(entry));
  }

  const variants = new Map();
  for (const [itemId, entries] of byVariant) {
    variants.set(itemId, [...entries.values()]);
  }

  const pets = new Map();
  for (const [key, entry] of byPet) {
    const { speciesId, level, breed, qualityId } = entry;
    pets.set(key, {
      key,
      speciesId,
      level,
      breed,
      qualityId,
      quality: PET_QUALITIES[qualityId] || 'COMMON',
      ...finalizeEntry(entry),
    });
  }

  return {
    snapshot: snapshot || new Date().toISOString(),
    totals: {
      auctions: totalAuctions,
      listedItems: items.size,
      quantity: totalQuantity,
    },
    items,
    variants,
    pets,
    bonusStatItems,
  };
}

export {
  aggregateAuctions,
  emptyEntry,
  addAuction,
  finalizeEntry,
  variantKey,
  petIdentity,
  petKey,
  petMatches,
  PET_ITEM_ID,
  PET_QUALITIES,
  formatCopper,
  medianOf,
};
