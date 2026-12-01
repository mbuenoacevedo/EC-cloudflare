export const SUPPORTED_LOCALES = [
  'es_ES', 'es_MX', 'en_US', 'fr_FR', 'de_DE',
  'it_IT', 'pt_BR', 'ru_RU', 'ko_KR', 'zh_CN', 'zh_TW',
];

export function createConfig(env = {}) {
  const region = ['us', 'eu', 'kr', 'tw'].includes(String(env.BLIZZARD_REGION || '').toLowerCase())
    ? String(env.BLIZZARD_REGION).toLowerCase()
    : 'eu';
  const defaultLocale = region === 'us' ? 'en_US' : 'es_ES';
  const requested = env.BLIZZARD_LOCALE || defaultLocale;
  const locale = SUPPORTED_LOCALES.includes(requested) ? requested : 'en_US';
  const auctionCacheSeconds = Number.parseInt(env.AUCTION_CACHE_SECONDS || '', 10) || 900;

  return {
    clientId: env.BLIZZARD_CLIENT_ID || '',
    clientSecret: env.BLIZZARD_CLIENT_SECRET || '',
    region,
    locale,
    auctionCacheSeconds,
    demoMode: env.DEMO_MODE === 'true' || !env.BLIZZARD_CLIENT_ID || !env.BLIZZARD_CLIENT_SECRET,
  };
}

export function resolveLocale(value, fallback = 'es_ES') {
  return SUPPORTED_LOCALES.includes(value) ? value : fallback;
}
