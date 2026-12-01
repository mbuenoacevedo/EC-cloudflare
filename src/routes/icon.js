// El CDN de Blizzard es la fuente original de los iconos. Redirect externo:
// el navegador aplica el cacheo inmutable y el Worker no gasta CPU ni R2.
export function handleIcon(request, env, ctx, match) {
  const id = Number(match?.[1]);
  if (!Number.isFinite(id) || id <= 0) {
    return new Response(null, {
      status: 404,
      headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' },
    });
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: `https://render.worldofwarcraft.com/us/icons/56/${id}.jpg`,
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}
