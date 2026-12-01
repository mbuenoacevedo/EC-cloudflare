// Cálculo local de nivel siguiendo el mismo orden de bonus DB2 que Shatari
// (itemKey.js). Se usa como referencia para descartar los bonus ID del
// modificador 28 que no corresponden al nivel real de la subasta.
//
// `level-data.json` (2,7 MB) se sirve desde `web/data/` y se carga con el
// loader lazy. `compute()` sigue siendo síncrono: lee el estado precargado por
// `preloadCoreData(env)` / `ensureShatariData(env)`. Antes de la precarga las
// tablas están vacías y `compute()` devuelve `null`.

import { loadCoreData } from './data-loader.js';
import { getCoreEnv } from './env.js';

let levelData = {};
let curves = {};
let eras = [];
let items = {};

// Se exporta como objeto mutable: las referencias importadas siguen viendo los
// datos después de la precarga (equivalente al `const` deloriginal).
export const levelDeltas = {};

const PLAYER_LEVEL_CAP = 90;

export function primeShatariData(DATA) {
  if (!DATA || typeof DATA !== 'object') return false;
  levelData = DATA.levelData || {};
  curves = DATA.curves || {};
  eras = Array.isArray(DATA.eras) ? DATA.eras : [];
  items = DATA.items || {};
  for (const key of Object.keys(levelDeltas)) delete levelDeltas[key];
  Object.assign(levelDeltas, DATA.levelDeltas || {});
  return true;
}

export async function ensureShatariData(env = getCoreEnv()) {
  if (Object.keys(items).length) return true;
  return primeShatariData(await loadCoreData('level-data.json', env));
}

function curveAt(curveId, x) {
  const points = curves[curveId];
  if (!points?.length) return 0;
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    if (x < points[i][0]) {
      const pct = (x - points[i - 1][0]) / (points[i][0] - points[i - 1][0]);
      return points[i - 1][1] + pct * (points[i][1] - points[i - 1][1]);
    }
  }
  return points.at(-1)[1];
}

function sortedEntries(dict, bonusIds) {
  return bonusIds
    .map((id) => dict[id])
    .filter(Boolean)
    .sort((a, b) => b[0] - a[0]);
}

// Nivel resultante de aplicar solo `bonus_lists` y el nivel de jugador (modificador 9).
// El modificador 28 no entra aquí: es un ContentTuningID, no una lista de bonus.
function compute(itemId, bonuses = [], playerLevel = PLAYER_LEVEL_CAP) {
  const base = items[String(itemId)] || items[itemId];
  if (!base) return null;

  let result = Number(base[0]) || 0;
  let era = Number(base[1]) || 0;
  const eraAdjust = {};
  const bonusIds = (Array.isArray(bonuses) ? bonuses : [])
    .map(Number).filter((id) => Number.isFinite(id) && id > 0);
  const level = Number.isFinite(Number(playerLevel)) && Number(playerLevel) > 0
    ? Number(playerLevel) : PLAYER_LEVEL_CAP;

  // Set de nivel heredado (tipo 42).
  const legacySet = sortedEntries(levelData.legacySet || {}, bonusIds)[0];
  if (legacySet) result = legacySet[1];

  // Curva de nivel por jugador (tipo 13).
  const tuning = sortedEntries(levelData.contentTuning || {}, bonusIds)[0];
  if (tuning) {
    result = Math.round(curveAt(tuning[1], Math.min(level, tuning[2] || level)));
  }

  // Ajustes heredados (tipo 1).
  for (const bonusId of bonusIds) {
    if (levelData.legacyAdjust?.[bonusId]) result += levelData.legacyAdjust[bonusId];
  }

  // Configuración de escalado de objeto (tipo 49).
  const scaling = sortedEntries(levelData.itemScalingSet || {}, bonusIds)[0];
  if (scaling) {
    result = (scaling[2] ? Math.round(curveAt(scaling[2], scaling[1] || result)) : scaling[1]) + scaling[3];
    era = scaling[4];
  }

  // Curva por era (tipo 48).
  for (const bonusId of bonusIds) {
    const row = levelData.eraCurveSet?.[bonusId];
    if (!row) continue;
    result = Math.round(curveAt(row[0], row[1] || result));
    era = row[2];
  }

  // Escalado por nivel de drop (tipo 51).
  const byPlayer = sortedEntries(levelData.itemScalingSetByPlayer || {}, bonusIds)[0];
  if (byPlayer) {
    result = (byPlayer[2] ? Math.round(curveAt(byPlayer[2], byPlayer[1] || level)) : byPlayer[1]) + byPlayer[3];
    era = byPlayer[4];
  }

  // Ajuste por era (tipo 52).
  for (const bonusId of bonusIds) {
    const [amount, fallback, checkEra] = levelData.eraAdjust?.[bonusId] || [];
    if (checkEra === undefined) continue;
    if (checkEra > era) {
      eraAdjust[checkEra] = (eraAdjust[checkEra] || 0) + amount;
      if (era === 0) eraAdjust[2] = (eraAdjust[2] || 0) + 4;
    } else result += checkEra < era ? fallback : amount;
  }

  // Ajuste final (tipo 53).
  const adjust = sortedEntries(levelData.adjust || {}, bonusIds)[0];
  if (adjust) result += adjust[1];

  for (const eraData of eras) {
    const [id, , curveId, target] = eraData;
    if (id > era && curveId && curves[curveId]?.length) {
      result = Math.round(curveAt(curveId, result));
    }
    result += eraAdjust[id] || 0;
    if (target) break;
  }

  return Math.max(1, Math.round(result));
}

function localDelta(bonusIds) {
  return bonusIds.reduce((total, id) => total + (levelDeltas[id] || 0), 0);
}

function baseLevel(itemId) {
  const base = items[String(itemId)] || items[itemId];
  return base ? Number(base[0]) || null : null;
}

export { compute, curveAt, localDelta, baseLevel };
