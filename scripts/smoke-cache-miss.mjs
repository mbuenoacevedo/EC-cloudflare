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

const suggest = await getJson(`/api/search/suggest?locale=${LOCALE}&q=worn%20shortsword`);
check('suggest cache miss', suggest.status === 200 && suggest.body?.items?.length > 0,
  `items=${suggest.body?.items?.length ?? 0}`);

const search = await getJson(`/api/search?locale=${LOCALE}&realm=1136&q=Bold%20Yellow%20Shirt`);
check('search cache miss', search.status === 200 && search.body?.items?.length > 0
  && search.body.items.some((row) => row.price?.min > 0),
`items=${search.body?.items?.length ?? 0}, priced=${search.body?.items?.filter((row) => row.price?.min > 0).length ?? 0}`);

const category = await getJson(`/api/category/items?locale=${LOCALE}&realm=1136&class=2&subclasses=7`);
check('category cache miss', category.status === 200 && category.body?.items?.length > 0,
  `items=${category.body?.items?.length ?? 0}, priced=${category.body?.items?.filter((row) => row.price?.min > 0).length ?? 0}`);

const oneHanded = await getJson(`/api/category/items?locale=${LOCALE}&realm=1136&class=2&subclasses=19,15,13,9,7,4,0`);
const oneHandedItems = oneHanded.body?.items || [];
const oneHandedPriced = oneHandedItems.filter((row) => row.price?.min > 0).length;
check('one-handed cache miss', oneHanded.status === 200 && oneHandedItems.length > 0,
  `items=${oneHandedItems.length}, priced=${oneHandedPriced}`);
check('one-handed prices cache miss', oneHandedPriced >= 60, `priced=${oneHandedPriced}`);
const badLevels = oneHandedItems.filter((row) => row.levels?.length
  && !row.levels.some((level) => level.itemLevel === row.itemLevel));
check('real auction item level cache miss', badLevels.length === 0, `bad=${badLevels.length}`);

const item = await getJson(`/api/item/167081?locale=${LOCALE}`);
check('item without detail', item.status === 200 && item.body?.realms?.length > 0
  && item.body?.price?.min > 0,
`realms=${item.body?.realms?.length ?? 0}, min=${item.body?.price?.min ?? 0}`);

const cross = await getJson(`/api/cross/lookup?locale=${LOCALE}&ids=167081&realm=1136`);
check('cross without detail', cross.status === 200 && cross.body?.items?.length > 0
  && cross.body?.items?.some((row) => row.realms?.length > 0),
`rows=${cross.body?.items?.length ?? 0}`);

const localize = await getJson(`/api/localize?locale=${LOCALE}&ids=167081`);
check('localize cache miss', localize.status === 200 && Boolean(localize.body?.items?.['167081']?.name),
  `name=${localize.body?.items?.['167081']?.name ?? ''}`);

const tooltip = await getJson(`/api/item/167081/tooltip?locale=${LOCALE}`);
check('tooltip cache miss', tooltip.status === 200 && Boolean(tooltip.body?.item?.name));

const scaled = await getJson(`/api/item/271436/tooltip?locale=${LOCALE}&realm=1136&ilvl=318`);
check('tooltip escalado en vivo', scaled.status === 200
  && String(scaled.body?.item?.wowheadHtml || '').includes('<!--ilvl-->'),
`html=${String(scaled.body?.item?.wowheadHtml || '').length} bytes`);

check('levels desde índice de variantes', item.body?.levels?.length > 0
  && item.body.levels.some((row) => row.itemLevel === 1),
`levels=${item.body?.levels?.length ?? 0}`);
check('levels en cross-realm', cross.body?.items?.some((row) => Number(row.itemLevel) > 0),
`levels=${(cross.body?.items || []).map((row) => row.itemLevel).join(',')}`);

const french = await getJson('/api/localize?locale=fr_FR&ids=25');
check('locale sin caché propia', french.status === 200
  && Boolean(french.body?.items?.['25']?.name)
  && french.body.items['25'].name !== 'Worn Shortsword',
`name=${french.body?.items?.['25']?.name ?? ''}`);

const frenchSuggest = await getJson('/api/search/suggest?locale=fr_FR&q=Ep%C3%A9e%20courte');
check('sugerencias en locale sin caché', frenchSuggest.status === 200
  && frenchSuggest.body?.items?.length > 0,
`items=${frenchSuggest.body?.items?.length ?? 0}`);

const failed = checks.filter((ok) => !ok).length;
console.log(`\n${checks.length - failed}/${checks.length} cache miss correctos en ${BASE}`);
process.exit(failed ? 1 : 0);
