import { getItemInfoAsync } from '../core/item-classification.js';
import { lookupFullLocalized } from './full-item-assets.js';
import { loadRealmVariants } from './realm-variant-index.js';
import { variantsForItem } from './variant-index.js';

const BIND_ON_PICKUP_TYPES = new Set(['ON_ACQUIRE', 'BIND_ON_PICKUP']);
const BIND_ON_PICKUP_TEXT = /on[ _-]?acquire|binds?\s+when\s+picked\s+up|\bpick(?:ed)?\s+up\b|recoger/i;
const EQUIPPED_BINDINGS = new Set(['EQUIPPED', 'UNKNOWN']);

function variantBinding(variant, global) {
  return String(variant?.[global ? 8 : 3] || '').toUpperCase();
}

function isBoundMetadata(item) {
  if (!item) return false;
  if (item.isBoundOnPickup === true || item.tooltip?.isBoundOnPickup === true) return true;
  if (BIND_ON_PICKUP_TYPES.has(String(item.tooltip?.bindingType || ''))) return true;
  return BIND_ON_PICKUP_TEXT.test(String(item.tooltip?.binding || ''));
}

// Reproduce `filterBoundOnPickup` del servidor original sin pedir fichas a
// Blizzard en la petición: DB2 (`item-classification.json`) decide qué objetos
// son BoP, y los metadatos completos solo se consultan para los dudosos.
// Cualquier objeto con subastas reales se conserva; el bonus BoE de la raid se
// marca para que el tooltip no muestre «ligado al recogerlo».
export async function filterBoundItems(env, locale, realmId, rows, realmVariants = null,
  auctionedIds = null) {
  const activeLocale = locale || env.BLIZZARD_LOCALE || 'en_US';
  const localIndex = realmId
    ? (realmVariants || await loadRealmVariants(env, realmId)) : null;
  const out = [];
  for (const row of rows || []) {
    if (!row || row.petKey || row.petSpeciesId || Number(row.id) === 82800) {
      out.push(row);
      continue;
    }
    const id = Number(row.id);
    if (!Number.isFinite(id) || id <= 0) {
      out.push(row);
      continue;
    }
    let variants = localIndex?.[String(id)] || [];
    const global = !realmId;
    if (!variants.length && global) variants = await variantsForItem(env, id);
    if (variants.length) {
      const bindings = variants.map((variant) => variantBinding(variant, global));
      if (bindings.includes('PICKUP') && !bindings.some((binding) => EQUIPPED_BINDINGS.has(binding))) {
        // Estas variantes vienen de un snapshot, es decir, de subastas reales.
        // Como `markAuctionedRows` del original, se marcan como UNKNOWN en vez
        // de descartarlas por un binding PICKUP de Wowhead/wago.
        out.push({ ...row, _variantBinding: 'UNKNOWN' });
        continue;
      }
      const equipped = bindings.some((binding) => binding === 'EQUIPPED');
      out.push({ ...row, _variantBinding: equipped ? 'EQUIPPED' : 'UNKNOWN' });
      continue;
    }
    const info = await getItemInfoAsync(id, env);
    if (info) {
      // La tabla DB2 es la fuente autoritativa de `bonding`. Consultar además
      // la ficha completa por objeto agotaba el límite de subpeticiones del
      // Worker al recorrer una categoría completa.
      if (info.isBoundOnPickup) {
        // Igual que `markAuctionedRows` del original: una subasta real convierte
        // un objeto BoP en UNKNOWN, no en un objeto oculto.
        if (auctionedIds?.has(String(id))) {
          out.push({ ...row, _variantBinding: 'UNKNOWN' });
        }
        continue;
      }
      out.push(row);
      continue;
    }
    const meta = await lookupFullLocalized(env, activeLocale, 'items', id);
    if (isBoundMetadata(meta)) {
      if (auctionedIds?.has(String(id))) {
        out.push({ ...row, _variantBinding: 'UNKNOWN' });
      }
      continue;
    }
    out.push(row);
  }
  return out;
}
