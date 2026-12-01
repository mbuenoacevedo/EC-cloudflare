// Loader lazy de los datos grandes. Los JSON de 5,5 MB y 2,7 MB viven en
// `web/data/` y se sirven como assets estáticos; NO se empaquetan en el Worker.
//
// Uso:
//   import { setCoreEnv } from './env.js';
//   import { loadCoreData } from './data-loader.js';
//
//   setCoreEnv(env);                                     // una vez por request
//   const data = await loadCoreData('level-data.json');  // env implícito
//   // o: await loadCoreData('level-data.json', env);     // env explícito
//
// `initializeCore(env)` / `preloadCoreData(env)` en `./index.js` hacen esta
// precarga y además hidratan `item-classification.js` y `shatari-levels.js`
// para que sus funciones síncronas puedan usarse sin await.
//
// La caché vive en una variable de módulo, es decir, por isolate. Si el binding
// `ASSETS` no está disponible la función devuelve `null` sin lanzar.

import { getCoreEnv } from './env.js';

const ASSET_ORIGIN = 'https://assets.local';
const cache = new Map();
const inflight = new Map();

export function primeCoreData(name, value) {
  cache.set(name, value);
  return value;
}

export function peekCoreData(name) {
  return cache.get(name);
}

export function hasCoreData(name) {
  return cache.has(name);
}

export function clearCoreData() {
  cache.clear();
}

export async function loadCoreData(name, env = getCoreEnv()) {
  if (cache.has(name)) return cache.get(name);
  if (inflight.has(name)) return inflight.get(name);

  const fetcher = env?.ASSETS?.fetch;
  if (typeof fetcher !== 'function') return null;

  const task = (async () => {
    try {
      const response = await fetcher.call(
        env.ASSETS,
        `${ASSET_ORIGIN}/data/${name}`,
      );
      if (!response?.ok) return null;
      const value = await response.json();
      cache.set(name, value);
      return value;
    } catch {
      // Sin binding / asset ausente: se degrada sin lanzar.
      return null;
    }
  })();

  inflight.set(name, task);
  try {
    return await task;
  } finally {
    inflight.delete(name);
  }
}
