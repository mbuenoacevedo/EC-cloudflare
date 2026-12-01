// Blizzard publica la ficha base del objeto (por ejemplo nivel 219), pero el
// tooltip de una subasta debe mostrar el nivel real (305, 318…). La API no
// expone esos valores escalados, así que se toman del tooltip público de
// Wowhead por item level y se conservan los textos ya localizados de Blizzard.
// Sin acceso a disco: la respuesta se obtiene con `fetch` y se cachea en
// memoria del isolate (igual que en el original).

const TOOLTIP_ENDPOINT = 'https://nether.wowhead.com/tooltip/item';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 5 * 60 * 1000;

// IDs de locale que usa el tooltip público de Wowhead. Se comprueban en su
// respuesta: 6 es español de España, 11 español de México y 5 inglés genérico
// (Wowhead no tiene edición en_GB, así que no se ofrece en el selector).
const WOWHEAD_LOCALES = {
  en_US: 0,
  es_ES: 6,
  es_MX: 11,
  fr_FR: 2,
  de_DE: 3,
  it_IT: 9,
  pt_BR: 8,
  ru_RU: 7,
  ko_KR: 1,
  zh_CN: 4,
  zh_TW: 10,
};

const cache = new Map();
const inflight = new Map();

// Wowhead agrupa algunas estadísticas en un solo marcador, por ejemplo
// `+100 [Agility or Intellect]`, mientras Blizzard las separa en dos filas.
const LABEL_TYPES = {
  strength: ['STRENGTH'],
  agility: ['AGILITY'],
  intellect: ['INTELLECT'],
  stamina: ['STAMINA'],
  'strength or agility': ['STRENGTH', 'AGILITY'],
  'strength or intellect': ['STRENGTH', 'INTELLECT'],
  'agility or intellect': ['AGILITY', 'INTELLECT'],
  'critical strike': ['CRIT_RATING'],
  versatility: ['VERSATILITY'],
  haste: ['HASTE_RATING'],
  mastery: ['MASTERY_RATING'],
};

const MARKER_TYPES = {
  3: ['STRENGTH'],
  4: ['AGILITY'],
  5: ['INTELLECT'],
  7: ['STAMINA'],
  24: ['HASTE_RATING'],
  32: ['CRIT_RATING'],
  40: ['VERSATILITY'],
  49: ['MASTERY_RATING'],
  73: ['AGILITY', 'INTELLECT'],
  74: ['STRENGTH', 'AGILITY'],
  75: ['STRENGTH', 'INTELLECT'],
};

function parseNumber(value) {
  if (value === undefined || value === null) return null;
  const number = Number(String(value).replace(/,/g, ''));
  return Number.isFinite(number) ? number : null;
}

function numberPattern() {
  return /\d[\d.,\u00A0\u202F]*/g;
}

function replaceNumbers(text, replacements) {
  let index = 0;
  return String(text).replace(numberPattern(), () => {
    const value = replacements[index];
    index += 1;
    return value === undefined ? '?' : value;
  });
}

function replaceFirstNumber(text, replacement) {
  return String(text).replace(/\d[\d.,\u00A0\u202F]*/, replacement);
}

function normalizeLabel(value) {
  return String(value || '')
    .replace(/^\[|\]$/g, '')
    .replace(/[()]/g, '')
    .trim()
    .toLowerCase();
}

function parseTooltip(html) {
  const source = String(html || '');
  const stats = [...source.matchAll(/<!--(?:stat|rtg)(\d+)-->(?:\+)?\s*([\d.,\u00A0\u202F]+)\s*([^<]*)/g)]
    .map((match) => ({
      marker: Number(match[1]),
      value: parseNumber(match[2]),
      label: normalizeLabel(match[3]),
    }))
    .filter((entry) => entry.value !== null);

  const armorMatch = source.match(/<!--amr-->([\d.,\u00A0\u202F]+)/);
  const damageMatch = source.match(/<!--dmg-->([\d.,\u00A0\u202F]+)\s*-\s*([\d.,\u00A0\u202F]+)/);
  const speedMatch = source.match(/<!--spd-->([\d.,\u00A0\u202F]+)/);
  const dpsMatch = source.match(/<!--dps-->[^0-9]*([\d.,]+)/);

  const money = (className) => {
    const match = source.match(new RegExp(`class="${className}">([\\d.,]+)<`));
    return match?.[1] || null;
  };

  return {
    armor: parseNumber(armorMatch?.[1]),
    damage: damageMatch ? [parseNumber(damageMatch[1]), parseNumber(damageMatch[2])] : null,
    speed: parseNumber(speedMatch?.[1]),
    dps: parseNumber(dpsMatch?.[1]),
    stats,
    sellPrice: {
      gold: money('moneygold'),
      silver: money('moneysilver'),
      copper: money('moneycopper'),
    },
  };
}

// El HTML que devuelve Wowhead es el mismo que usa su web. Se sanea antes de
// enviarlo al navegador: solo necesitamos marcas de color y texto.
function sanitizeTooltipHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe\s*>/gi, '')
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\sstyle\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

function bonusIdsParam(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value)))].sort((a, b) => a - b).join(':');
}

async function fetchWowheadTooltip(itemId, ilvl, locale = 'es_ES', bonusIds = []) {
  const wowheadLocale = WOWHEAD_LOCALES[locale] ?? 0;
  const bonus = bonusIdsParam(bonusIds);
  const key = `${locale}:${itemId}:${ilvl}:${bonus}`;
  const cached = cache.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.value;
  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    try {
      const url = `${TOOLTIP_ENDPOINT}/${encodeURIComponent(itemId)}`
        + `?dataEnv=1&locale=${wowheadLocale}&ilvl=${encodeURIComponent(ilvl)}`
        + (bonus ? `&bonus=${encodeURIComponent(bonus)}` : '');
      const response = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ExchangeDePrecios/1.0)' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Wowhead devolvió ${response.status}`);
      const data = await response.json();
      const html = sanitizeTooltipHtml(data.tooltip || '');
      const values = parseTooltip(html);
      if (!html) throw new Error('Wowhead no devolvió tooltip.');
      const value = { values, html };
      cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
      return value;
    } catch {
      // Si Wowhead no responde se mantiene la ficha base de Blizzard.
      cache.set(key, { value: null, expiresAt: Date.now() + FAILURE_TTL_MS });
      return null;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, task);
  return task;
}

async function fetchScaledValues(itemId, ilvl, locale = 'es_ES', bonusIds = []) {
  const result = await fetchWowheadTooltip(itemId, ilvl, locale, bonusIds);
  return result?.values || null;
}

async function getWowheadTooltipHtml(itemId, ilvl, locale = 'es_ES', bonusIds = []) {
  if (!itemId || !ilvl) return '';
  const result = await fetchWowheadTooltip(itemId, ilvl, locale, bonusIds);
  return result?.html || '';
}

function localeTag(locale) {
  return String(locale || 'es_ES').replace('_', '-');
}

function integer(locale, value) {
  return new Intl.NumberFormat(localeTag(locale)).format(value);
}

function oneDecimal(locale, value) {
  return new Intl.NumberFormat(localeTag(locale), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(value);
}

function twoDecimals(locale, value) {
  return new Intl.NumberFormat(localeTag(locale), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function mapStatValues(entries, tooltipStats) {
  const byType = new Map();
  const pending = [];

  for (const entry of entries) {
    if (/^random stat/.test(entry.label)) {
      pending.push(entry);
      continue;
    }
    const types = LABEL_TYPES[entry.label] || MARKER_TYPES[entry.marker] || [];
    if (!types.length) {
      pending.push(entry);
      continue;
    }
    for (const type of types) byType.set(type, entry.value);
  }

  // Wowhead usa «Random Stat 1/2» cuando el objeto tiene estadísticas
  // aleatorias; Blizzard ya trae el tipo concreto, así que se asignan en orden.
  for (const stat of tooltipStats) {
    if (byType.has(stat.type)) continue;
    const entry = pending.shift();
    if (entry) byType.set(stat.type, entry.value);
  }

  return byType;
}

function applyScaledValues(tooltip, values, locale) {
  if (!tooltip || !values) return tooltip;

  const result = { ...tooltip, stats: (tooltip.stats || []).map((stat) => ({ ...stat })) };

  if (values.armor !== null && result.armor) {
    result.armor = replaceFirstNumber(result.armor, integer(locale, values.armor));
  }

  if (values.damage && result.weapon) {
    result.weapon = { ...result.weapon };
    if (result.weapon.damage && values.damage.every((value) => value !== null)) {
      result.weapon.damage = replaceNumbers(
        result.weapon.damage,
        values.damage.map((value) => integer(locale, value)),
      );
    }
    if (result.weapon.speed && values.speed !== null) {
      result.weapon.speed = replaceFirstNumber(result.weapon.speed, twoDecimals(locale, values.speed));
    }
    if (result.weapon.dps && values.dps !== null) {
      result.weapon.dps = replaceFirstNumber(result.weapon.dps, oneDecimal(locale, values.dps));
    }
  }

  const statValues = mapStatValues(values.stats, result.stats);
  result.stats = result.stats.map((stat) => {
    const value = statValues.get(stat.type);
    if (value === undefined) return stat;
    return { ...stat, text: replaceFirstNumber(stat.text, integer(locale, value)) };
  });

  const hasMoney = ['gold', 'silver', 'copper']
    .some((key) => values.sellPrice?.[key] !== null && values.sellPrice?.[key] !== undefined);
  if (hasMoney && result.sellPrice) {
    result.sellPrice = { ...result.sellPrice };
    for (const key of ['gold', 'silver', 'copper']) {
      // Si Wowhead omite la plata (0s), se quita en vez de conservar la del
      // objeto base, que corresponde a otro item level.
      result.sellPrice[key] = values.sellPrice[key] ?? null;
    }
  }

  return result;
}

async function scaleTooltip(tooltip, itemId, ilvl, locale = 'es_ES', bonusIds = []) {
  if (!tooltip || !ilvl) return tooltip;
  const values = await fetchScaledValues(itemId, ilvl, locale, bonusIds);
  return applyScaledValues(tooltip, values, locale);
}

export {
  scaleTooltip,
  applyScaledValues,
  parseTooltip,
  fetchScaledValues,
  fetchWowheadTooltip,
  getWowheadTooltipHtml,
  sanitizeTooltipHtml,
  mapStatValues,
};
