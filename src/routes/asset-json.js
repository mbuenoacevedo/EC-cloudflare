import { createConfig, resolveLocale } from '../config.js';

function assetRedirect(asset) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: `/data/${asset}`,
      'Cache-Control': 'public, max-age=300',
    },
  });
}

export function handleRealms(request, env) {
  const config = createConfig(env);
  const locale = resolveLocale(new URL(request.url).searchParams.get('locale'), config.locale);
  return assetRedirect(`realms_${locale}.json`);
}

export function handleCategories(request, env) {
  const config = createConfig(env);
  const locale = resolveLocale(new URL(request.url).searchParams.get('locale'), config.locale);
  return assetRedirect(`categories_${locale}.json`);
}

export async function handleSearchIndex(request, env) {
  const config = createConfig(env);
  const locale = resolveLocale(new URL(request.url).searchParams.get('locale'), config.locale);
  // El cliente puede fusionar el índice estático con los overlays dinámicos de
  // parches nuevos. La ruta conserva el mismo payload que antes para no romper
  // cargas antiguas ni el frontend actual.
  if (new URL(request.url).searchParams.get('dynamic') === '1') {
    const { loadDynamicRows } = await import('../dynamic-index.js');
    const [items, pets] = await Promise.all([
      env.ITEMS?.get(`dyn_items_${locale}.json`),
      env.ITEMS?.get(`dyn_pets_${locale}.json`),
    ]);
    const dynamic = {
      items: items ? (await items.json()).items || [] : [],
      pets: pets ? (await pets.json()).pets || [] : [],
    };
    // Compatibilidad: si existen las claves antiguas por locale combinado.
    if (!dynamic.items.length && !dynamic.pets.length) {
      const fallback = await loadDynamicRows(env, locale);
      dynamic.items = fallback.items || [];
      dynamic.pets = fallback.pets || [];
    }
    return new Response(JSON.stringify(dynamic), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=60',
      },
    });
  }
  return assetRedirect(`searchindex_${locale}.json`);
}
