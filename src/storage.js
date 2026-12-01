export async function kvGet(env, key) {
  if (!env?.STATE) return null;
  const raw = await env.STATE.get(key);
  if (raw === null || raw === undefined) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export async function kvPut(env, key, value, options = {}) {
  if (!env?.STATE) return;
  const payload = typeof value === 'string' ? value : JSON.stringify(value);
  await env.STATE.put(key, payload, options);
}

export async function r2GetJson(bucket, key) {
  if (!bucket) return null;
  const object = await bucket.get(key);
  if (!object) return null;
  return object.json();
}

export async function r2PutJson(bucket, key, value) {
  if (!bucket) return;
  await bucket.put(key, JSON.stringify(value), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
}

export async function r2GetBinary(bucket, key) {
  if (!bucket) return null;
  const object = await bucket.get(key);
  if (!object) return null;
  return {
    body: await object.arrayBuffer(),
    contentType: object.httpMetadata?.contentType || 'application/octet-stream',
  };
}
