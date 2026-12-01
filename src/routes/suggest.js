import { createConfig, resolveLocale } from '../config.js';
import { cachedJson } from './cache.js';
import { parsePetQuery } from './search.js';
import { searchNameIndex } from './name-index.js';

function reply(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function handleSuggest(request, env) {
  const url = new URL(request.url);
  const config = createConfig(env);
  const locale = resolveLocale(url.searchParams.get('locale'), config.locale);
  const query = String(url.searchParams.get('q') || '').trim();
  const { text, level } = parsePetQuery(query);

  // El frontend resuelve las sugerencias contra /api/search/index. Este
  // endpoint solo es el respaldo para nombres no incluidos en el índice.
  if (text.length < 2) return reply({ items: [] });

  const response = await cachedJson(env, `search:${locale}:${text.toLocaleLowerCase()}`);
  if (response) {
    const found = await response.json();
    const items = (Array.isArray(found) ? found : []).slice(0, 30).map((item) => ({
      id: item.id,
      name: item.name,
      quality: item.quality,
      icon: item.icon,
      iconUrl: item.iconUrl || item.icon || '',
      itemLevel: item.itemLevel || null,
      classId: item.classId || null,
      subclassId: item.subclassId || null,
      inventoryType: item.inventoryType || null,
    }));
    return reply({ items, levelHint: level });
  }

  const local = await searchNameIndex(env, locale, text, {
    levelHint: level,
    itemLimit: 30,
    petLimit: text.length < 4 ? 8 : 12,
  });
  return reply({ items: local.suggestions, levelHint: level || null });
}
