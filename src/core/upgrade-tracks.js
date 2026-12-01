// Vías de mejora de la temporada actual (Midnight 12.1). Blizzard no publica
// el rango en /data/wow/item, pero los bonus IDs de cada subasta lo identifican
// de forma inequívoca. Wowhead muestra estos mismos rangos con los mismos IDs.

import { hasLevelModifier } from './item-levels.js';

const TRACKS = [
  {
    key: 'adventurer', label: 'Aventurero', firstBonus: 12817,
    levels: [266, 269, 272, 276, 279, 282],
  },
  {
    key: 'veteran', label: 'Veterano', firstBonus: 12825,
    levels: [279, 282, 285, 289, 292, 295],
  },
  {
    key: 'champion', label: 'Campeón', firstBonus: 12833,
    levels: [292, 295, 298, 302, 305, 308],
  },
  {
    key: 'hero', label: 'Héroe', firstBonus: 12841,
    levels: [305, 308, 311, 315, 318, 321],
  },
  {
    key: 'myth', label: 'Mítico', firstBonus: 12849,
    // Los tres últimos son botines especiales (Mítico 7/6, 8/6 y 9/6).
    levels: [318, 321, 324, 328, 331, 334, 337, 340, 344],
  },
];

function labelFor(track, rank, itemLevel) {
  if (!Number.isFinite(rank) || rank < 1) return null;
  return {
    key: track.key,
    label: `${track.label} ${rank}/6`,
    rank,
    itemLevel: Number.isFinite(itemLevel) ? itemLevel : (track.levels[rank - 1] || null),
  };
}

function upgradeTrackFor({ bonuses = [], itemLevel = null } = {}) {
  const ids = (Array.isArray(bonuses) ? bonuses : [])
    .map(Number)
    .filter((id) => Number.isFinite(id));

  for (const id of ids) {
    for (const track of TRACKS) {
      const rank = id - track.firstBonus + 1;
      if (rank < 1 || rank > 8) continue;
      // 12817 también aparece en objetos antiguos: solo es Aventurero de la
      // temporada actual cuando el nivel resuelto encaja con esa vía.
      if (track.key === 'adventurer' && !(itemLevel >= 266 && itemLevel <= 282)) continue;
      return labelFor(track, rank, itemLevel);
    }
  }
  return null;
}

function upgradeTrackLabel(track) {
  return track?.label || '';
}

// Helper que server.js definía localmente. El modificador 28 fija el nivel
// escalado de la subasta: en ese caso los bonuses de rareza no describen una
// vía de mejora y no deben etiquetarse como una temporada superior.
function trackForVariant(variant, level = null) {
  if (hasLevelModifier(variant)) return null;
  return upgradeTrackFor({ bonuses: variant?.bonuses, itemLevel: level });
}

export { upgradeTrackFor, upgradeTrackLabel, trackForVariant, TRACKS };
