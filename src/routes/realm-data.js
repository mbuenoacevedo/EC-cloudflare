const parsed = new Map();

export async function realmNames(env, locale) {
  let data = parsed.get(locale);
  if (data) return data;
  if (!env.ASSETS) return new Map();
  const response = await env.ASSETS.fetch(
    `https://assets.local/data/realms_${locale}.json`,
  );
  if (!response.ok) return new Map();
  const json = await response.json();
  data = new Map((json.realms || []).map((realm) => [Number(realm.id), realm]));
  if (parsed.size > 16) parsed.clear();
  parsed.set(locale, data);
  return data;
}
