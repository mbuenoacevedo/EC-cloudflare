import { createConfig, resolveLocale } from '../config.js';
import {
  applyScaledValues, fetchWowheadTooltip, parseTooltip,
} from '../core/scaled-tooltip.js';
import { breedCode, canonicalBreed, canonicalPetKey } from '../port/pet-breeds.js';
import { error } from '../responses.js';
import { cachedObject } from './cache.js';
import { loadFallbackLevels } from './level-index.js';
import {
  lookupFullLocalized, lookupIconAsset,
} from './full-item-assets.js';
import { lookupLocalized } from './localize-assets.js';
import { variantsForRealmItem } from './realm-variant-index.js';
import { lookupTooltipHtml } from './tooltip-index.js';
import { variantsForItem } from './variant-index.js';

const PET_QUALITIES = { 1: 'POOR', 2: 'COMMON', 3: 'RARE', 4: 'EPIC', 5: 'LEGENDARY' };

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

function parseIds(value) {
  return String(value || '').split(/[:,]/)
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isFinite(id) && id > 0);
}

async function iconUrl(env, id, fallback) {
  const object = await cachedObject(env, `iconid:${id}`);
  if (object) {
    const value = await object.json();
    if (typeof value === 'string' && value) return value;
  }
  return await lookupIconAsset(env, id) || fallback || '';
}

// El original infiere los bonus IDs de la variante local cuando el navegador
// no los envía (filas antiguas o resultados entre reinos). Solo mira la
// instantánea del reino solicitado: si ese reino no subasta el objeto, Wowhead
// recibe el tooltip sin bonus (por ejemplo Darkmoon muestra «Mítico» y no la
// variante de buscador de bandas del índice global).
async function inferBonusIds(env, itemId, level, realmId) {
  if (!level || level <= 0) return [];
  if (realmId) {
    const local = await variantsForRealmItem(env, realmId, itemId);
    const match = local
      .filter((row) => Number(row[0]) === Number(level))
      .sort((a, b) => (Number(b[2]) || 0) - (Number(a[2]) || 0))[0];
    return (match?.[1] || []).map(Number).filter((id) => id > 0);
  }
  const global = await variantsForItem(env, itemId);
  const match = global
    .filter((row) => Number(row[0]) === Number(level))
    .sort((a, b) => (Number(b[5]) || 0) - (Number(a[5]) || 0))[0];
  return (match?.[1] || []).map(Number).filter((id) => id > 0);
}

export async function handleItemTooltip(request, env, ctx, match) {
  const itemId = Number(match?.[1]);
  if (!Number.isFinite(itemId) || itemId <= 0) {
    return error('No hay datos para ese objeto.', 404, 'error.notFound');
  }

  const url = new URL(request.url);
  const params = url.searchParams;
  const config = createConfig(env);
  const locale = resolveLocale(params.get('locale'), config.locale);
  const bonusIds = parseIds(params.get('bonus'));
  const requested = Number(params.get('ilvl'));
  const rawRealmId = Number(params.get('realm'));
  const realmId = Number.isFinite(rawRealmId) && rawRealmId > 0 ? rawRealmId : null;

  const petKeyValue = canonicalPetKey(params.get('pet'));
  const petIdentity = petKeyValue ? parsePetKey(petKeyValue) : null;
  if (itemId === 82800 && (petKeyValue || params.get('petSpecies'))) {
    const speciesId = petIdentity?.speciesId || Number(params.get('petSpecies')) || null;
    const object = speciesId ? await cachedObject(env, `pet:${locale}:${speciesId}`) : null;
    const pet = object
      ? await object.json()
      : await lookupFullLocalized(env, locale, 'pets', speciesId)
        || await lookupLocalized(env, locale, 'pets', speciesId);
    if (!pet) return error('No hay datos para ese objeto.', 404, 'error.notFound');
    const petQuality = petIdentity && PET_QUALITIES[petIdentity.qualityId]
      ? PET_QUALITIES[petIdentity.qualityId] : 'RARE';
    const petParts = [
      'Mascota de batalla',
      petIdentity?.level ? `Nivel ${petIdentity.level}` : '',
      petIdentity?.breed ? `Raza ${breedCode(petIdentity.breed) || petIdentity.breed}` : '',
    ].filter(Boolean).join(' · ');
    return new Response(JSON.stringify({
      item: {
        id: 82800,
        petKey: petKeyValue || '',
        name: pet.name,
        quality: petQuality,
        icon: pet.iconUrl || '',
        iconUrl: pet.iconUrl || '',
        tooltip: {
          name: pet.name,
          quality: petQuality,
          subclassName: pet.type || '',
          binding: petParts,
          description: [pet.source, pet.description].filter(Boolean).join(' · '),
        },
      },
      locale,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const object = await cachedObject(env, `${locale}:${itemId}`);
  const item = object
    ? await object.json()
    : await lookupFullLocalized(env, locale, 'items', itemId)
      || await lookupLocalized(env, locale, 'items', itemId);
  if (!item) return error('No hay datos para ese objeto.', 404, 'error.notFound');
  // Sin `ilvl` explícito se usa el nivel subastado en el reino, no el nivel base
  // de /data/wow/search. Ese 545/610 era el que se veía en algunas fichas.
  let resolvedLevel = Number.isFinite(requested) && requested > 0 ? requested : null;
  const firstLevel = (rows) => (rows || [])
    .map((row) => Number(row[0]))
    .find((level) => Number.isFinite(level) && level > 0) || null;
  if (!resolvedLevel && realmId) {
    resolvedLevel = firstLevel(await variantsForRealmItem(env, realmId, itemId));
  }
  if (!resolvedLevel) resolvedLevel = firstLevel(await variantsForItem(env, itemId));
  if (!resolvedLevel) {
    let fallbackLevels = null;
    if (Number(item.tooltip?.itemLevel) > 0) {
      resolvedLevel = Number(item.tooltip.itemLevel);
    } else {
      fallbackLevels = await loadFallbackLevels(env);
      const fallbackLevel = Number(fallbackLevels?.[String(itemId)]);
      resolvedLevel = Number.isFinite(fallbackLevel) && fallbackLevel > 0
        ? fallbackLevel : (Number(item.itemLevel) > 0 ? Number(item.itemLevel) : null);
    }
  }
  const itemWithIcon = {
    ...item,
    iconUrl: await iconUrl(env, itemId, item.iconUrl || item.icon || ''),
    itemLevel: resolvedLevel,
  };
  // El HTML de Wowhead ya se pide con el nivel real, pero la ficha estructurada
  // conservaba el nivel base de la expansión. Se alinea con `itemLevel` para que
  // el fallback sin HTML y cualquier cliente que lea `tooltip.itemLevel` muestren
  // el mismo nivel que la subasta.
  if (itemWithIcon.tooltip && Number(resolvedLevel) > 0) {
    itemWithIcon.tooltip = { ...itemWithIcon.tooltip, itemLevel: Number(resolvedLevel) };
  }
  const effectiveBonusIds = bonusIds.length
    ? bonusIds : await inferBonusIds(env, itemId, resolvedLevel, realmId);
  if (effectiveBonusIds.length) itemWithIcon._variantBonuses = effectiveBonusIds;
  const track = params.get('track');
  if (track) itemWithIcon.upgradeTrack = track;

  // Igual que el servidor original: Wowhead se consulta en vivo con el nivel y
  // los bonus IDs de la subasta. El mismo HTML saneado escala la ficha de
  // Blizzard y se muestra como tooltip. Los cubos precalculados solo se usan
  // si Wowhead no responde, para no perder el tooltip en los objetos calientes.
  if (resolvedLevel > 0 && itemId !== 82800) {
    let html = null;
    let values = null;
    const live = await fetchWowheadTooltip(itemId, resolvedLevel, locale, effectiveBonusIds);
    if (live) {
      html = live.html;
      values = live.values;
    }
    if (!html) {
      html = await lookupTooltipHtml(env, locale, itemId, resolvedLevel, effectiveBonusIds);
      if (html) values = parseTooltip(html);
    }
    if (html) {
      if (values) itemWithIcon.tooltip = applyScaledValues(itemWithIcon.tooltip, values, locale);
      itemWithIcon.wowheadHtml = html;
    }
  }

  return new Response(JSON.stringify({ item: itemWithIcon, locale }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
