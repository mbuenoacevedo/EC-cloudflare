import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleItem } from '../src/routes/item.js';
import { handleCategoryItems } from '../src/routes/category-items.js';
import { handleSuggest } from '../src/routes/suggest.js';
import { handleSearch } from '../src/routes/search.js';
import { handleLocalize } from '../src/routes/localize.js';
import { handleCrossLookup } from '../src/routes/cross.js';
import { handleItemTooltip } from '../src/routes/tooltip.js';

const ITEM_DIR = path.join(os.tmpdir(), 'opencode', 'item-metadata-cache');
const SNAP_DIR = path.join(os.tmpdir(), 'opencode', 'auction-snapshot-cache');
const DATA_DIR = path.resolve('web', 'data');

function fileBucket(dir) {
  return {
    async get(key) {
      const file = path.join(dir, String(key).replace(/[:\\/*?<>|"]/g, '_'));
      if (!fs.existsSync(file)) return null;
      const bytes = await fs.promises.readFile(file);
      return {
        size: bytes.length,
        body: new ReadableStream({
          start(controller) { controller.enqueue(new Uint8Array(bytes)); controller.close(); },
        }),
        async json() { return JSON.parse(bytes.toString('utf8')); },
        async text() { return bytes.toString('utf8'); },
      };
    },
  };
}

const assets = {
  async fetch(urlString) {
    const pathname = decodeURIComponent(new URL(urlString).pathname)
      .replace(/^\/data\//, '');
    const file = path.join(DATA_DIR, pathname);
    const relative = path.relative(DATA_DIR, file);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(file)) {
      return new Response(null, { status: 404 });
    }
    const bytes = await fs.promises.readFile(file);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  },
};

const env = {
  BLIZZARD_REGION: 'eu',
  BLIZZARD_LOCALE: 'en_US',
  ITEMS: fileBucket(ITEM_DIR),
  SNAPSHOTS: fileBucket(SNAP_DIR),
  ASSETS: assets,
};
const ctx = { waitUntil() {} };
const origin = 'http://verify.local';
const itemPattern = /^\/api\/item\/(\d+)(?:\/tooltip)?$/;

async function jsonOf(response) {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return text; }
}

const cachedDetail = (id) => (b) => b?.item?.id === id
  && Array.isArray(b.levels) && Array.isArray(b.realms) && b.price !== null;

const checks = [
  ['item 271436 ilvl318', handleItem, '/api/item/271436?locale=en_US&ilvl=318', cachedDetail(271436)],
  ['item 225721 ilvl80', handleItem, '/api/item/225721?locale=en_US&ilvl=80', cachedDetail(225721)],
  ['item 232661 ilvl92', handleItem, '/api/item/232661?locale=en_US&ilvl=92', cachedDetail(232661)],
  ['item 274889 ilvl1', handleItem, '/api/item/274889?locale=en_US&ilvl=1', cachedDetail(274889)],
  ['item 251783 ilvl192', handleItem, '/api/item/251783?locale=en_US&ilvl=192', cachedDetail(251783)],
  ['category 1136', handleCategoryItems, '/api/category/items?locale=en_US&realm=1136&class=0&subclasses=0&all=1', (b) => Array.isArray(b?.items) && b.items.length > 0],
  ['suggest', handleSuggest, '/api/search/suggest?locale=en_US&q=thunderfury', (b) => Array.isArray(b?.items)],
  ['search names', handleSearch, '/api/search?locale=en_US&realm=1136&q=blood%20knight&all=1', (b) => Array.isArray(b?.items) && b.items.length > 0],
  ['localize ids', handleLocalize, '/api/localize?locale=en_US&ids=271436,225721', (b) => Boolean(b?.items?.['271436']?.name && b?.items?.['225721']?.name)],
  // La caché local de verificación solo tiene metadatos: sin `itemprice_*` el
  // cruce se reconstruye vacío. La regresión desplegada (`npm run smoke`) sí
  // comprueba filas y reinos reales.
  ['cross ids', handleCrossLookup, '/api/cross/lookup?locale=en_US&ids=222680&realm=1136', (b) => Array.isArray(b?.items)],
  ['tooltip', handleItemTooltip, '/api/item/271436/tooltip?locale=en_US&ilvl=318', (b) => b?.item?.id === 271436],
  ['suggest fr_FR sin caché', handleSuggest, '/api/search/suggest?locale=fr_FR&q=Ep%C3%A9e%20courte',
    (b) => Array.isArray(b?.items) && b.items.length > 0],
  ['suggest zh_CN sin caché', handleSuggest, `/api/search/suggest?locale=zh_CN&q=${encodeURIComponent('破损的短剑')}`,
    (b) => Array.isArray(b?.items) && b.items.length > 0],
];

let failed = 0;
for (const [name, handler, url, validate] of checks) {
  try {
    const request = new Request(`${origin}${url}`);
    const match = new URL(`${origin}${url}`).pathname.match(itemPattern);
    const response = await handler(request, env, ctx, match);
    const body = await jsonOf(response);
    const ok = response.status === 200 && validate(body);
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} (status ${response.status})`);
    if (!ok) {
      failed += 1;
      console.log(`     body: ${JSON.stringify(body).slice(0, 300)}`);
    }
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error.message}`);
  }
}
console.log(`\n${checks.length - failed}/${checks.length} correctos`);
process.exit(failed ? 1 : 0);
