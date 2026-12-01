const parsed = new Map();

const BUCKETS = 64;

// `tip/<locale>/<bucket>.json`: item -> [[ilvl, bonusKey, html], ...].
// Se generó desde Wowhead con el locale estricto; nunca se usa otro idioma.
async function loadBucket(env, locale, itemId) {
  const key = `${locale}:${itemId % BUCKETS}`;
  let data = parsed.get(key);
  if (data) return data;
  if (!env.ASSETS) return null;
  const response = await env.ASSETS.fetch(
    `https://assets.local/data/tip/${locale}/${itemId % BUCKETS}.json`,
  );
  if (!response.ok) return null;
  data = await response.json();
  if (parsed.size > 96) parsed.clear();
  parsed.set(key, data);
  return data;
}

// Fallback dinámico: el cron puede guardar tooltips precalculados para objetos
// nuevos en `dyn:tip:<locale>:<itemId>`. Se consulta solo si el asset estático
// no tiene el objeto, para no añadir un GET de R2 en los tooltips normales.
async function loadDynamicTip(env, locale, itemId) {
  if (!env.ITEMS) return null;
  try {
    const object = await env.ITEMS.get(`dyn_tip_${locale}_${Number(itemId)}.json`);
    if (!object) return null;
    const stored = await object.json();
    return Array.isArray(stored?.entries) ? stored.entries : null;
  } catch {
    return null;
  }
}

export async function lookupTooltipHtml(env, locale, itemId, level, bonusIds = []) {
  if (!level || level <= 0) return null;
  const bucket = await loadBucket(env, locale, itemId);
  let entries = bucket?.[String(Number(itemId))];
  if (!entries?.length) entries = await loadDynamicTip(env, locale, itemId);
  if (!entries?.length) return null;
  const bonusKey = [...new Set((bonusIds || []).map(Number).filter((id) => id > 0))]
    .sort((a, b) => a - b).join(':');
  const sameLevel = entries.filter((entry) => Number(entry[0]) === Number(level));
  const exact = sameLevel.find((entry) => entry[1] === bonusKey);
  if (exact) return exact[2];
  const withoutBonus = sameLevel.find((entry) => !entry[1]);
  if (withoutBonus) return withoutBonus[2];
  // Si solo se precalculó la variante con bonus, se usa esa misma nivel: el
  // HTML muestra el item level pedido y es mejor que la ficha base sin escalar.
  return sameLevel[0]?.[2] || null;
}
