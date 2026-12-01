// Punto de entrada único del core portable.
//
//   import { initializeCore } from './core/index.js';
//
//   async fetch(request, env, ctx) {
//     await initializeCore(env);   // idempotente: una vez por isolate
//     ...
//   }
//
// `initializeCore` guarda `env` (para el loader lazy), configura la caché
// Wowhead sobre KV/R2 y precarga los dos JSON grandes. Todo degrada sin lanzar
// si faltan bindings: las funciones síncronas devuelven null/false y las async
// devuelven null en lugar de datos.

import { setCoreEnv, getCoreEnv } from './env.js';
import { loadCoreData } from './data-loader.js';
import { primeClassificationData } from './item-classification.js';
import { primeShatariData } from './shatari-levels.js';
import { configureWowhead } from './wowhead-levels.js';

export async function preloadCoreData(env = getCoreEnv()) {
  setCoreEnv(env);
  const [classification, levels] = await Promise.all([
    loadCoreData('item-classification.json', env),
    loadCoreData('level-data.json', env),
  ]);
  primeClassificationData(classification);
  primeShatariData(levels);
  return {
    classificationReady: Boolean(classification),
    levelsReady: Boolean(levels),
  };
}

export function initializeWowhead(env = getCoreEnv()) {
  return configureWowhead(env);
}

export async function initializeCore(env = getCoreEnv()) {
  setCoreEnv(env);
  configureWowhead(env);
  return preloadCoreData(env);
}

export { setCoreEnv, getCoreEnv };

// Acceso por espacio de nombres para evitar colisiones entre módulos que
// comparten nombres (`variantKey`, por ejemplo).
export * as aggregator from './aggregator.js';
export * as bonusStats from './bonus-stats.js';
export * as fuzzySearch from './fuzzy-search.js';
export * as inventoryTypes from './inventory-types.js';
export * as itemClassification from './item-classification.js';
export * as itemLevels from './item-levels.js';
export * as petBreeds from './pet-breeds.js';
export * as scaledTooltip from './scaled-tooltip.js';
export * as shatariLevels from './shatari-levels.js';
export * as upgradeTracks from './upgrade-tracks.js';
export * as wowheadLevels from './wowhead-levels.js';
