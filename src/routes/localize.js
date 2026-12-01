import { createConfig, resolveLocale } from '../config.js';
import { cachedObject } from './cache.js';
import { lookupLocalized } from './localize-assets.js';

function parseIds(value) {
  const seen = new Set();
  return String(value || '').split(',')
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isFinite(id) && id > 0 && !seen.has(id) && seen.add(id))
    .slice(0, 100);
}

export async function handleLocalize(request, env) {
  const url = new URL(request.url);
  const params = url.searchParams;
  const config = createConfig(env);
  const locale = resolveLocale(params.get('locale'), config.locale);
  const itemIds = parseIds(params.get('ids'));
  const speciesIds = parseIds(params.get('species'));
  // Los ids llegan de filas ya filtradas por search/category (solo subastas
  // reales). El servidor original los marcaba como UNKNOWN contra el snapshot
  // para conservarlos; aquí no hay que volver a descartarlos por BoP.
  const items = {};
  await Promise.all(itemIds.map(async (id) => {
    const object = await cachedObject(env, `${locale}:${id}`);
    const item = object ? await object.json() : await lookupLocalized(env, locale, 'items', id);
    if (!item) return;
    items[String(id)] = {
      id,
      name: item.name,
      icon: item.icon,
      iconUrl: item.iconUrl || '',
      itemLevel: item.itemLevel ?? null,
      quality: item.quality,
      classId: item.classId ?? null,
      subclassId: item.subclassId ?? null,
      inventoryType: item.inventoryType || null,
      inventoryName: item.inventoryName || null,
    };
  }));

  const pets = {};
  await Promise.all(speciesIds.map(async (id) => {
    const object = await cachedObject(env, `pet:${locale}:${id}`);
    const pet = object ? await object.json() : await lookupLocalized(env, locale, 'pets', id);
    if (!pet) return;
    pets[String(id)] = {
      id,
      name: pet.name,
      icon: pet.iconUrl || pet.icon || '',
      iconUrl: pet.iconUrl || '',
      type: pet.type || '',
    };
  }));

  return new Response(JSON.stringify({ items, pets }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
