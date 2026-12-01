const BASE = process.env.SMOKE_BASE || 'https://ec-cloudflare.m-buenoacevedo.workers.dev';
const LOCALE = process.env.SMOKE_LOCALE || 'en_US';

async function getJson(path) {
  const response = await fetch(`${BASE}${path}`);
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* texto no JSON */ }
  return { status: response.status, body };
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push(ok);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const status = await getJson(`/api/status?locale=${LOCALE}`);
check('status', status.status === 200 && status.body?.locale === LOCALE && status.body?.mode === 'live',
  `mode=${status.body?.mode}`);
check('status última actualización', status.status === 200
  && Boolean(status.body?.priceIndexBuiltAt),
`priceIndexBuiltAt=${status.body?.priceIndexBuiltAt ?? 'null'}`);

for (const [name, path, validate] of [
  ['realms', `/api/realms?locale=${LOCALE}`, (b) => Array.isArray(b?.realms) && b.realms.length > 0],
  ['categories', `/api/categories?locale=${LOCALE}`, (b) => Array.isArray(b?.categories) && b.categories.length > 0],
  ['search index', `/api/search/index?v=8&locale=${LOCALE}`, (b) => Array.isArray(b?.items) && b.items.length > 0],
]) {
  const result = await getJson(path);
  check(name, result.status === 200 && validate(result.body), `status=${result.status}`);
}

for (const [id, ilvl] of [
  [271436, 318], [225721, 80], [225377, 80], [232661, 92], [213501, 80],
  [240867, 278], [36581, 14], [186149, 44], [24994, 14], [274889, 1],
  [251783, 192], [222680, 80],
]) {
  const result = await getJson(`/api/item/${id}?locale=${LOCALE}&ilvl=${ilvl}`);
  const body = result.body;
  check(`item ${id}/${ilvl}`, result.status === 200 && body?.item?.id === id
    && Array.isArray(body.levels) && body.levels.length > 0 && body.price !== null,
  `levels=${body?.levels?.length ?? 0}, realms=${body?.realms?.length ?? 0}`);
}

const category = await getJson(`/api/category/items?locale=${LOCALE}&realm=1136&class=0&subclasses=0`);
check('category items', category.status === 200 && category.body?.items?.length > 0,
  `items=${category.body?.items?.length ?? 0}`);

const categoryAll = await getJson(`/api/category/items?locale=${LOCALE}&realm=1136&class=2`);
check('category class without subclass', categoryAll.status === 200
  && categoryAll.body?.items?.length > 0,
`items=${categoryAll.body?.items?.length ?? 0}`);

const oneHanded = await getJson(`/api/category/items?locale=${LOCALE}&realm=1136&class=2&subclasses=0,4,7,9,15,13,19`);
const oneHandedItems = oneHanded.body?.items || [];
const oneHandedPriced = oneHandedItems.filter((row) => row.price?.min > 0).length;
check('one-handed weapons', oneHanded.status === 200 && oneHandedItems.length > 0,
  `items=${oneHandedItems.length}`);
check('one-handed prices', oneHandedPriced >= 60, `priced=${oneHandedPriced}`);
check('categoría sin objetos sin precio', oneHandedItems.every((row) => row.petSpeciesId
  || row.petKey || (row.price?.quantity > 0)),
`withoutStock=${oneHandedItems.filter((row) => !row.petSpeciesId && !row.petKey && !(row.price?.quantity > 0)).length}`);
const badLevels = oneHandedItems.filter((row) => row.levels?.length
  && !row.levels.some((level) => level.itemLevel === row.itemLevel));
check('real auction item level', badLevels.length === 0, `bad=${badLevels.length}`);

// Regresión: la categoría debe incluir objetos de Midnight con subastas reales
// aunque su nombre aparezca tarde en el índice estático. Ragnaros es 1427.
const ragnarosSwords = await getJson('/api/category/items?locale=es_ES&realm=1427&class=2&subclasses=7');
const midnightSword = (ragnarosSwords.body?.items || []).find((row) => Number(row.id) === 258952);
check('categoría incluye subastas de Midnight', Boolean(midnightSword)
  && Number(midnightSword.price?.min) > 0,
`items=${ragnarosSwords.body?.items?.length ?? 0}, min=${midnightSword?.price?.min ?? 'null'}`);

// La corrección debe aplicar a todos los reinos, no solo a Ragnaros.
for (const realm of [1138, 3209, 3726]) {
  const category = await getJson(`/api/category/items?locale=es_ES&realm=${realm}&class=2&subclasses=7`);
  const rows = category.body?.items || [];
  check(`categoría reino ${realm}`, category.status === 200 && rows.length > 0
    && rows.every((row) => Number(row.price?.quantity) > 0),
  `items=${rows.length}`);
}

// Regresión: el nivel del objeto debe venir de la instantánea del reino, no
// del nivel base del índice de búsqueda (610 en el caso de la alabarda).
const halberdSearch = await getJson('/api/search?locale=es_ES&realm=1136&q=alabarda%20de%20verdugo');
const halberd = (halberdSearch.body?.items || []).filter((row) => Number(row.id) === 237776);
check('nivel y precio por reino', halberd.length > 0
  && new Set(halberd.map((row) => Number(row.itemLevel))).size === halberd.length
  && halberd.every((row) => Number(row.itemLevel) !== 610
    && row.levels?.some((level) => Number(level.itemLevel) === Number(row.itemLevel))
    && row.price?.min > 0 && row.price.min <= row.price.median),
`rows=${halberd.length}, niveles=${halberd.map((row) => row.itemLevel).join('/')}, min=${halberd[0]?.price?.min}`);
check('variante BoE de raid conservada', halberd.some((row) => Number(row.id) === 237776
  && row._variantBinding === 'EQUIPPED' && row.price?.min > 0),
`binding=${halberd[0]?._variantBinding}`);

// Los objetos de la última raid que son BoP y no tienen subastas no deben
// aparecer en los resultados, como en el servidor original.
const noAuctionRaid = await getJson('/api/search?locale=es_ES&realm=1136&q=entropia');
check('BoP sin subasta oculto', noAuctionRaid.status === 200
  && !(noAuctionRaid.body?.items || []).some((row) => Number(row.id) === 238036),
`rows=${noAuctionRaid.body?.items?.length ?? 0}`);

const iconIndex = await getJson('/api/search/index?v=8&locale=es_ES');
const iconRow = (iconIndex.body?.items || []).find((row) => Number(row[0] ?? row.id) === 217134);
check('icono de objeto reparado', Boolean(iconRow)
  && /\/icons\/56\/5730503\.jpg$/.test(String(iconRow?.[4] || iconRow?.iconUrl || '')),
`icon=${iconRow?.[4] || iconRow?.iconUrl || ''}`);

const noStockSearch = await getJson('/api/search?locale=es_ES&realm=1136&q=botines%20de%20anillas%20de%20competidor%20algariano');
const noStockItems = noStockSearch.body?.items || [];
check('búsqueda sin objetos sin precio', noStockSearch.status === 200
  && !noStockItems.some((row) => Number(row.id) === 217134)
  && noStockItems.every((row) => row.petSpeciesId || row.petKey || (row.price?.quantity > 0)),
`rows=${noStockItems.length}`);

// Otra regresión: la Cayada de habitante de las zonas profundas tiene 545 en
// el índice, pero en Aegwynn solo se subasta a 35/36.
const staffSearch = await getJson('/api/search?locale=es_ES&realm=1136&q=cayada%20de%20habitante%20de%20las%20zonas%20profundas');
const staff = (staffSearch.body?.items || []).filter((row) => Number(row.id) === 224631);
check('nivel real de la cayada', staff.length > 0
  && staff.every((row) => Number(row.itemLevel) !== 545
    && row.levels?.length > 0
    && row.levels.some((level) => [35, 36].includes(Number(level.itemLevel)))
    && row.price?.min > 0),
`rows=${staff.length}, ilvl=${staff[0]?.itemLevel}, min=${staff[0]?.price?.min}`);

const staffDetail = await getJson('/api/item/224631?locale=es_ES&realm=1136');
check('detalle sin nivel base', staffDetail.status === 200
  && [35, 36, 79].includes(Number(staffDetail.body?.item?.itemLevel))
  && Number(staffDetail.body?.item?.tooltip?.itemLevel) !== 545,
`itemLevel=${staffDetail.body?.item?.itemLevel}, levels=${staffDetail.body?.levels?.length ?? 0}`);

const staffTip = await getJson('/api/item/224631/tooltip?locale=es_ES&realm=1136');
check('tooltip sin nivel base', staffTip.status === 200
  && [35, 36].includes(Number(staffTip.body?.item?.itemLevel))
  && String(staffTip.body?.item?.wowheadHtml || '').includes('<!--ilvl-->'),
`itemLevel=${staffTip.body?.item?.itemLevel}, html=${(staffTip.body?.item?.wowheadHtml || '').length}`);

// Regresión: objetos que el cron dejaba fuera (el índice de `live:*` no tení­a
// commodities ni todas las variantes). Deben seguir visibles con precio real.
for (const [name, id] of [
  ['esquirla de entropia', 176868],
  ['potenciador de entropia', 221868],
  ['guja de leyenda', 25239],
]) {
  const result = await getJson(`/api/search?locale=es_ES&realm=1136&q=${encodeURIComponent(name)}`);
  const row = (result.body?.items || []).find((entry) => Number(entry.id) === id);
  check(`subasta presente ${id}`, Boolean(row) && Number(row.price?.min) > 0
    && Number(row.price?.quantity) > 0,
  `min=${row?.price?.min ?? '-'}, qty=${row?.price?.quantity ?? '-'}`);
}

const suggest = await getJson(`/api/search/suggest?locale=${LOCALE}&q=thunderfury`);
check('suggest', suggest.status === 200 && Array.isArray(suggest.body?.items),
  `items=${suggest.body?.items?.length ?? 0}`);

const search = await getJson(`/api/search?locale=${LOCALE}&realm=1136&q=blood%20knight`);
check('search names', search.status === 200 && search.body?.items?.length > 0,
  `items=${search.body?.items?.length ?? 0}`);

const localize = await getJson(`/api/localize?locale=${LOCALE}&ids=271436,225721`);
check('localize', localize.status === 200 && Boolean(localize.body?.items?.['271436']?.name),
  `name=${localize.body?.items?.['271436']?.name ?? ''}`);

const cross = await getJson(`/api/cross/lookup?locale=${LOCALE}&ids=222680&realm=1136`);
check('cross realm', cross.status === 200 && cross.body?.items?.length > 0
  && Boolean(cross.body.items[0].realms?.length),
`rows=${cross.body?.items?.length ?? 0}`);

// Mascotas: la especie, el nivel y la raza viajan en la subasta. Deben
// conservarse en búsqueda, cruce entre reinos y detalle (no solo el 82800).
const petSearch = await getJson('/api/search?locale=es_ES&realm=1136&q=cangrejo%20de%20caparaz%C3%B3n%20fantasmal');
const petRows = (petSearch.body?.items || []).filter((row) => Number(row.petSpeciesId) === 1665);
check('búsqueda de mascota con raza', petSearch.status === 200 && petRows.length > 0
  && petRows.every((row) => Number(row.petBreed) > 0 && Number(row.price?.min) > 0),
`rows=${petRows.length}, razas=${petRows.map((row) => row.petBreed).join('/')}`);

const petCross = await getJson('/api/cross/lookup?locale=es_ES&realm=1136&species=1665');
const petCrossRows = petCross.body?.items || [];
check('cross mascota', petCross.status === 200 && petCrossRows.length > 0
  && petCrossRows.every((row) => Number(row.petBreed) > 0 && row.realms?.length > 0),
`rows=${petCrossRows.length}, razas=${[...new Set(petCrossRows.map((row) => row.petBreed))].join('/')}`);

const petDetail = await getJson('/api/item/82800?locale=es_ES&realm=1136&pet=pet%3A1665%3A25%3A9%3A3');
check('detalle mascota', petDetail.status === 200
  && Number(petDetail.body?.item?.petBreed) === 9
  && petDetail.body?.levels?.length === 1
  && petDetail.body?.realms?.length > 0,
`breed=${petDetail.body?.item?.petBreed}, realms=${petDetail.body?.realms?.length ?? 0}`);

const tooltip = await getJson(`/api/item/271436/tooltip?locale=${LOCALE}&realm=1136&ilvl=318`);
const tipItem = tooltip.body?.item || {};
check('tooltip', tooltip.status === 200 && tipItem.id === 271436
  && String(tipItem.wowheadHtml || '').includes('<!--ilvl-->')
  && Array.isArray(tipItem.tooltip?.stats) && tipItem.tooltip.stats.length > 0,
`html=${(tipItem.wowheadHtml || '').length}, stats=${tipItem.tooltip?.stats?.length ?? 0}`);

const petTooltip = await getJson(`/api/item/82800/tooltip?locale=${LOCALE}&pet=pet%3A65%3A25%3A11%3A3`);
check('tooltip mascota', petTooltip.status === 200
  && String(petTooltip.body?.item?.tooltip?.binding || '').includes('Raza')
  && Boolean(petTooltip.body?.item?.tooltip?.description),
`binding=${petTooltip.body?.item?.tooltip?.binding ?? ''}`);

const icon = await fetch(`${BASE}/api/icon/135274.jpg`, { redirect: 'manual' });
check('icon redirect', icon.status === 302 && String(icon.headers.get('location')).includes('/icons/56/135274.jpg'),
  `status=${icon.status}`);

const failed = checks.filter((ok) => !ok).length;
console.log(`\n${checks.length - failed}/${checks.length} correctos en ${BASE}`);
process.exit(failed ? 1 : 0);
