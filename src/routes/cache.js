const JSON_TYPE = 'application/json; charset=utf-8';

// Reproduce la sanitización de `saveItemToDisk` del servidor original para que
// las claves de R2 coincidan con los archivos ya generados por EC.
export function legacyFileName(key) {
  return `${String(key).replace(/[:\\/*?<>|"]/g, '_')}.json`;
}

export async function cachedObject(env, key, bucket = env?.ITEMS) {
  const target = bucket || env?.ITEMS;
  if (!target) return null;
  return target.get(legacyFileName(key));
}

export function streamJson(object, status = 200) {
  return new Response(object.body, {
    status,
    headers: {
      'Content-Type': JSON_TYPE,
      'Cache-Control': 'no-store',
      ...(object.size ? { 'Content-Length': String(object.size) } : {}),
    },
  });
}

export async function cachedJson(env, key, transform = null, bucket = env.ITEMS) {
  const object = await cachedObject(env, key, bucket);
  if (!object) return null;
  if (!transform) return streamJson(object);
  const value = await object.json();
  return new Response(JSON.stringify(transform(value)), {
    status: 200,
    headers: { 'Content-Type': JSON_TYPE, 'Cache-Control': 'no-store' },
  });
}
