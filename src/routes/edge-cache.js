// Caché de borde de corta duración para las respuestas más caras.
//
// Los precios viven en R2 y cambian cada minuto que el cron refresca un reino,
// así que no se pueden precalcular en R2 sin servir precios congelados (fue el
// problema de los `catresult_*` y `itemdetail_v4` antiguos). En su lugar se
// guarda la respuesta ya calculada en la caché del data center durante 30 s:
// el cliente sigue recibiendo `no-store`, pero las peticiones repetidas
// (paginación, reintentos, varios usuarios del mismo PoP) no vuelven a leer
// R2 ni a reconstruir la lista.
const TTL_SECONDS = 30;

const CACHEABLE = [
  /^\/api\/search$/,
  /^\/api\/search\/suggest$/,
  /^\/api\/category\/items$/,
  /^\/api\/item\/\d+$/,
  /^\/api\/(?:cross|variants|pet)\/lookup$/,
];

export function isEdgeCacheable(pathname) {
  return CACHEABLE.some((pattern) => pattern.test(pathname));
}

export async function edgeCached(request, ctx, produce) {
  const url = new URL(request.url);
  if (url.searchParams.get('nocache') === '1' || request.method !== 'GET'
    || typeof caches === 'undefined') {
    return produce();
  }
  const cache = caches.default;
  let hit = null;
  try {
    hit = await cache.match(request);
  } catch {
    hit = null;
  }
  if (hit) {
    const headers = new Headers(hit.headers);
    // La copia guardada es `public` para que la caché la acepte, pero el
    // navegador debe seguir revalidando contra el borde.
    headers.set('Cache-Control', 'no-store');
    headers.set('X-EC-Cache', 'HIT');
    return new Response(hit.body, { status: hit.status, headers });
  }

  const response = await produce();
  if (response.status !== 200) return response;

  // Se guarda una copia cacheable y se devuelve la original (`no-store`) para
  // que el navegador nunca muestre precios de hace más de 30 s.
  const body = await response.arrayBuffer();
  const storedHeaders = new Headers(response.headers);
  storedHeaders.set('Cache-Control', `public, max-age=${TTL_SECONDS}`);
  storedHeaders.delete('Set-Cookie');
  ctx.waitUntil(cache.put(request, new Response(body, {
    status: 200,
    headers: storedHeaders,
  })).catch(() => {}));

  const headers = new Headers(response.headers);
  headers.set('X-EC-Cache', 'MISS');
  return new Response(body, { status: response.status, headers });
}
