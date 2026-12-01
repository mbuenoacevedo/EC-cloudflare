// Códigos de Enum.InventoryType que usa la Game Data API de Blizzard. Se
// conservan como tabla local porque la API no expone un endpoint que traduzca
// el número a la cadena `inventory_type.type` de `/data/wow/search/item`.
const INVENTORY_TYPES = {
  1: 'HEAD',
  2: 'NECK',
  3: 'SHOULDER',
  4: 'BODY',
  5: 'CHEST',
  6: 'WAIST',
  7: 'LEGS',
  8: 'FEET',
  9: 'WRIST',
  10: 'HANDS',
  11: 'FINGER',
  12: 'TRINKET',
  13: 'WEAPON',
  14: 'SHIELD',
  15: 'RANGED',
  16: 'CLOAK',
  17: '2HWEAPON',
  18: 'BAG',
  19: 'TABARD',
  20: 'ROBE',
  21: 'WEAPONMAINHAND',
  22: 'WEAPONOFFHAND',
  23: 'HOLDABLE',
  24: 'AMMO',
  25: 'THROWN',
  26: 'RANGEDRIGHT',
  27: 'RELIC',
  29: 'PROFESSION_TOOL',
  30: 'PROFESSION_GEAR',
};

const INVENTORY_CODES = Object.fromEntries(
  Object.entries(INVENTORY_TYPES).map(([code, name]) => [name, Number(code)]));

function isValidInventoryType(value) {
  return Object.prototype.hasOwnProperty.call(INVENTORY_TYPES, Number(value));
}

export { INVENTORY_TYPES, INVENTORY_CODES, isValidInventoryType };
