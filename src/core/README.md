# `src/core/**` — lógica pura portada a ES modules

Port de la lógica pura de `EC/src` a módulos ES para Cloudflare Workers.
Sin `require`, sin `node:fs` / `node:os` / `node:path` y sin `Buffer`.

## Inicialización

Los dos datasets grandes **no se empaquetan** en el Worker: se sirven desde
`web/data/` y se leen con `env.ASSETS.fetch('https://assets.local/data/<archivo>')`.

```js
import { initializeCore } from './core/index.js';

export default {
  async fetch(request, env, ctx) {
    await initializeCore(env); // idempotente por isolate
    // ...
  },
};
```

`initializeCore(env)` hace tres cosas:

1. `setCoreEnv(env)` — guarda `env` en una variable de módulo (`src/core/env.js`).
2. `configureWowhead(env)` — elige el binding de caché para Wowhead.
3. `preloadCoreData(env)` — obtiene y cachea `item-classification.json` y
   `level-data.json`, e hidrata `item-classification.js` y `shatari-levels.js`.

También se puede pasar `env` explícitamente a cualquier función async
(`loadCoreData(name, env)`, `ensureClassificationData(env)`,
`ensureShatariData(env)`). Sin binding `ASSETS`, el loader devuelve `null` sin
lanzar; sin binding de caché, Wowhead funciona solo en memoria.

Orden de bindings para la caché de Wowhead: `WOWHEAD_CACHE` (KV),
`LEVEL_CACHE` (KV), `STATE` (KV), `ITEMS` (R2), `SNAPSHOTS` (R2).
Para usar otro nombre, basta con pasar un `env` con `WOWHEAD_CACHE` apuntando a
la KV deseada. `configureWowhead(env)` devuelve el binding elegido o `null`.

## Datasets

| Archivo | Destino | Uso |
| --- | --- | --- |
| `item-classification.json` (5,5 MB) | `web/data/` | loader lazy |
| `level-data.json` (2,7 MB) | `web/data/` | loader lazy |
| `bonus-to-stats.json` | `src/core/data/` | import JSON |
| `gem-levels.json` | `src/core/data/` | import JSON |
| `legacy-level-bonuses.json` | `src/core/data/` | import JSON |
| `category-layout.json` | `src/core/data/` | import JSON |
| `category-labels.json` | `src/core/data/` | import JSON |

`node scripts/port-core.mjs` recopia todos los datasets desde el proyecto original.

## Exports

### `aggregator.js`
`aggregateAuctions`, `emptyEntry`, `addAuction`, `finalizeEntry`, `variantKey`,
`petIdentity`, `petKey`, `petMatches`, `PET_ITEM_ID`, `PET_QUALITIES`,
`formatCopper`, `medianOf`.

`variantKey` filtra los modificadores 9, 28 y 38; las mascotas usan la clave
canónica `pet:especie:nivel:raza:calidad` con `PET_ITEM_ID = 82800`.

### `bonus-stats.js`
`bonusToStats`, `statsForBonus`, `bonusIdsForStat`.

### `fuzzy-search.js`
`normalize`, `tokenSimilarity`.

### `inventory-types.js`
`INVENTORY_TYPES`, `INVENTORY_CODES`, `isValidInventoryType`.

### `pet-breeds.js`
`breedCode`, `canonicalBreed`, `canonicalPetKey`, `BREED_CODES`.

### `item-classification.js`
`getItemInfo`, `iconUrl`, `matchesCategory`, `isListedUnboundItem`,
`INVENTORY_CODES`, más `primeClassificationData`, `ensureClassificationData`,
`getItemInfoAsync`, `isListedUnboundItemAsync`.

### `shatari-levels.js`
`compute`, `curveAt`, `localDelta`, `baseLevel`, `levelDeltas`, más
`primeShatariData`, `ensureShatariData`.

### `item-levels.js`
`resolveItemLevel`, `displayLevelForItem`, `prewarmVariantLevels`,
`variantsByItem`, `variantKey`, `legacyModifierLevel`, `hasLevelModifier`,
`levelBonusIds`, `modifierBonusIds`, más las constantes `LEGACY_LEVEL_BONUSES`,
`GEM_LEVELS`, `SQUISHED_DISPLAY_BONUSES`.

Las gemas conservan su nivel real, el bonus 13670 se resuelve con
`shatariLevels.compute()` (Darkmoon 80) y la resolución sigue siendo síncrona
usando solo caché ya precargada.

### `upgrade-tracks.js`
`upgradeTrackFor`, `upgradeTrackLabel`, `TRACKS`, `trackForVariant`.

`trackForVariant(variant, level)` es el helper que `server.js` definía localmente:
devuelve `null` cuando la variante tiene modificador de nivel 28.

### `wowhead-levels.js`
`configureWowhead`, `getCached`, `getCachedLevel`, `getCachedLevelAsync`,
`getCachedBinding`, `getCachedBindingAsync`, `fetchLevel`, `prewarm`,
`prewarmPairs`, `hasCachedLevel`, `hasCachedTooltip`, `bonusKey`, `levelKey`,
`invalidate`.

Clave de caché `${itemId}|${bonusIdsOrdenados.join(':')}`, TTL de acierto 24 h,
TTL de fallo 5 min. `binding === undefined` (entrada antigua sin ligadura) se
distingue de `null` (sin ligadura resuelta) al serializar: `undefined` se omite
del JSON y `null` se conserva.

### `scaled-tooltip.js`
`scaleTooltip`, `parseTooltip`, `fetchScaledValues`, `fetchWowheadTooltip`,
`getWowheadTooltipHtml`, `sanitizeTooltipHtml`, `mapStatValues`.

### `index.js`
`setCoreEnv`, `getCoreEnv`, `preloadCoreData`, `initializeWowhead`,
`initializeCore`, y namespaces `aggregator`, `bonusStats`, `fuzzySearch`,
`inventoryTypes`, `itemClassification`, `itemLevels`, `petBreeds`,
`scaledTooltip`, `shatariLevels`, `upgradeTracks`, `wowheadLevels`.

## Desviaciones documentadas

1. **Datos grandes**: en el original se importaban con `require()`. Aquí se
   obtienen con `ASSETS.fetch` y se cachean por isolate. Como KV/R2/ASSETS son
   asíncronos, las funciones síncronas (`getItemInfo`, `isListedUnboundItem`,
   `iconUrl`, `compute`, `resolveItemLevel`, los `getCached*`) requieren la
   precarga previa. Antes de precargar devuelven `null`/`false`/`0` en vez de
   lanzar. Se añaden variantes `Async` donde puede resultar útil.
2. **`wowhead-levels.js`**: el caché en disco (`node:fs`/`node:os`/`node:path`)
   se sustituye por KV/R2 con el mismo TTL. `fetchLevel` consulta primero el
   binding y solo llama a Wowhead si no hay entrada válida (el original leía el
   disco solo después de un fallo de red): es la única diferencia observable
   de comportamiento, y evita una petición por isolate. Los `getCached*`
   síncronos consultan solo la memoria del isolate.
3. **`trackForVariant`** se mueve de `server.js` a `upgrade-tracks.js` para que
   el core sea autocontenido; la implementación es idéntica.
4. **`scaled-tooltip.js`** ya usaba `fetch` en el original; se conserva tal cual
   con caché en memoria. No se añade persistencia para no cambiar su semántica.
5. **`levelDeltas`** es un objeto mutable que se rellena al precargar, para que
   las referencias importadas sigan siendo válidas.
6. **Este port no modifica `worker.js`**: la wiring de `setCoreEnv` /
   `configureWowhead` / `initializeCore` debe hacerla el integrateador.
