// Clasificación de objetos generada desde las tablas DB2 públicas de
// wago.tools (Item.csv + ItemSparse.csv). Sustituye a cualquier copia local de
// terceros: solo contiene identificadores y códigos publicados por Blizzard.
//
// `item-classification.json` (5,5 MB) se sirve desde `web/data/` y se obtiene
// con el loader lazy. Las funciones síncronas del original conservan su firma:
// leen el estado precargado por `preloadCoreData(env)` / `ensureClassificationData(env)`.
// Sin precargar devuelven `null`/`false` en vez de lanzar. Se añaden variantes
// `Async` que hacen el `await` por el llamador.

import { INVENTORY_CODES } from './inventory-types.js';
import { loadCoreData } from './data-loader.js';
import { getCoreEnv } from './env.js';

const QUALITY = {
  0: 'POOR',
  1: 'COMMON',
  2: 'UNCOMMON',
  3: 'RARE',
  4: 'EPIC',
  5: 'LEGENDARY',
  6: 'ARTIFACT',
  7: 'HEIRLOOM',
};

let DATA = null;

export function primeClassificationData(json) {
  if (!json || typeof json !== 'object') return false;
  DATA = json.items || {};
  return true;
}

export async function ensureClassificationData(env = getCoreEnv()) {
  if (DATA) return true;
  return primeClassificationData(await loadCoreData('item-classification.json', env));
}

function rawFor(itemId) {
  return DATA ? DATA[String(itemId)] : null;
}

function getItemInfo(itemId) {
  const raw = rawFor(itemId);
  if (!raw) return null;
  const [classId, subclassId, inventoryTypeCode, qualityId, bonding, iconFileDataId = 0] =
    raw.split(',').map(Number);
  return {
    id: Number(itemId),
    classId,
    subclassId,
    inventoryTypeCode,
    quality: QUALITY[qualityId] || 'COMMON',
    bonding,
    // `bonding === 1` es Bind on Pickup en la tabla DB2 de Blizzard.
    isBoundOnPickup: bonding === 1,
    itemLevel: null,
    baseItemLevel: null,
    iconFileDataId: iconFileDataId > 0 ? iconFileDataId : null,
    icon: '',
  };
}

async function getItemInfoAsync(itemId, env = getCoreEnv()) {
  await ensureClassificationData(env);
  return getItemInfo(itemId);
}

function iconUrl(info) {
  const id = Number(info?.iconFileDataId);
  return Number.isFinite(id) && id > 0
    ? `https://render.worldofwarcraft.com/us/icons/56/${id}.jpg`
    : '';
}

function matchesCategory(info, classId, subclassIds = [], inventoryTypes = []) {
  if (!info || info.classId !== Number(classId)) return false;
  if (subclassIds?.length && !subclassIds.map(Number).includes(info.subclassId)) return false;
  if (inventoryTypes?.length) {
    const codes = inventoryTypes.map((type) => INVENTORY_CODES[type]).filter(Number.isFinite);
    if (codes.length && !codes.includes(info.inventoryTypeCode)) return false;
  }
  return true;
}

// Los objetos ligados al recogerlo nunca aparecen en subastas. La tabla DB2 lo
// indica directamente, así que no hace falta pedir la ficha a Blizzard.
function isListedUnboundItem(itemId) {
  const info = getItemInfo(itemId);
  return Boolean(info) && !info.isBoundOnPickup;
}

async function isListedUnboundItemAsync(itemId, env = getCoreEnv()) {
  await ensureClassificationData(env);
  return isListedUnboundItem(itemId);
}

export {
  getItemInfo,
  getItemInfoAsync,
  iconUrl,
  matchesCategory,
  isListedUnboundItem,
  isListedUnboundItemAsync,
  INVENTORY_CODES,
};
