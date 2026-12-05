import legacyBonuses from './data/legacy-level-bonuses.json' with { type: 'json' };
import gems from './data/gem-levels.json' with { type: 'json' };
import * as wowheadLevels from './wowhead-levels.js';
import * as shatariLevels from './shatari-levels.js';

const LEGACY_LEVEL_BONUSES = new Set(legacyBonuses.ids);
const GEM_LEVELS = new Map(Object.entries(
  gems.levels || {},
).map(([id, level]) => [Number(id), Number(level)]));

// Wowhead sigue mostrando el nivel anterior a la compresión (577) para el
// bonus de estas barajas de la Luna Negra, pero DB2 y el tooltip del juego
// muestran 80. Es un caso puntual: no se aplica el cálculo DB2 a todos los
// objetos porque en muchos antiguos daría niveles distintos a los verificados.
const SQUISHED_DISPLAY_BONUSES = new Set([13670]);

function finiteLevel(value) {
  const level = Number(value);
  return Number.isFinite(level) && level > 0 ? level : null;
}

const GEM_CLASS_ID = 3;

// `/data/wow/item` da a las gemas el nivel de la expansión (580, 595, 385…),
// pero el tooltip dentro del juego y en Wowhead muestra su nivel real (80, 85,
// 72…). Ese valor no está en DB2: se lee del tooltip sin bonus IDs.
function displayLevelForItem(item = {}) {
  if (Number(item.classId) !== GEM_CLASS_ID) return null;
  const id = Number(item.id);
  // El dataset se genera desde el tooltip de Wowhead (scripts/generate-gem-levels.js)
  // para no depender de la red al abrir una categoría con cientos de gemas.
  const local = finiteLevel(GEM_LEVELS.get(id));
  if (local) return local;
  // Objetos nuevos todavía no incluidos en el dataset.
  return finiteLevel(wowheadLevels.getCachedLevel(id, []));
}

// El modificador 28 de la subasta es un ContentTuningID, no una lista de bonus.
// Durante un tiempo lo tratamos como si fuera un bonus list porque en muchos
// objetos coincidía con el ID que Wowhead usa para calcular el nivel, pero eso
// hace que las variantes con bonus reales de la temporada actual se muestren
// con un nivel inventado (por ejemplo 83 en vez de 266 en la Cuchilla Luzalba).
const LEVEL_MODIFIER_TYPE = 28;

function levelModifiers(variant = {}) {
  return (Array.isArray(variant.modifiers) ? variant.modifiers : [])
    .map((modifier) => ({ type: Number(modifier?.type), value: Number(modifier?.value) }))
    .filter((modifier) => modifier.type === LEVEL_MODIFIER_TYPE
      && Number.isFinite(modifier.value) && modifier.value > 0);
}

function hasLevelModifier(variant = {}) {
  return levelModifiers(variant).length > 0;
}

function modifierBonusIds(variant = {}) {
  return [...new Set(levelModifiers(variant).map((modifier) => modifier.value))]
    .sort((a, b) => a - b);
}

// Bonus IDs reales de la subasta (`bonus_lists`). Son los que fijan el nivel
// cuando el objeto pertenece a una vía de mejora o a la temporada actual.
function levelBonusIds(variant = {}) {
  return (Array.isArray(variant.bonuses) ? variant.bonuses : [])
    .map(Number).filter((id) => Number.isFinite(id) && id > 0);
}

// Misma firma que la clave de variante del agregador: bonuses ordenados y
// modificadores que afectan al nivel (tipo 9, 28 y 38).
function variantKey(variant = {}) {
  const bonuses = Array.isArray(variant.bonuses)
    ? variant.bonuses.slice().sort((a, b) => a - b).join('.')
    : '';
  const modifiers = (Array.isArray(variant.modifiers) ? variant.modifiers : [])
    .filter((modifier) => [9, LEVEL_MODIFIER_TYPE, 38].includes(Number(modifier.type)))
    .map((modifier) => `${modifier.type}:${modifier.value}`)
    .sort()
    .join('.');
  return `${bonuses}|${modifiers}`;
}

// Objetos antiguos: los bonos de `legacy-level-bonuses.json` (tabla ItemBonus
// de wago.tools) no llevan delta de nivel, pero el modificador de tipo 9 de la
// subasta es el nivel real. El valor se topa en 80, como en el juego.
function legacyModifierLevel(variant = {}) {
  const bonuses = Array.isArray(variant.bonuses) ? variant.bonuses : [];
  if (!bonuses.length || !bonuses.every((bonus) => LEGACY_LEVEL_BONUSES.has(Number(bonus)))) {
    return null;
  }
  for (const modifier of Array.isArray(variant.modifiers) ? variant.modifiers : []) {
    if (Number(modifier.type) !== 9) continue;
    const value = Number(modifier.value);
    if (Number.isFinite(value) && value > 0) return Math.min(value, 80);
  }
  return null;
}

// El tooltip de Wowhead sin `ilvl` resuelve el nivel real de una combinación
// de bonus IDs cuando NO se le pasa el ContentTuningID del modificador 28.
// `resolveItemLevel` solo consulta la caché ya precargada para que la
// construcción de filas siga siendo síncrona.
function resolveItemLevel(baseLevel, variant = {}, itemId = null, tooltipLevel = null, classId = null) {
  const legacy = legacyModifierLevel(variant);
  if (legacy) return legacy;

  const bonuses = levelBonusIds(variant);
  if (itemId && bonuses.some((id) => SQUISHED_DISPLAY_BONUSES.has(id))) {
    const squished = finiteLevel(shatariLevels.compute(itemId, bonuses));
    if (squished) return squished;
  }
  const modifierIds = modifierBonusIds(variant);
  if (!itemId) return null;

  const gemLevel = displayLevelForItem({ id: itemId, classId });
  const actual = bonuses.length ? wowheadLevels.getCachedLevel(itemId, bonuses) : null;
  if (!modifierIds.length) return actual || gemLevel || null;

  const modifier = wowheadLevels.getCachedLevel(itemId, modifierIds);
  // Cosméticos y objetos sin bonus lists: el ContentTuningID no cambia el nivel.
  if (!bonuses.length) return finiteLevel(tooltipLevel) || finiteLevel(baseLevel);

  // Los bonus lists de la temporada actual dan un nivel válido (253, 266…).
  // Los objetos más antiguos devuelven el nivel previo a la compresión (668,
  // 629…), y los escalados por nivel de jugador dan valores bajos (1, 14, 74…):
  // en esos dos casos manda el nivel del modificador 28 que ya teníamos.
  if (actual && actual >= 101 && actual <= 400) return actual;
  return modifier || finiteLevel(tooltipLevel);
}

// Recoge los pares objeto+bonos que Wowhead debe resolver. Además del nivel se
// precarga la ligadura de la variante: la ficha base de Blizzard dice «ligado
// al recogerlo» para objetos cuyos bonus IDs los convierten en BoE, y sin ese
// dato el filtro BoP ocultaría subastas reales de la raid actual.
async function prewarmVariantLevels(variantsByItem, cap = 150) {
  const modifierPairs = [];
  const actualPairs = [];
  for (const [itemId, variants] of variantsByItem || []) {
    if (!Number.isFinite(Number(itemId))) continue;
    for (const variant of variants || []) {
      const bonuses = levelBonusIds(variant);
      if (!bonuses.length) continue;
      const modifierIds = modifierBonusIds(variant);
      if (modifierIds.length) modifierPairs.push({ itemId: Number(itemId), bonuses: modifierIds });
      actualPairs.push({ itemId: Number(itemId), bonuses });
    }
  }
  // Intercalamos para que una categoría grande no agote el cupo solo con los
  // bonus reales y deje sin resolver los niveles comprimidos del modificador.
  const pairs = [];
  for (let index = 0; index < Math.max(modifierPairs.length, actualPairs.length); index++) {
    if (modifierPairs[index]) pairs.push(modifierPairs[index]);
    if (actualPairs[index]) pairs.push(actualPairs[index]);
  }
  return wowheadLevels.prewarmPairs(pairs, cap, true);
}

function variantsByItem(items, snapshot) {
  const result = new Map();
  for (const item of items || []) {
    const id = Number(item?.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    const variants = snapshot?.variants?.get(id) || snapshot?.variants?.get(String(id));
    if (variants?.length) result.set(id, variants);
  }
  return result;
}

export {
  resolveItemLevel,
  displayLevelForItem,
  prewarmVariantLevels,
  variantsByItem,
  variantKey,
  legacyModifierLevel,
  hasLevelModifier,
  levelBonusIds,
  modifierBonusIds,
  LEGACY_LEVEL_BONUSES,
  GEM_LEVELS,
  SQUISHED_DISPLAY_BONUSES,
};
