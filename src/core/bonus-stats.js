// Tabla DB2 de ItemBonus de wago.tools: los bonus con un hijo de tipo 2 o 25
// y valor 61..64 corresponden a estadísticas terciarias.
// 61 = Velocidad, 62 = Robo de vida, 63 = Evasión, 64 = Indestructible.
// Dataset pequeño: se importa como JSON, sin pasar por el loader lazy.
import data from './data/bonus-to-stats.json' with { type: 'json' };

const { mapping: bonusToStats } = data;

const bonusIdsByStat = new Map();

for (const [bonusId, stats] of Object.entries(bonusToStats)) {
  for (const stat of stats || []) {
    const statId = Number(stat);
    if (!Number.isFinite(statId)) continue;
    if (!bonusIdsByStat.has(statId)) bonusIdsByStat.set(statId, new Set());
    bonusIdsByStat.get(statId).add(Number(bonusId));
  }
}

function statsForBonus(bonusId) {
  return bonusToStats[String(bonusId)] || [];
}

function bonusIdsForStat(statId) {
  return bonusIdsByStat.get(Number(statId)) || new Set();
}

export { bonusToStats, statsForBonus, bonusIdsForStat };
