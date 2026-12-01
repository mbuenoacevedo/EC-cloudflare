// Precalcula tooltips de Wowhead ya saneados para los objetos con más subastas.
// Se sirven como assets estáticos; el Worker solo hace un lookup por item/nivel.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = path.join(os.tmpdir(), 'opencode');
const VAR_DIR = path.join(TMP, 'item-variant-index');
const DATA_DIR = path.resolve('web', 'data');
const OUT_DIR = path.join(DATA_DIR, 'tip');
const LOCALES = { en_US: 0, es_ES: 6, es_MX: 11 };
const ITEM_LIMIT = Number(process.env.ITEM_LIMIT || 120);
const LEVEL_LIMIT = Number(process.env.LEVEL_LIMIT || 3);
// IDs de regresión verificados contra el servidor original: siempre se
// incluyen aunque por volumen de subastas no entren en el top.
const FORCE_IDS = [
  271436, 225721, 225377, 232661, 213501, 240867,
  36581, 186149, 24994, 274889, 251783, 222680, 167081,
];
const FORCE_LEVELS = {
  271436: [318], 225721: [80], 225377: [80], 232661: [92],
  213501: [80], 240867: [278], 36581: [14], 186149: [44],
  24994: [14], 274889: [1], 251783: [192], 222680: [80],
};
const CONCURRENCY = Number(process.env.TOOLTIP_CONCURRENCY || 4);
const ENDPOINT = 'https://nether.wowhead.com/tooltip/item';

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const ranked = [];
for (const name of fs.readdirSync(VAR_DIR).filter((file) => file.endsWith('.json'))) {
  const data = JSON.parse(fs.readFileSync(path.join(VAR_DIR, name), 'utf8'));
  for (const [rawId, variants] of Object.entries(data)) {
    let weight = 0;
    const levels = new Map();
    for (const variant of variants) {
      const level = Number(variant[0]);
      const count = Number(variant[5]) || 0;
      weight += count;
      if (!Number.isFinite(level) || level <= 0) continue;
      const key = `${level}|${(variant[1] || []).join(':')}`;
      if (!levels.has(key)) levels.set(key, { level, bonuses: variant[1] || [], count: 0 });
      levels.get(key).count += count;
    }
    ranked.push({ id: Number(rawId), weight, levels: [...levels.values()] });
  }
}
ranked.sort((a, b) => b.weight - a.weight);
const byId = new Map(ranked.map((item) => [item.id, item]));
const hot = ranked.slice(0, ITEM_LIMIT);
for (const id of FORCE_IDS) {
  if (!byId.has(id)) continue;
  if (!hot.some((item) => item.id === id)) hot.push(byId.get(id));
}

function sanitize(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe\s*>/gi, '')
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\sstyle\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

async function fetchTooltip(itemId, level, bonuses, localeId) {
  const bonus = [...new Set(bonuses)].sort((a, b) => a - b).join(':');
  const url = `${ENDPOINT}/${itemId}?dataEnv=1&locale=${localeId}&ilvl=${level}`
    + (bonus ? `&bonus=${encodeURIComponent(bonus)}` : '');
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ExchangeDePrecios/1.0)' },
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 429 || response.status >= 500) {
        await response.arrayBuffer().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
        continue;
      }
      if (!response.ok) return null;
      const data = await response.json();
      const html = sanitize(data.tooltip || '');
      return html ? [level, bonus, html] : null;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  return null;
}

const jobs = [];
for (const [locale, localeId] of Object.entries(LOCALES)) {
  const dir = path.join(OUT_DIR, locale);
  fs.mkdirSync(dir, { recursive: true });
  for (const item of hot) {
    const levels = item.levels.sort((a, b) => b.count - a.count).slice(0, LEVEL_LIMIT);
    for (const entry of levels) {
      jobs.push({ locale, localeId, id: item.id, level: entry.level, bonuses: entry.bonuses });
    }
    for (const level of FORCE_LEVELS[item.id] || []) {
      if (levels.some((entry) => entry.level === level)) continue;
      const variant = item.levels.find((entry) => entry.level === level);
      jobs.push({
        locale, localeId, id: item.id, level,
        bonuses: variant?.bonuses || [],
      });
    }
  }
}

const results = new Map();
for (const locale of Object.keys(LOCALES)) {
  results.set(locale, Array.from({ length: 64 }, () => ({})));
}
let next = 0;
let done = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++];
    const value = await fetchTooltip(job.id, job.level, job.bonuses, job.localeId);
    if (value) {
      const buckets = results.get(job.locale);
      const bucket = buckets[job.id % 64];
      const list = bucket[String(job.id)] || (bucket[String(job.id)] = []);
      list.push(value);
    }
    done += 1;
    if (done % 100 === 0) console.log(`progreso: ${done}/${jobs.length}`);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

let bytes = 0;
for (const [locale, buckets] of results) {
  for (let bucket = 0; bucket < buckets.length; bucket += 1) {
    const json = JSON.stringify(buckets[bucket]);
    fs.writeFileSync(path.join(OUT_DIR, locale, `${bucket}.json`), json);
    bytes += Buffer.byteLength(json);
  }
}
console.log(`tooltips: ${hot.length} objetos, ${jobs.length} peticiones, ${(bytes / 1024 / 1024).toFixed(2)} MB`);
