// Genera, desde los 83 snapshots y las cachés locales de Wowhead/wago, un
// índice item -> variantes con nivel real. El Worker lo usa cuando no existe
// `itemdetail`, sin llamar a Wowhead ni recorrer snapshots en la petición.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { primeShatariData, compute } from '../src/core/shatari-levels.js';

const TMP = path.join(os.tmpdir(), 'opencode');
const SNAP_DIR = process.env.SNAP_DIR || path.join(TMP, 'auction-snapshot-cache');
const WOWHEAD_DIR = path.join(TMP, 'wowhead-level-cache');
const DATA_DIR = path.resolve('web', 'data');
const OUT_DIR = process.env.OUT_DIR || path.join(TMP, 'item-variant-index');
const BUCKETS = 512;

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const wowhead = new Map();
for (const name of fs.readdirSync(WOWHEAD_DIR)) {
  const match = name.match(/^(\d+)_([\d_]+)\.json$/);
  if (!match) continue;
  let value;
  try { value = JSON.parse(fs.readFileSync(path.join(WOWHEAD_DIR, name), 'utf8')); }
  catch { continue; }
  const bonuses = match[2].split('_').map(Number).filter((id) => id > 0).sort((a, b) => a - b);
  wowhead.set(`${match[1]}|${bonuses.join(':')}`, value);
}

primeShatariData(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'level-data.json'), 'utf8')));
const legacyBonuses = new Set(JSON.parse(fs.readFileSync(
  path.resolve('src', 'core', 'data', 'legacy-level-bonuses.json'), 'utf8')).ids);
const gemLevels = JSON.parse(fs.readFileSync(
  path.resolve('src', 'core', 'data', 'gem-levels.json'), 'utf8')).levels || {};
const baseItems = {};
for (const name of fs.readdirSync(DATA_DIR)) {
  if (!/^localize_en_US_\d+\.json$/.test(name)) continue;
  const data = JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
  for (const [id, item] of Object.entries(data.items || {})) baseItems[id] = item;
}
// El nivel base que devuelve /data/wow/search suele ser el de la expansión
// (545, 610…), no el que muestra el juego. El original usa el nivel del tooltip
// de Blizzard como respaldo cuando Wowhead no resuelve un bonus/modificador.
const tooltipLevels = {};
for (const name of fs.readdirSync(path.join(TMP, 'item-metadata-cache'))) {
  const match = name.match(/^en_US_(\d+)\.json$/);
  if (!match) continue;
  let item;
  try { item = JSON.parse(fs.readFileSync(path.join(TMP, 'item-metadata-cache', name), 'utf8')); }
  catch { continue; }
  const level = Number(item?.tooltip?.itemLevel);
  if (Number.isFinite(level) && level > 0) tooltipLevels[match[1]] = level;
}

const TRACKS = [
  ['adventurer', 12817, [266, 282]],
  ['veteran', 12825, [279, 295]],
  ['champion', 12833, [292, 308]],
  ['hero', 12841, [305, 321]],
  ['myth', 12849, [318, 344]],
];
const TRACK_LABELS = { adventurer: 'Aventurero', veteran: 'Veterano', champion: 'Campeón', hero: 'Héroe', myth: 'Mítico' };

function upgradeTrack(bonuses, level) {
  if (!Number.isFinite(level)) return null;
  for (const id of bonuses) {
    for (const [key, first, [min, max]] of TRACKS) {
      const rank = id - first + 1;
      if (rank < 1 || rank > 8) continue;
      if (key === 'adventurer' && !(level >= min && level <= max)) continue;
      return `${TRACK_LABELS[key]} ${rank}/6`;
    }
  }
  return null;
}

function resolveLevel(id, bonuses, modifiers, bindingInfo) {
  const base = baseItems[String(id)];
  const baseLevel = Number(base?.itemLevel) || null;
  const fallbackLevel = tooltipLevels[String(id)] || baseLevel;
  const classId = Number(base?.classId) || null;
  const modifierIds = modifiers
    .filter((modifier) => Number(modifier?.type) === 28 && Number(modifier?.value) > 0)
    .map((modifier) => Number(modifier.value))
    .sort((a, b) => a - b);

  if (bonuses.length && bonuses.every((bonus) => legacyBonuses.has(bonus))) {
    const modifier9 = modifiers.find((modifier) => Number(modifier?.type) === 9);
    const level = Number(modifier9?.value);
    if (Number.isFinite(level) && level > 0) return Math.min(level, 80);
  }
  if (bonuses.includes(13670)) {
    const squished = compute(id, bonuses);
    if (Number.isFinite(squished) && squished > 0) return squished;
  }
  const gem = classId === 3 ? Number(gemLevels[id]) || null : null;
  const actualInfo = bonuses.length ? wowhead.get(`${id}|${bonuses.join(':')}`) : null;
  const actual = Number(actualInfo?.level) || null;
  const modifier = modifierIds.length
    ? Number(wowhead.get(`${id}|${modifierIds.join(':')}`)?.level) || null
    : null;
  if (bindingInfo && actualInfo?.binding) bindingInfo.binding = actualInfo.binding;
  if (!modifierIds.length) return actual || gem || null;
  if (!bonuses.length) return fallbackLevel;
  if (actual && actual >= 101 && actual <= 400) return actual;
  // El original nunca cae al nivel base de /data/wow/search aquí: ese valor es
  // el de la expansión (545, 610…) y no el que aparece en el juego. Si Wowhead
  // no resuelve el modificador, la lista usa fallback-levels.json.
  return modifier || tooltipLevels[String(id)] || null;
}

const buckets = Array.from({ length: BUCKETS }, () => ({}));
// Variantes por reino: el original infiere los bonus IDs de la instantánea
// local. Sin este índice se elegiría la variante más frecuente a nivel global
// y el tooltip mostraría otro nombre, otra vía de mejora u otro enlazado.
const realmVariants = new Map();
let groups = 0;
for (const name of fs.readdirSync(SNAP_DIR).filter((file) => file.endsWith('.json')).sort()) {
  const realmId = Number(path.basename(name, '.json'));
  if (!Number.isFinite(realmId)) continue;
  const snapshot = JSON.parse(fs.readFileSync(path.join(SNAP_DIR, name), 'utf8'));
  const byRealm = realmVariants.get(realmId) || {};
  realmVariants.set(realmId, byRealm);
  for (const [rawId, entries] of snapshot.variants || []) {
    const id = Number(rawId);
    if (!Number.isFinite(id) || id <= 0) continue;
    const byKey = buckets[id % BUCKETS][String(id)] || (buckets[id % BUCKETS][String(id)] = new Map());
    for (const entry of entries) {
      const bonuses = (entry[0] || []).map(Number).filter((value) => value > 0).sort((a, b) => a - b);
      const modifiers = (entry[1] || []).map((modifier) => ({
        type: Number(modifier?.type), value: Number(modifier?.value),
      }));
      const modifierKey = modifiers
        .filter((modifier) => [9, 28, 38].includes(modifier.type))
        .map((modifier) => `${modifier.type}:${modifier.value}`).sort().join('.');
      const key = `${bonuses.join('.')}|${modifierKey}`;
      let group = byKey.get(key);
      if (!group) {
        const bindingInfo = { binding: null };
        const level = resolveLevel(id, bonuses, modifiers, bindingInfo);
        // `buildVariantRows` del original convierte PICKUP en UNKNOWN cuando la
        // variante procede de una subasta real. La variante siempre sale de un
        // snapshot, así que conservarla evita descartar subastas BoE de raid
        // cuyo bonus sigue marcado como «ligado al recogerlo».
        if (bindingInfo.binding === 'PICKUP') bindingInfo.binding = 'UNKNOWN';
        group = {
          level,
          bonuses,
          modifiers: modifiers.filter((modifier) => [9, 28, 38].includes(modifier.type)),
          min: Infinity,
          quantity: 0,
          count: 0,
          realms: new Set(),
          track: upgradeTrack(bonuses, level),
          binding: bindingInfo.binding,
        };
        byKey.set(key, group);
        groups += 1;
      }
      group.min = Math.min(group.min, Number(entry[3]) || 0);
      group.quantity += Number(entry[4]) || 0;
      group.count += Number(entry[5]) || 0;
      group.realms.add(realmId);

      const byItem = byRealm[String(id)] || (byRealm[String(id)] = new Map());
      const realmKey = `${group.level}|${bonuses.join(':')}`;
      let local = byItem.get(realmKey);
      if (!local) {
        local = {
          level: group.level,
          bonuses,
          count: 0,
          binding: group.binding,
          track: group.track,
        };
        byItem.set(realmKey, local);
      }
      local.count += Number(entry[5]) || 0;
    }
  }
}

let bytes = 0;
for (let bucket = 0; bucket < BUCKETS; bucket += 1) {
  const data = {};
  for (const [id, groupsMap] of Object.entries(buckets[bucket])) {
    data[id] = [...groupsMap.values()].map((group) => [
      group.level,
      group.bonuses,
      group.modifiers,
      group.min === Infinity ? 0 : group.min,
      group.quantity,
      group.count,
      group.realms.size,
      group.track,
      group.binding,
    ]);
  }
  const file = path.join(OUT_DIR, `itemvar_${bucket}.json`);
  const json = JSON.stringify(data);
  fs.writeFileSync(file, json);
  bytes += Buffer.byteLength(json);
}
let realmBytes = 0;
for (const [realmId, byRealm] of realmVariants) {
  const data = {};
  for (const [id, variants] of Object.entries(byRealm)) {
    data[id] = [...variants.values()].map((variant) => [
      variant.level, variant.bonuses, variant.count, variant.binding, variant.track,
    ]);
  }
  const json = JSON.stringify(data);
  fs.writeFileSync(path.join(OUT_DIR, `realmvar_${realmId}.json`), json);
  realmBytes += Buffer.byteLength(json);
}
console.log(`índice de variantes: ${groups} variantes, ${BUCKETS} cubos, ${(bytes / 1024 / 1024).toFixed(1)} MB`);
console.log(`variantes por reino: ${realmVariants.size} reinos, ${(realmBytes / 1024 / 1024).toFixed(1)} MB`);
