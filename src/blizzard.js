const TOKEN_KEY = 'blizzard:token';

function region(env) {
  return (env.BLIZZARD_REGION || 'eu').toLowerCase();
}

function locale(env) {
  return env.BLIZZARD_LOCALE || 'es_ES';
}

export async function hasCredentials(env) {
  return Boolean(env.BLIZZARD_CLIENT_ID && env.BLIZZARD_CLIENT_SECRET);
}

export async function getToken(env) {
  const cached = await kvGetSafe(env, TOKEN_KEY);
  if (cached && cached.access_token && cached.expiresAt > Date.now() + 30_000) {
    return cached.access_token;
  }
  if (!await hasCredentials(env)) {
    throw new Error('Credenciales de Blizzard no configuradas');
  }

  const basic = btoa(`${env.BLIZZARD_CLIENT_ID}:${env.BLIZZARD_CLIENT_SECRET}`);
  const response = await fetch('https://oauth.battle.net/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!response.ok) throw new Error(`Blizzard OAuth devolvió ${response.status}`);

  const data = await response.json();
  const expiresAt = Date.now() + (Number(data.expires_in) || 86400) * 1000;
  const ttl = Math.max(60, Math.floor((expiresAt - Date.now()) / 1000) - 60);
  await env.STATE.put(TOKEN_KEY, JSON.stringify({ access_token: data.access_token, expiresAt }), {
    expirationTtl: ttl,
  });
  return data.access_token;
}

async function kvGetSafe(env, key) {
  const raw = await env.STATE.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Igual que apiGet, pero deja el cuerpo sin parsear. Lo usa el refresco de
// commodities: 16,8 MB no caben en el límite de CPU de una invocación y deben
// guardarse en R2 antes de trocearse.
export async function apiRawResponse(env, path, options = {}) {
  const token = await getToken(env);
  const url = new URL(`https://${region(env)}.api.blizzard.com${path}`);
  url.searchParams.set('locale', options.locale || locale(env));
  url.searchParams.set('namespace', options.namespace || `dynamic-${region(env)}`);
  for (const [key, value] of Object.entries(options.params || {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    const err = new Error(`Blizzard API devolvió ${response.status} en ${path}`);
    err.status = response.status;
    throw err;
  }
  return response;
}

export async function apiGet(env, path, options = {}) {
  const response = await apiRawResponse(env, path, options);
  return response.json();
}

export function auctionsPath(realmId) {
  return `/data/wow/connected-realm/${encodeURIComponent(realmId)}/auctions`;
}

export function connectedRealmsPath() {
  return '/data/wow/connected-realm/index';
}
