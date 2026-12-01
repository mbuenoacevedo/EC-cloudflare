# EC Cloudflare (proyecto aparte)

Puerto de **Ethereal Consortium** a Cloudflare Free, sin tarjeta:

- **Un único Worker con Static Assets**: sirve `web/` y la API `/api/*` en el mismo
  dominio (`run_worker_first = ["/api/*"]`). No hay Pages separada.
- **R2** (`ec-items`, `ec-snapshots`): cachés precalculadas, snapshots y metadatos.
- **KV** (`STATE`): token de Blizzard; el estado del cron se guarda en R2 para no agotar las escrituras diarias.
- **Cron Trigger** cada minuto: un lote de 3 de los 83 reinos conectados de EE. UU. (~28 min por vuelta), un paso de commodities y otro del índice de mascotas en la misma invocación. Publica `liveprice_<id>.json`, `livevar_<id>.json`, `livepets_<id>.json` y `live:<id>.json` en R2, reconstruye `petcross_<cubo>.json` y `commodities:prices.json` con el mercado global. Todo el refresco funciona sin el PC. Las combinaciones de bonus ya conocidas conservan el nivel/ligadura del índice canónico. Al completar un ciclo con al menos el 95 % de los reinos se actualiza `priceIndex:builtAt`, que es lo que muestra el aviso «Última actualización de precios» (no el latido del cron). La región debe ser `us`: el listado de reinos y los snapshots canónicos vienen de ahí (p. ej. Aegwynn = `1136`, Ragnaros = `1427`).

> **Estado: Fase 2 completa (24/24 + 13/13 + 12/12 en cache miss).** Worker y assets en
> `https://ec-cloudflare.m-buenoacevedo.workers.dev`. Las cachés críticas siguen
> sirviéndose tal cual; cuando falta una clave, el Worker reconstruye la respuesta
> desde índices compactos (nombres, categorías, precios, variantes y tooltips),
> sin cálculo en vivo ni llamadas a Blizzard/Wowhead en la petición. Los 11
> idiomas tienen índices propios generados desde Blizzard con locale estricto.

El proyecto original sigue intacto en `C:\Users\Manuel\Desktop\EC`.

## Estructura

```text
EC-cloudflare/
├─ src/
│  ├─ worker.js            router + cron
│  ├─ core/                lógica pura portada (ESM, sin fs/Buffer)
│  ├─ port/                port experimental anterior (sin uso)
│  ├─ routes/              endpoints de la API
│  ├─ blizzard.js          OAuth y API de Blizzard
│  ├─ storage.js           helpers R2/KV
│  ├─ aggregate.js         agregador mínimo usado por el cron
│  ├─ commodities.js       pipeline troceado de commodities
│  ├─ pet-index.js         índice entre reinos de mascotas
│  └─ cron.js              refresco por lotes
├─ web/                    frontend + datos estáticos (index, realms, categorías)
├─ scripts/                generación de estáticos, subida y verificación
├─ wrangler.toml
└─ .dev.vars.example
```

## Puesta en marcha

```powershell
cd C:\Users\Manuel\Desktop\EC-cloudflare
npm install
```

Credenciales (solo en Cloudflare, nunca en archivos ni en el chat):

```powershell
cp .dev.vars.example .dev.vars   # edición local para wrangler dev
npx wrangler secret put BLIZZARD_CLIENT_ID
npx wrangler secret put BLIZZARD_CLIENT_SECRET
```

Desarrollo:

```powershell
npm run dev
```

El Worker sirve todo en `http://127.0.0.1:8787`. Opcionalmente,
`node dev-proxy.js` expone el frontend en `http://127.0.0.1:8789` con proxy de
`/api/*` al Worker.

Despliegue (un solo comando; el frontend se sube con el Worker):

```powershell
npm run deploy
```

## Datos y verificación

```powershell
npm run generate:static    # realms_<locale>.json, categories_<locale>.json, índices
npm run generate:localize  # 64 cubos por locale para localize/tooltip sin R2
npm run generate:name      # cubos por n-grama raro para búsqueda/sugerencias
npm run generate:cat       # cubos por categoría y por clase para cache miss
npm run generate:prices    # 512 cubos item -> precios por reino + 83 por reino (47 MB)
npm run generate:variants  # 512 cubos globales + 83 por reino con bonus/nivel real (87 MB)
npm run generate:levels    # asset único item -> niveles reales para listas (264 KB)
npm run generate:fallback-levels # item -> nivel del tooltip de Blizzard (296 KB)
npm run generate:tooltips  # tooltips de Wowhead precalculados (respaldo)
npm run repair:icons       # corrige iconos vacíos/404 en los 11 índices de búsqueda
npm run repair:levels      # alinea iLvls estáticos con gemas, subastas y tooltips canónicos
npm run generate:locales   # índices de los 8 idiomas sin metadatos locales
npm run generate:search-prices # añade al índice los objetos que sí tienen subastas
npm run upload:cache       # sube las cachés locales de EC a R2 (reanudable)
npm run upload:prices      # sube los 512 cubos de precios a ec-items
npm run upload:variants    # sube los 512 cubos y 83 variantes por reino a ec-items
npm run fetch:snapshots    # descarga los 83 reinos con subastas + commodities + variantes
npm run refresh:prices     # regenera y sube precios desde esos snapshots; publica la fecha
npm run verify             # 13/13 rutas contra las cachés locales
npm run smoke              # 48/48 rutas contra la URL desplegada
npm run smoke:miss         # 15/15 respuestas reconstruidas tras cache miss
npm run check:r2           # 12/12 artefactos vigentes (precios, overlays, mascotas, commodities)
npm run check:assets       # 12/12 fragmentos de caché Wowhead servidos por el Worker
npm run check:overlays     # precios/variantes vivos por reino frente a priceIndexBuiltAt
npm run purge:legacy       # borra de R2 las cachés legadas que el Worker ya no lee
npm run warm:edge          # precalienta categorías, búsqueda y cruce más usados
```

`upload:cache` prioriza detalle de objeto, pets, búsquedas, resultados de
categoría y snapshots. La ficha estructurada, las mascotas y los iconos del
tooltip se sirven desde `web/data/meta`, `web/data/petmeta` y `web/data/icons`,
generados por `generate:tooltip-assets`; no hace falta subirlos a R2. Admite
`UPLOAD_CONCURRENCY` (por defecto 8; valores altos cuelgan la API de R2).

`generate:variants` debe ejecutarse con la caché local de niveles de Wowhead
caliente (`wowhead-level-cache`): si falta un par objeto+bonos, el generador
deja el nivel sin resolver en vez de caer al nivel base del índice. Antes eso
mostraba iLvls que no están en el juego (610 en la Alabarda de verdugo del
Ocaso, que se subasta a 73/89; 545 en la Cayada de habitante de las zonas
profundas, que se subasta a 35/36). Después ejecuta `generate:levels` y
`generate:fallback-levels`, y vuelve a subir `itemvar_*` y `realmvar_*` con
`UPLOAD_OVERWRITE=1`.

Los índices estáticos (`searchindex_*` y sus cubos `name/`, `cat/` y
`localize_*`) se generaron desde `/data/wow/search`, que todavía devuelve el
nivel de la expansión para gemas y objetos antiguos (580 en una gema que se
subasta a 80, 577 en la Colección de la Luna Negra, 28 en un objeto que se
subasta a 13). `repair:levels` reescribe solo esos niveles ya presentes con la
misma prioridad que la API: gemas → `gem-levels.json`; objetos con subastas →
nivel real más bajo de `item-levels.json`; resto → `fallback-levels.json`.
También corrige `itemLevel` y `itemLevelText` en `meta/` para que la ficha y el
tooltip no contradigan a las sugerencias.

Los detalles de objeto pueden servirse desde una ficha `itemdetail:v6` ya
calculada; si no existe (lo habitual, porque incluiría precios congelados), se
reconstruyen en la petición desde `itemprice_*`, `realmvar_*` y
`fallback-levels.json`. Las versiones `v4` y anteriores se descartaron y se
borraron de R2: guardaban precios de snapshots sin commodities.

El refresco completo ya no depende de una tarea de Windows. El cron de Cloudflare
mantiene al día las subastas de los 83 reinos y los commodities globales; la
tarea `EC Refresh Prices` debe permanecer **desactivada**. `refresh-all.cmd`
queda solo como herramienta manual para regenerar los assets estáticos
(búsqueda, categorías, nombres, localización y tooltips) antes de un despliegue.

Los commodities se descargan una vez por hora en fases: el cron guarda el JSON
crudo en R2, agrega bloques de 1 MB en invocaciones separadas y fusiona los
parciales en `commodities:prices.json`. El Worker superpone ese snapshot global
a los precios canónicos y a `itemprice_*`, de modo que los objetos que solo se
subastan como commodity también se actualizan sin el PC.

## Fase 2: reconstrucción con precios vivos

El Worker ya no lee `searchresult_*`, `catresult_*` ni `itemdetail_v4_*`: esas
cachés guardaban los precios del momento en que se generaron (las v4, además,
sin commodities). Se retiraron de R2 con `npm run purge:legacy` (~1.291 objetos
y 164 MB) y cada petición se reconstruye desde los índices estáticos y los
precios vivos que publica el cron. Para que las peticiones repetidas no paguen
esa reconstrucción, `src/routes/edge-cache.js` guarda la respuesta ya calculada
en la caché del data center durante 30 s (`X-EC-Cache: HIT`/`MISS`); el
navegador sigue recibiendo `no-store`, así que nunca muestra precios de más de
30 s. `?nocache=1` desactiva la caché para depurar y `npm run warm:edge`
precalienta las categorías, la búsqueda y el cruce más usados en los reinos y
locales de referencia.

La reconstrucción no calcula nada pesado:

- `search`/`suggest`: leen `web/data/name/<locale>/_freq.json` y un cubo
  `web/data/name/<locale>/<000..511>.json` elegido por el n-grama más raro de la
  consulta (bigramas/trigramas, así cubre prefijos y substrings). Después aplican
  el mismo ranking que el servidor original. `search` añade precios reales del
  reino e iLvl de subasta con las mismas dos lecturas que las categorías;
  `suggest` solo propone nombres. Ningún cubo de nombres supera los 130 KB.
  Como en el original, las filas sin `price.quantity > 0` se ocultan salvo
  `all=1`; los BoP sin variantes subastadas se descartan con DB2/metadatos, pero
  las variantes BoE de raid se conservan. Los iconos vacíos o con el ID del
  objeto en lugar del archivo se reparan desde `data/icons` antes de generar
  `name/` y `cat/`.
- `category/items`: lee `web/data/cat/<locale>/<clase>__<subclase>.json`, o
  `class_<clase>.json` cuando no hay subclase (resumen de clase). Los nodos padre
  como «Una mano» envían todas sus subclases, así que también son buscables.
  `realmprice_<id>.json` fija el precio mínimo de todas las filas visibles y
  `realmvar_<id>.json` sustituye el iLvl base del índice por el nivel real
  subastado en ese reino (una fila por nivel; `item-levels.json` y
  `fallback-levels.json` solo se usan como respaldo). El filtro por existencias
  se aplica a **toda** la categoría antes de ordenar, no a las primeras 120
  filas por nombre: así no se pierden objetos con subastas reales. Un objeto BoP
  con subasta se conserva como `UNKNOWN`, igual que `markAuctionedRows` del
  original. Cuatro lecturas en total, sin acercarse al límite de 10 ms.
- Las mascotas comparten el objeto `82800`: su especie, nivel, raza y calidad
  viajan en cada subasta. El cron publica `livepets_<reino>.json` y reconstruye
  `petcross_<cubo>.json` (32 cubos por `especie % 32`) a partir de esos archivos.
  Búsqueda, categorías, detalle y `cross/lookup?species=` leen ese índice, así
  que las filas muestran raza, calidad y precio reales sin el PC. La primera
  versión se puede sembrar con `node scripts/bootstrap-pet-index.mjs` usando los
  snapshots locales; después el cron la mantiene sola.
- `item/:id` y `cross/lookup`: si no hay detalle, usan `itemprice_<cubo>.json`
  (512 cubos en R2, uno por `itemId % 512`) para presencia y precios por reino, e
  `itemvar_<cubo>.json` para las filas por nivel/bonus reales (nivel resuelto
  desde la caché local de Wowhead y los datos DB2 de wago.tools, sin red en la
  petición). Cuando no se pide `ilvl`, la ficha y el tooltip usan el primer
  nivel real de esas variantes o `fallback-levels.json`; nunca el nivel base
  545/610 del índice. No se inventan niveles ni bonus.
- `localize`/`tooltip`: usan `localize_<locale>_<cubo>.json` como respaldo, pero
  los metadatos completos (`tooltip`, `iconUrl`) se leen de R2 o, si no están,
  de `data/meta`, `data/petmeta` y `data/icons`. El tooltip se pide en vivo a
  Wowhead con el nivel y los bonus IDs de la variante del reino solicitado
  (`realmvar_<id>.json`), igual que el servidor original; el HTML saneado se
  aplica también a la ficha estructurada de Blizzard. Los cubos `tip/*` solo se
  usan si Wowhead no responde.
- Los 8 idiomas sin cachés propias (`fr_FR`, `de_DE`, `it_IT`, `pt_BR`, `ru_RU`,
  `ko_KR`, `zh_CN`, `zh_TW`) tienen `searchindex`, `localize`, `name` y `cat`
  generados desde `/data/wow/search/item` y `/data/wow/pet/index`. La consulta
  por `name.en_US` solo particiona la descarga; cada fila guarda exclusivamente
  el nombre del locale destino. Nunca hay fallback entre idiomas.

Undermine Exchange no se usa como fuente: la API necesita una clave ligada a
Patreon y los endpoints con nivel por subasta (`/items/:id/:itemLevel/now.json`)
son de pago. En su lugar se aplica el algoritmo de **Shatari** (el recolector del
que sale Undermine), ya portado en `src/core/shatari-levels.js` y alimentado por
`web/data/level-data.json`, junto con las cachés de Wowhead/wago y los
modificadores reales de cada subasta. Es la misma combinación que usaba el
servidor original para los iLvl.

Los cubos de precios y variantes se generan desde los 83 snapshots reales
(1.450.795 pares y 431.374 variantes, más 83 archivos `realmvar_*`) y se suben con
`upload:prices` y `upload:variants`. Cualquier respuesta degradada sigue siendo
válida. El único trabajo en demanda son dos assets pequeños (la tabla de
frecuencias, hasta 1 MB en chino, y un cubo de menos de 130 KB) y una petición a
Wowhead por tooltip; no se activa `initializeCore()` ni se parsea un snapshot
completo.

## Endpoints

| Ruta | Origen |
| --- | --- |
| `/api/status` | KV + configuración; `priceIndexBuiltAt` indica la última actualización de precios/objetos que muestra el pie de página (`warmup.lastFinishedAt` es solo el latido del cron) |
| `/api/realms`, `/api/categories`, `/api/search/index` | redirect a `web/data/*.json` |
| `/api/icon/<id>.jpg` | redirect al CDN de Blizzard |
| `/api/search/suggest`, `/api/search`, `/api/category/items` | R2 (`ec-items`) + caché de borde de 30 s |
| `/api/item/<id>`, `/api/item/<id>/tooltip` | R2 (`ec-items`) + assets `data/meta`, `data/petmeta`, `data/icons`; el detalle usa caché de borde de 30 s, el tooltip no |
| `/api/cross/lookup` (+ alias), `/api/localize` | R2 (`ec-items`); las mascotas leen `petcross_<cubo>`; el cruce usa caché de borde de 30 s |

Toda URL `/api/...` recibe `?locale=<locale>` desde el frontend; solo se aceptan
los 11 locales soportados, sin aliases ni fallback. Cross-realm nunca recibe
`q` ni `level`: solo `ids=` o `species=`.

## Límites a vigilar

- **Workers Free**: 100.000 peticiones/día y **10 ms de CPU por invocación**. Las
  respuestas se sirven desde caché; el cálculo pesado va en el cron en la nube.
- **KV Free**: 1.000 escrituras/día. El estado del cron va en R2; KV solo guarda
  el token, los reinos y las fechas publicadas (`priceIndex:builtAt`,
  `commodity:builtAt`).
- **R2 Free**: 10 GB/mes, 1M clase A y 10M clase B, sin egress. Ya habilitado.
- El índice de búsqueda y los datos grandes (`item-classification.json`,
  `level-data.json`) se sirven como assets estáticos, no se empaquetan en el Worker.

## Secretos

`BLIZZARD_CLIENT_ID` y `BLIZZARD_CLIENT_SECRET` solo existen como secrets de
Cloudflare o en `.dev.vars` local (ignorado por Git).
