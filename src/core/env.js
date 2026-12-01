// Estado de inicialización compartido por los módulos de `src/core`.
//
// Patrón de uso (worker.js no se modifica desde este port; el llamador debe
// añadir estas dos líneas al entrar en `fetch`/`scheduled`):
//
//   import { setCoreEnv } from './core/env.js';
//   import { initializeCore } from './core/index.js';
//
//   async fetch(request, env, ctx) {
//     setCoreEnv(env);                       // Binding ASSETS para el loader lazy
//     await initializeCore(env);             // opcional: precarga + caché Wowhead
//     ...
//   }
//
// También se puede pasar `env` explícitamente a cada función async
// (`loadCoreData(name, env)`, `ensureClassificationData(env)`, ...). El módulo
// no lanza si no hay entorno: las funciones degradan a datos vacíos / null.

let coreEnv = null;

export function setCoreEnv(env) {
  coreEnv = env || null;
  return coreEnv;
}

export function getCoreEnv() {
  return coreEnv;
}
