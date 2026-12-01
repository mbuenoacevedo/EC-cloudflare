'use strict';

const elements = {
  realmSelect: document.getElementById('realmSelect'),
  searchInput: document.getElementById('searchInput'),
  searchSpinner: document.getElementById('searchSpinner'),
  resultCount: document.getElementById('resultCount'),
  resultsBody: document.getElementById('resultsBody'),
  resultsHead: document.querySelector('.price-table thead'),
  snapshotInfo: document.getElementById('snapshotInfo'),
  lastPriceUpdate: document.getElementById('lastPriceUpdate'),
  errorBox: document.getElementById('errorBox'),
  crossRealmBar: document.getElementById('crossRealmBar'),
  crossRealmIcon: document.getElementById('crossRealmIcon'),
  crossRealmText: document.getElementById('crossRealmText'),
  crossRealmButton: document.getElementById('crossRealmButton'),
  detailContent: document.getElementById('detailContent'),
  categoryTree: document.getElementById('categoryTree'),
  categorySearchButton: document.getElementById('categorySearchButton'),
  localeSelect: document.getElementById('localeSelect'),
  itemTooltip: document.getElementById('itemTooltip'),
  suggestBox: document.getElementById('suggestBox'),
};

const PRIMARY_STATS = new Set(['AGILITY', 'INTELLECT', 'STRENGTH']);
const SECONDARY_STATS = new Set([
  'CRIT_RATING', 'CRITICAL_STRIKE', 'VERSATILITY', 'VERSATILITY_RATING',
  'MASTERY_RATING', 'HASTE_RATING',
]);
const TERTIARY_STATS = new Set([
  'SPEED', 'SPEED_RATING', 'LEECH', 'LEECH_RATING',
  'AVOIDANCE', 'AVOIDANCE_RATING', 'INDESTRUCTIBLE',
]);

const QUALITY_HEX = {
  POOR: '#9d9d9d',
  COMMON: '#e7e9ee',
  UNCOMMON: '#5fd36b',
  RARE: '#5d9cf0',
  EPIC: '#bd77ef',
  LEGENDARY: '#f0a44a',
  ARTIFACT: '#e4764d',
  HEIRLOOM: '#d8c26a',
};

// Cambiar este número fuerza una descarga nueva del índice tras un cambio de
// formato o de lector; evita que el navegador reutilice un índice antiguo.
const SEARCH_INDEX_VERSION = 9;

const state = {
  locale: localStorage.getItem('exchange.locale') || 'es_ES',
  status: null,
  metadataLocale: null,
  errorInfo: null,
  realmId: null,
  categories: [],
  category: null,
  // Categoría marcada en el árbol: el botón «Buscar» la consulta cuando se pulsa.
  selectedCategory: null,
  prefetchedCategories: new Set(),
  realms: [],
  items: [],
  itemIndex: new Map(),
  snapshot: null,
  resultLabel: '',
  sort: { key: null, direction: 1 },
  detail: null,
  detailRequest: null,
  detailSort: { key: null, direction: 1 },
  selectedId: null,
  selectedIlvl: null,
  selectedPetKey: null,
  // Clave exacta de la variante seleccionada (nivel + bonos + estadísticas).
  selectedVariantKey: null,
  requestId: 0,
  searchTimer: null,
  suggestions: [],
  suggestRequest: 0,
  suggestIndex: -1,
  suggestLevelHint: null,
  // Índice local de nombres: una sola descarga por idioma y búsqueda en memoria.
  searchIndex: null,
  searchIndexLocale: null,
  searchIndexInflight: null,
  // Resultados de la búsqueda puntual entre reinos de mascotas.
  crossRealmResults: new Map(),
  crossRealmMode: false,
  lastCrossQuery: null,
  crossRealmOffer: null,
  crossRealmLoading: false,
  // Objeto elegido en las sugerencias (o en los resultados). Se conserva aunque
  // el reino actual no tenga subastas suyas, para poder buscarlo en otros reinos.
  crossSelection: null,
  // Etiqueta del listado en forma estructurada: se puede recomponer al cambiar
  // de idioma sin repetir la búsqueda (el texto buscado puede estar en otro idioma).
  resultLabelData: null,
  // Nodos desplegados del árbol. Al abrir la página todo empieza contraído;
  // la preferencia guardada solo se usa durante la sesión actual.
  categoryExpanded: new Set(),
};

// Traducción de la interfaz. Los datos del servidor (objetos, reinos,
// categorías y tooltips) ya llegan en el idioma seleccionado.
function t(key, vars = {}) {
  // Sin caída a otro idioma: si falta una clave en el locale activo se muestra
  // la clave, nunca una traducción en español o inglés.
  const table = UI_STRINGS[state.locale] || {};
  let text = table[key] ?? key;
  for (const [name, value] of Object.entries(vars)) {
    text = text.split(`{${name}}`).join(String(value));
  }
  return text;
}

function countText(key, count) {
  return t(Number(count) === 1 ? `${key}One` : `${key}Many`, { count });
}

function languageTag() {
  return state.locale.replace('_', '-');
}

function fmt(value) {
  return Number(value).toLocaleString(languageTag());
}

function formatDateTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toLocaleString(languageTag(), {
    year: 'numeric', month: 'short', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    timeZoneName: 'short',
  });
}

function renderLastPriceUpdate() {
  // `warmup.lastFinishedAt` es el latido del cron (cada minuto). El aviso debe
  // mostrar cuándo se regeneraron precios y objetos de los 83 reinos.
  const value = state.status?.priceIndexBuiltAt;
  const date = value ? formatDateTime(value) : null;
  elements.lastPriceUpdate.textContent = date
    ? t('lastPriceUpdateAt', { date })
    : t('lastPriceUpdatePending');
}

function applyStaticTranslations() {
  document.documentElement.lang = languageTag();
  // El nombre de la página no se traduce; solo su descripción.
  document.title = `Ethereal Consortium — ${t('tagline')}`;
  for (const node of document.querySelectorAll('[data-i18n]')) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
    node.placeholder = t(node.dataset.i18nPlaceholder);
  }
  for (const node of document.querySelectorAll('[data-i18n-title]')) {
    node.title = t(node.dataset.i18nTitle);
  }
  for (const node of document.querySelectorAll('[data-i18n-aria]')) {
    node.setAttribute('aria-label', t(node.dataset.i18nAria));
  }
  renderLastPriceUpdate();
  updateCrossRealmButton();
  if (state.errorInfo && !elements.errorBox.hidden) {
    const { key, vars, fallback } = state.errorInfo;
    const translated = key ? t(key, vars) : null;
    elements.errorBox.textContent = translated && translated !== key ? translated : fallback;
  }
}

function currentResultLabel() {
  const data = state.resultLabelData;
  if (!data) return state.resultLabel;
  if (data.kind === 'category') return data.label;
  if (data.kind === 'cross') {
    const level = data.level ? ` · ${t('level')} ${data.level}` : '';
    return `«${data.query}»${level} · ${countText('realmCount', data.realmCount)}`;
  }
  return `«${data.query}»`;
}

const tooltipCache = new Map();
let tooltipTimer = null;
let tooltipRequest = 0;
let tooltipRow = null;
let tooltipKey = null;
let tooltipX = 0;
let tooltipY = 0;

const QUALITY_CLASSES = {
  POOR: 'poor',
  COMMON: 'common',
  UNCOMMON: 'uncommon',
  RARE: 'rare',
  EPIC: 'epic',
  LEGENDARY: 'legendary',
  ARTIFACT: 'artifact',
  HEIRLOOM: 'heirloom',
};

// Wowhead usa prefijos de ruta, no subdominios: /es es España, /mx México,
// /cn chino simplificado y /tw chino tradicional. No existe /en-gb.
const WOWHEAD_PATHS = {
  es_ES: 'es',
  es_MX: 'mx',
  en_US: '',
  fr_FR: 'fr',
  de_DE: 'de',
  it_IT: 'it',
  pt_BR: 'pt',
  ru_RU: 'ru',
  ko_KR: 'ko',
  zh_CN: 'cn',
  zh_TW: 'tw',
};

function itemLevelLabel(item) {
  const level = Number(item?.itemLevel);
  if (Number.isFinite(level) && level > 0) return String(level);
  if (item?.petKey || item?.petSpeciesId) {
    return item.petLevel ? t('levelShort', { level: item.petLevel }) : '—';
  }
  return '—';
}

function sortValue(item, key) {
  if (key === 'itemLevel') {
    const level = Number(item?.itemLevel);
    if (Number.isFinite(level) && level > 0) return level;
    if (item?.petKey || item?.petSpeciesId) return Number(item.petLevel) || null;
    return null;
  }
  if (key === 'price') return item?.price?.min ?? null;
  if (key === 'quantity') return item?.price?.quantity ?? null;
  if (key === 'realmCount') return item?.realmCount ?? null;
  if (key === 'realm') return item?.realmName || null;
  return null;
}

function sortedItems(items) {
  const { key, direction } = state.sort;
  if (!key) return items;

  return [...items].sort((a, b) => {
    const first = sortValue(a, key);
    const second = sortValue(b, key);
    const localeTag = languageTag();
    if (first == null && second == null) {
      return a.name.localeCompare(b.name, localeTag) || a.id - b.id;
    }
    if (first == null) return 1;
    if (second == null) return -1;
    if (typeof first === 'string' || typeof second === 'string') {
      return String(first).localeCompare(String(second), localeTag) * direction
        || a.name.localeCompare(b.name, localeTag)
        || a.id - b.id;
    }
    return (first - second) * direction
      || a.name.localeCompare(b.name, localeTag)
      || a.id - b.id;
  });
}

function updateSortHeaders() {
  for (const button of document.querySelectorAll('.sort-button')) {
    const active = button.dataset.sort === state.sort.key;
    const direction = active ? (state.sort.direction === 1 ? 'asc' : 'desc') : '';
    button.classList.toggle('active', active);
    button.querySelector('.sort-indicator').textContent = direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕';
    const header = button.closest('th[data-sort]');
    if (header) header.setAttribute('aria-sort', active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none');
  }
}

function toggleSort(key) {
  if (state.sort.key === key) {
    state.sort.direction *= -1;
  } else {
    state.sort = { key, direction: 1 };
  }
  renderResults(state.items, state.snapshot, currentResultLabel(), state.crossRealmMode);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

// Precios con monedas de WoW: el número seguido de su moneda de oro, plata o
// cobre. Se devuelve HTML porque se inserta en celdas y tooltips.
function formatCopper(value) {
  const copper = Math.max(0, Math.floor(Number(value) || 0));
  const gold = Math.floor(copper / 10_000);
  const silver = Math.floor((copper % 10_000) / 100);
  const bronze = copper % 100;
  const parts = [];
  const labels = [];
  const coin = (amount, type) => {
    parts.push(`<span class="money money-${type}">${fmt(amount)}`
      + `<i class="coin coin-${type}" aria-hidden="true"></i></span>`);
    labels.push(`${fmt(amount)} ${t(type)}`);
  };
  if (gold) coin(gold, 'gold');
  if (silver) coin(silver, 'silver');
  if (bronze || !parts.length) coin(bronze, 'copper');
  return `<span class="money-wrap" title="${labels.join(', ')}">${parts.join('')}</span>`;
}

function qualityClass(quality) {
  return `q-${QUALITY_CLASSES[String(quality || 'COMMON').toUpperCase()] || 'common'}`;
}

function qualityLabel(quality) {
  const key = `quality.${String(quality || 'COMMON').toUpperCase()}`;
  return UI_STRINGS[state.locale]?.[key] || String(quality || key);
}

// Blizzard numera las razas de las mascotas (3-12 macho, 13-22 hembra), pero
// cada par corresponde al mismo tipo. Mostramos el código de dos letras que
// usan Wowhead y los addons del juego.
const PET_BREED_CODES = {
  3: 'B/B', 13: 'B/B',
  4: 'P/P', 14: 'P/P',
  5: 'S/S', 15: 'S/S',
  6: 'H/H', 16: 'H/H',
  7: 'H/P', 17: 'H/P',
  8: 'P/S', 18: 'P/S',
  9: 'H/S', 19: 'H/S',
  10: 'P/B', 20: 'P/B',
  11: 'S/B', 21: 'S/B',
  12: 'H/B', 22: 'H/B',
};

function petBreedCode(id) {
  return PET_BREED_CODES[Number(id)] || null;
}

// El CDN de Blizzard es lento desde el navegador. El servidor ya guarda esos
// iconos en caché local, así que se piden siempre a /api/icon/<id>.
function localIconUrl(value) {
  const icon = String(value || '');
  const match = icon.match(/^https?:\/\/render\.worldofwarcraft\.com\/[^/]+\/icons\/\d+\/(\d+)\.(?:jpg|png)$/i);
  return match ? `/api/icon/${match[1]}.jpg` : icon;
}

function iconHtml(item, className) {
  const icon = localIconUrl(item?.iconUrl || item?.icon || '');
  if (/^(?:https?:\/\/|\/)/i.test(icon)) {
    return `<img class="${className}" src="${escapeHtml(icon)}" alt="" loading="lazy">`;
  }
  const initial = (item?.name || '?').trim().charAt(0).toUpperCase() || '?';
  return `<span class="${className}" aria-hidden="true">${escapeHtml(initial)}</span>`;
}

function wowheadUrl(item) {
  const path = WOWHEAD_PATHS[state.locale] ?? '';
  const prefix = path ? `/${path}` : '';
  const entity = item?.petSpeciesId
    ? `pet=${Number(item.petSpeciesId)}`
    : `item=${Number(item?.id)}`;
  return `https://www.wowhead.com${prefix}/${entity}`;
}

function wowheadLinkHtml(item) {
  return `<a class="wowhead-link" href="${escapeHtml(wowheadUrl(item))}" target="_blank" rel="noopener noreferrer"
      title="${escapeHtml(t('viewOnWowhead', { locale: state.locale }))}" aria-label="${escapeHtml(t('openWowhead'))}">
      <img src="/wowhead-rocket.png" width="24" height="24" alt="" aria-hidden="true">
    </a>`;
}

async function fetchJson(url, options = {}) {
  const localizedUrl = url.startsWith('/api/') && !/[?&]locale=/.test(url)
    ? `${url}${url.includes('?') ? '&' : '?'}locale=${encodeURIComponent(state.locale)}`
    : url;
  const response = await fetch(localizedUrl, {
    headers: { Accept: 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({
    error: t('invalidResponse'), code: 'invalidResponse',
  }));
  if (!response.ok) {
    const translated = data.code && t(data.code) !== data.code ? t(data.code) : null;
    const error = new Error(translated || data.error || `Error ${response.status}`);
    error.code = data.code || null;
    throw error;
  }
  return data;
}

function showError(value) {
  const message = typeof value === 'string' ? value : (value?.message ?? String(value));
  const code = typeof value === 'string' ? null : (value?.code || null);
  state.errorInfo = { key: code, vars: {}, fallback: message };
  elements.errorBox.textContent = message;
  elements.errorBox.hidden = false;
}

function hideError() {
  elements.errorBox.hidden = true;
  elements.errorBox.textContent = '';
  state.errorInfo = null;
}

function showSpinner(visible) {
  elements.searchSpinner.hidden = !visible;
}

function renderResultsHeader(crossRealm = false) {
  elements.resultsHead.innerHTML = `<tr>
    <th>${escapeHtml(t('item'))}</th>
    ${crossRealm ? `<th data-sort="realmCount" aria-sort="none"><button class="sort-button" type="button" data-sort="realmCount">${escapeHtml(t('realms'))} <span class="sort-indicator" aria-hidden="true"></span></button></th>` : ''}
    <th class="num" data-sort="itemLevel" aria-sort="none"><button class="sort-button" type="button" data-sort="itemLevel">${escapeHtml(t('itemLevel'))} <span class="sort-indicator" aria-hidden="true"></span></button></th>
    <th class="num" data-sort="price" aria-sort="none"><button class="sort-button" type="button" data-sort="price">${escapeHtml(t('minPrice'))} <span class="sort-indicator" aria-hidden="true"></span></button></th>
    <th class="num" data-sort="quantity" aria-sort="none"><button class="sort-button" type="button" data-sort="quantity">${escapeHtml(t('quantity'))} <span class="sort-indicator" aria-hidden="true"></span></button></th>
  </tr>`;
}

function setEmptyResults(message) {
  hideTooltip();
  hideCrossRealmBar();
  state.crossRealmMode = false;
  renderResultsHeader(false);
  state.items = [];
  state.itemIndex = new Map();
  state.detail = null;
  state.detailRequest = null;
  state.selectedId = null;
  state.selectedIlvl = null;
  state.selectedPetKey = null;
  state.selectedVariantKey = null;
  state.crossRealmResults.clear();
  // state.crossSelection se conserva: aunque este reino no tenga el objeto,
  // el botón de otros reinos debe seguir apuntando a la sugerencia elegida.
  state.resultLabelData = null;
  elements.resultCount.textContent = '';
  elements.resultsBody.innerHTML = `<tr><td colspan="4" class="empty">${escapeHtml(message)}</td></tr>`;
  elements.detailContent.innerHTML = `<div class="detail-empty"><p>${escapeHtml(t('selectItemDetail'))}</p></div>`;
  updateCrossRealmButton();
}

// La barra está siempre visible y el botón siempre se puede pulsar. Al cambiar
// de búsqueda solo se olvida la consulta anterior; el objeto elegido se mantiene.
function hideCrossRealmBar() {
  state.lastCrossQuery = null;
  state.crossRealmOffer = null;
  updateCrossRealmButton();
}

function crossSelectedItem() {
  let selected = null;
  if (state.selectedVariantKey && state.itemIndex.has(state.selectedVariantKey)) {
    selected = state.itemIndex.get(state.selectedVariantKey);
  } else if (!state.crossSelection && state.selectedId != null) {
    selected = state.items.find((item) => item.id === state.selectedId
      && (item.itemLevel ?? null) === state.selectedIlvl
      && (item.petKey || null) === (state.selectedPetKey || null)) || null;
  }
  if (!selected) return state.crossSelection || null;
  // La fila puede venir de una respuesta ya cacheada en otro idioma. La
  // selección conserva siempre el nombre y el icono del locale activo.
  const cross = state.crossSelection;
  if (!cross || Number(cross.id) !== Number(selected.id)
    || Number(cross.petSpeciesId || 0) !== Number(selected.petSpeciesId || 0)) {
    return selected;
  }
  return {
    ...selected,
    name: cross.name || selected.name,
    icon: cross.icon || selected.icon,
    iconUrl: cross.iconUrl || selected.iconUrl,
  };
}

function renderCrossSelectionIcon(item) {
  const icon = localIconUrl(item?.iconUrl || item?.icon || '');
  elements.crossRealmIcon.replaceChildren();
  if (/^(?:https?:\/\/|\/)/i.test(icon)) {
    const image = document.createElement('img');
    image.src = icon;
    image.alt = '';
    image.loading = 'lazy';
    elements.crossRealmIcon.append(image);
    return;
  }
  const initial = document.createElement('span');
  initial.textContent = (item?.name || '?').trim().charAt(0).toUpperCase() || '?';
  elements.crossRealmIcon.append(initial);
}

function updateCrossRealmButton() {
  const selected = crossSelectedItem();
  elements.crossRealmButton.textContent = state.crossRealmLoading
    ? t('searching')
    : t('searchOtherRealms');
  // Siempre habilitado: el objeto puede no estar en el reino actual y aun así
  // debe poder consultarse en el resto de reinos.
  elements.crossRealmButton.disabled = false;
  elements.crossRealmText.textContent = selected
    ? t('crossRealmSelected', { name: selected.name })
    : t('crossRealmSelectItem');
  renderCrossSelectionIcon(selected);
}

// Al cambiar de idioma se mantiene el mismo objeto, pero su nombre y su icono
// deben volver a tomarse del locale activo (nunca de la caché anterior).
async function refreshCrossSelectionLocale() {
  if (!state.crossSelection) return;
  const previousName = state.crossSelection.name;
  const speciesId = Number(state.crossSelection.petSpeciesId) || 0;
  const itemId = Number(state.crossSelection.id) || 0;
  if (!speciesId && !itemId) return;

  let localized = null;
  const index = await ensureSearchIndex();
  if (index) {
    if (speciesId) {
      const row = index.pets.find((entry) => Number(entry[0]) === speciesId);
      if (row) {
        localized = {
          id: 82800,
          petSpeciesId: speciesId,
          name: row[1],
          ...(row[3] ? { icon: row[3], iconUrl: row[3] } : {}),
          itemLevel: null,
          quality: 'RARE',
          classId: 17,
        };
      }
    } else {
      const row = index.items.find((entry) => Number(entry[0]) === itemId);
      if (row) {
        localized = {
          name: row[1],
          ...(row[4] ? { icon: row[4], iconUrl: row[4] } : {}),
          itemLevel: row[5] || state.crossSelection.itemLevel || null,
          quality: row[3],
          classId: row[6],
          subclassId: row[7],
          inventoryType: row[8],
        };
      }
    }
  }
  if (!localized) {
    try {
      const realm = Number(state.realmId) > 0 ? `realm=${state.realmId}&` : '';
      const query = `${realm}${speciesId ? `species=${speciesId}` : `ids=${itemId}`}`;
      const data = await fetchJson(`/api/localize?${query}`);
      const value = speciesId ? data.pets?.[speciesId] : data.items?.[itemId];
      if (value?.name) localized = value;
    } catch {
      // Si no hay traducción, se conserva la selección anterior.
    }
  }
  if (!localized) return;
  state.crossSelection = { ...state.crossSelection, ...localized };
  if (normalizeSearchText(elements.searchInput.value) === normalizeSearchText(previousName)) {
    elements.searchInput.value = localized.name;
  }
  updateCrossRealmButton();
}

// Conservado para llamadas antiguas: la oferta ya depende de la selección.
function offerCrossRealmSearch() {
  updateCrossRealmButton();
}

function crossItemKey(item) {
  if (item?.variantKey) return String(item.variantKey);
  return `${item?.id ?? ''}:${item?.itemLevel ?? ''}:${item?.petKey || ''}`;
}

const TERTIARY_LABEL_KEYS = new Map([
  [61, 'statSpeed'],
  [62, 'statLeech'],
  [63, 'statAvoidance'],
  [64, 'statIndestructible'],
]);

function variantTerms(item) {
  const terms = [];
  const level = itemLevelLabel(item);
  if (level && level !== '—') terms.push(level);
  if (item?.upgradeTrack) terms.push(item.upgradeTrack);
  for (const stat of item?.variant?.stats || []) {
    const key = TERTIARY_LABEL_KEYS.get(Number(stat));
    if (key) terms.push(t(key));
  }
  return terms;
}

function variantDetailTitle(item) {
  const terms = variantTerms(item);
  const bonuses = item?.variant?.bonuses || [];
  if (bonuses.length) terms.push(t('bonuses', { ids: bonuses.join(', ') }));
  const modifiers = (item?.variant?.modifiers || [])
    .map((modifier) => `${modifier.type}:${modifier.value}`);
  if (modifiers.length) terms.push(modifiers.join(', '));
  return terms.join(' · ');
}

// Si todavía no hay fila seleccionada (por ejemplo, el objeto no está en este
// reino), se resuelve el texto escrito con el índice local. Solo si el índice
// no conoce ese nombre se pregunta al endpoint de sugerencias, nunca al de
// otros reinos con q=<nombre>.
async function resolveCrossSelection() {
  const query = elements.searchInput.value.trim();
  const current = crossSelectedItem();
  if (current) {
    const written = normalizeSearchText(query);
    const chosen = normalizeSearchText(current.name);
    // La fila elegida sigue siendo válida mientras el texto escrito sea su
    // nombre (o una parte). Si el usuario escribe otro objeto, se resuelve de
    // nuevo en vez de seguir apuntando a la selección anterior.
    if (!written || chosen === written || chosen.includes(written) || written.includes(chosen)) {
      return current;
    }
  }
  if (query.length < 2) return null;

  let selected = null;
  const index = await ensureSearchIndex();
  if (index) {
    const local = localSuggestions(query, index);
    selected = local.items[0] || null;
  }
  if (!selected && state.suggestions.length) selected = state.suggestions[0];
  if (!selected) {
    try {
      const data = await fetchJson(`/api/search/suggest?q=${encodeURIComponent(query)}`);
      selected = data.items?.[0] || null;
    } catch {
      // Sin sugerencias no hay ID con el que consultar otros reinos.
    }
  }
  if (selected) {
    state.crossSelection = selected;
    updateCrossRealmButton();
  }
  return selected;
}

async function crossRealmSearch() {
  if (state.crossRealmLoading) return;
  const selected = await resolveCrossSelection();
  if (!selected) {
    setEmptyResults(t('crossRealmSelectItem'));
    return;
  }
  const token = ++state.requestId;
  state.crossRealmLoading = true;
  updateCrossRealmButton();
  showSpinner(true);
  hideError();

  try {
    const params = new URLSearchParams();
    const speciesId = Number(selected.petSpeciesId) || 0;
    // Se busca por objeto (ID o especie de mascota), sin filtrar por el nivel
    // de la fila elegida: el botón debe traer todas las versiones con el mismo
    // nombre, no solo la variante concreta que estaba seleccionada.
    if (speciesId) {
      params.set('species', String(speciesId));
    } else {
      params.set('ids', String(selected.id));
    }
    if (state.realmId) params.set('realm', String(state.realmId));
    state.lastCrossQuery = {
      query: selected.name,
      level: null,
      itemIds: speciesId ? [] : [Number(selected.id)],
      speciesIds: speciesId ? [speciesId] : [],
    };

    const data = await fetchJson(`/api/cross/lookup?${params}`, {
      signal: AbortSignal.timeout(25_000),
    });
    if (token !== state.requestId) return;

    const details = new Map();
    const rows = [];
    for (const raw of data.items || []) {
      const item = {
        ...raw,
        petKey: raw.petKey || (raw.petSpeciesId
          ? `pet:${raw.petSpeciesId}:${raw.petLevel || 0}:${raw.petBreed || 0}:${raw.petQualityId || 0}`
          : ''),
        itemLevel: raw.itemLevel || null,
        price: raw.price || null,
      };
      details.set(crossItemKey(item), {
        item,
        realms: Array.isArray(item.realms) ? item.realms : [],
        price: item.price,
        snapshot: item.snapshot || null,
      });
      rows.push(item);
    }
    state.crossRealmResults = details;

    const realmIds = new Set();
    for (const item of rows) {
      for (const realm of item.realms || []) realmIds.add(realm.id);
    }
    const realmCount = realmIds.size
      || rows.reduce((max, item) => Math.max(max, Number(item.realmCount) || 0), 0);
    state.resultLabelData = {
      kind: 'cross',
      query: selected.name,
      level: null,
      realmCount,
    };
    renderResults(rows, rows[0]?.snapshot || null, currentResultLabel(), true);

    let preferred = state.selectedVariantKey && details.has(state.selectedVariantKey)
      ? state.selectedVariantKey
      : null;
    if (!preferred) {
      const direct = rows.find((item) => item.id === selected.id
        && (item.itemLevel ?? null) === (selected.itemLevel ?? null)
        && (item.petKey || null) === (selected.petKey || null));
      if (direct) preferred = crossItemKey(direct);
    }
    if (preferred && details.has(preferred)) showCrossRealmDetail(preferred);
    else if (rows.length) showCrossRealmDetail(crossItemKey(rows[0]));
    else setEmptyResults(t('notInAnyRealm', { name: selected.name }));
  } catch (error) {
    if (token !== state.requestId) return;
    showError(error);
  } finally {
    if (token === state.requestId) showSpinner(false);
    state.crossRealmLoading = false;
    updateCrossRealmButton();
  }
}

function showCrossRealmDetail(key) {
  const id = String(key);
  const detail = state.crossRealmResults.get(id);
  if (!detail) return;
  state.selectedVariantKey = id;
  state.selectedId = detail.item?.id ?? null;
  state.selectedIlvl = detail.item?.itemLevel ?? null;
  state.selectedPetKey = detail.item?.petKey || null;
  if (detail.item) state.crossSelection = detail.item;
  state.detailRequest = { crossKey: id };
  for (const row of elements.resultsBody.querySelectorAll('tr[data-cross-key]')) {
    row.classList.toggle('selected', row.dataset.crossKey === id);
  }
  renderDetail(detail);
  updateCrossRealmButton();
}

function renderSnapshotInfo(snapshot) {
  if (!snapshot) {
    elements.snapshotInfo.textContent = t('noSnapshot');
    return;
  }

  const date = snapshot.snapshot
    ? new Date(snapshot.snapshot).toLocaleString(languageTag())
    : t('unknown');
  // Algunas respuestas (detalle pendiente entre reinos) no traen totales.
  const totals = snapshot.totals || {};
  const format = (value) => Number.isFinite(Number(value)) ? fmt(value) : '—';
  const parts = [
    t('snapshotAt', { date }),
    t('listedItems', { count: format(totals.listedItems) }),
    t('auctions', { count: format(totals.auctions) }),
    t('secondsAgo', { seconds: Number.isFinite(snapshot.ageSeconds) ? snapshot.ageSeconds : 0 }),
  ];
  if (snapshot.stale) parts.push(t('staleData'));
  elements.snapshotInfo.textContent = parts.join(' · ');
}

function renderResults(items, snapshot, label, crossRealm = false) {
  hideTooltip();
  state.crossRealmMode = crossRealm;
  renderResultsHeader(crossRealm);
  state.items = items;
  state.itemIndex = new Map(items.map((item) => [crossItemKey(item), item]));
  state.snapshot = snapshot;
  state.resultLabel = label;
  elements.resultCount.textContent = label
    ? `${countText('resultCount', items.length)} · ${label}`
    : '';
  renderSnapshotInfo(snapshot);
  updateSortHeaders();
  updateCrossRealmButton();

  if (!items.length) {
    const place = label ? label : t('inThisRealm');
    const message = (!label && !state.category && !elements.searchInput.value.trim())
      ? t('noResultsInitial')
      : t('noItemsForSale', { label: place });
    elements.resultsBody.innerHTML = `<tr><td colspan="${crossRealm ? 5 : 4}" class="empty">${escapeHtml(message)}</td></tr>`;
    return;
  }

  elements.resultsBody.innerHTML = sortedItems(items).map((item) => {
    const price = item.price;
    const selected = crossRealm
      ? state.selectedVariantKey === crossItemKey(item)
      : state.selectedId === item.id
        && state.selectedIlvl === (item.itemLevel ?? null)
        && (state.selectedPetKey || null) === (item.petKey || null);
    const subtitleLevel = Number(item.itemLevel) > 0 ? item.itemLevel : item.petLevel;
    const subtitle = item.petKey
      ? `ID ${item.id}${subtitleLevel ? ` · ${escapeHtml(t('levelShort', { level: subtitleLevel }))}` : ''} · ${escapeHtml(t('breed'))} ${petBreedCode(item.petBreed) || item.petBreed || '—'} · ${escapeHtml(qualityLabel(item.quality))}`
      : `ID ${item.id}`;
    const crossAttr = crossRealm
      ? ` data-cross-key="${escapeHtml(crossItemKey(item))}"${item.petSpeciesId
        ? ` data-cross-species="${Number(item.petSpeciesId)}"` : ''}` : '';
    const onlyElsewhereBadge = crossRealm && item.inSelectedRealm === false
      ? `<span class="realm-badge">${escapeHtml(t('notInSelectedRealm'))}</span>` : '';
    const realmCell = crossRealm
      ? `<td class="num realm-count">${countText('realmCount', item.realmCount || 0)}</td>`
      : '';
    const rowClasses = [selected ? 'selected' : '',
      crossRealm && item.inSelectedRealm === false ? 'variant-not-in-realm' : '',
    ].filter(Boolean).join(' ');
    const bonusAttr = item._variantBonuses?.length
      ? ` data-bonus="${escapeHtml(item._variantBonuses.join(':'))}"` : '';
    return `<tr data-id="${item.id}"${crossAttr}${bonusAttr} data-ilvl="${item.itemLevel ?? ''}" data-pet="${escapeHtml(item.petKey || '')}" class="${rowClasses}">
      <td><div class="item-cell-wrap">${onlyElsewhereBadge}<div class="item-cell"${crossRealm ? ` title="${escapeHtml(variantDetailTitle(item))}"` : ''}>${iconHtml(item, 'item-icon')}
        <div><div class="${qualityClass(item.quality)} item-name">${escapeHtml(item.name)}</div>
        <div class="item-id">${subtitle}</div></div></div></div></td>
      ${realmCell}
      <td class="num item-level">${itemLevelLabel(item)}</td>
      <td class="num price">${price ? formatCopper(price.min) : '—'}</td>
      <td class="num">${price ? fmt(price.quantity) : '—'}</td>
    </tr>`;
  }).join('');
}

function resultItemForRow(row) {
  if (row.dataset.crossKey && state.itemIndex.has(row.dataset.crossKey)) {
    return state.itemIndex.get(row.dataset.crossKey);
  }
  const id = Number(row.dataset.id);
  const ilvl = row.dataset.ilvl ? Number(row.dataset.ilvl) : null;
  const petKey = row.dataset.pet || null;
  return state.itemIndex.get(`${id}:${ilvl ?? ''}:${petKey || ''}`)
    || state.items.find((item) => item.id === id
      && (item.itemLevel ?? null) === ilvl
      && (item.petKey || null) === petKey)
    || null;
}

// La búsqueda de Blizzard no incluye `level` en muchos objetos no equipables,
// pero la ficha completa sí. Cuando el tooltip o el detalle la aportan, se
// rellena la fila correspondiente en vez de dejar el «—».
function syncRowLevelFromItem(item) {
  if (!item || item.petKey || item.petSpeciesId) return;
  if ([2, 4].includes(Number(item.classId))) return;
  const level = Number(item.itemLevel);
  if (!Number.isFinite(level) || level <= 0) return;

  const emptyKey = `${item.id}::`;
  const levelKey = `${item.id}:${level}:`;
  let result = state.itemIndex.get(emptyKey);
  if (!result) {
    result = state.items.find((candidate) => Number(candidate.id) === Number(item.id)
      && !knownLevelValue(candidate.itemLevel) && !candidate.petKey);
  }
  if (!result || knownLevelValue(result.itemLevel)) return;
  state.itemIndex.delete(emptyKey);
  result.itemLevel = level;
  state.itemIndex.set(levelKey, result);

  for (const row of elements.resultsBody.querySelectorAll('tr[data-id]')) {
    if (Number(row.dataset.id) !== Number(item.id) || row.dataset.pet || row.dataset.ilvl) continue;
    row.dataset.ilvl = String(level);
    const cell = row.querySelector('td.item-level');
    if (cell) cell.textContent = String(level);
  }
}

function knownLevelValue(value) {
  const level = Number(value);
  return Number.isFinite(level) && level > 0;
}

function tooltipLevelLine(tip, ilvl) {
  const base = Number(tip?.itemLevel);
  const text = tip?.itemLevelText || '';
  const level = ilvl || base;
  if (!level) return '';
  const label = base && text.includes(String(base))
    ? text.replace(String(base), '').trim()
    : (text || t('defaultItemLevel'));
  return `${label} ${level}`.trim();
}

// El HTML viene saneado del servidor, pero se vuelve a filtrar en el navegador
// para que solo pueda contener etiquetas de texto/tabla y clases de Wowhead.
function sanitizeWowheadHtml(html) {
  const template = document.createElement('template');
  template.innerHTML = String(html || '');
  const dangerous = new Set(['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'STYLE', 'FORM']);
  const attributes = new Set([
    'class', 'width', 'cellpadding', 'cellspacing', 'border', 'colspan', 'rowspan',
  ]);
  for (const element of template.content.querySelectorAll('*')) {
    if (dangerous.has(element.tagName)) {
      element.remove();
      continue;
    }
    for (const attribute of [...element.attributes]) {
      if (!attributes.has(attribute.name)) element.removeAttribute(attribute.name);
    }
  }
  return template.innerHTML;
}

function renderWowheadTooltip(item, row, includeMarket) {
  const quality = String(item.quality || item.tooltip?.quality || 'COMMON').toUpperCase();
  const color = QUALITY_HEX[quality] || QUALITY_HEX.COMMON;
  const result = includeMarket ? resultItemForRow(row) : null;
  const market = result?.price
    ? `<div class="tt-sep"></div>
       <div class="tt-market">${escapeHtml(t('minPrice'))} <strong>${formatCopper(result.price.min)}</strong> · ${escapeHtml(t('quantity'))} <strong>${fmt(result.price.quantity ?? 0)}</strong></div>`
    : '';
  return `<div class="tt-inner wh-tooltip" style="--tt-color:${color}">
    <div class="tt-header">${iconHtml(item, 'tt-icon')}</div>
    <div class="wh-body">${sanitizeWowheadHtml(item.wowheadHtml)}</div>
    ${market}
  </div>`;
}

function renderTooltip(item, row, ilvl, includeMarket = true) {
  if (item.wowheadHtml && !item.petSpeciesId && !row?.dataset?.pet) {
    return renderWowheadTooltip(item, row, includeMarket);
  }
  const tip = item.tooltip || {};
  const quality = String(tip.quality || item.quality || 'COMMON').toUpperCase();
  const color = QUALITY_HEX[quality] || QUALITY_HEX.COMMON;
  const lines = [];

  const levelLine = row?.dataset?.pet ? '' : tooltipLevelLine(tip, ilvl);
  const upgradeTrack = tip.upgradeTrack || item.upgradeTrack
    || resultItemForRow(row)?.upgradeTrack || '';
  lines.push(`<div class="tt-header">
    ${iconHtml(item, 'tt-icon')}
    <div class="tt-heading">
      <div class="tt-name" style="color:${color}">${escapeHtml(tip.name || item.name || t('object'))}</div>
      ${levelLine ? `<div class="tt-level">${escapeHtml(levelLine)}</div>` : ''}
      ${upgradeTrack ? `<div class="tt-upgrade">${escapeHtml(t('upgradeTrack', { track: upgradeTrack }))}</div>` : ''}
    </div>
  </div>`);

  if (tip.unique) lines.push(`<div class="tt-line tt-muted">${escapeHtml(tip.unique)}</div>`);
  if (tip.limitCategory) lines.push(`<div class="tt-line tt-muted">${escapeHtml(tip.limitCategory)}</div>`);
  if (tip.binding) lines.push(`<div class="tt-line">${escapeHtml(tip.binding)}</div>`);
  if (tip.itemSet) lines.push(`<div class="tt-line tt-set">${escapeHtml(tip.itemSet)}</div>`);

  const slot = [tip.inventoryName || item.inventoryName, tip.subclassName].filter(Boolean).join(' · ');
  if (slot) lines.push(`<div class="tt-line">${escapeHtml(slot)}</div>`);
  if (tip.armor) lines.push(`<div class="tt-line">${escapeHtml(tip.armor)}</div>`);

  if (tip.weapon) {
    for (const value of [tip.weapon.damage, tip.weapon.speed]) {
      if (value) lines.push(`<div class="tt-line">${escapeHtml(value)}</div>`);
    }
    if (tip.weapon.dps) lines.push(`<div class="tt-line tt-muted">${escapeHtml(tip.weapon.dps)}</div>`);
  }

  if (tip.stats?.length) {
    lines.push('<div class="tt-sep"></div>');
    for (const stat of tip.stats) {
      const type = String(stat.type || '').toUpperCase();
      const className = PRIMARY_STATS.has(type) ? 'tt-stat-primary'
        : SECONDARY_STATS.has(type) ? 'tt-stat-secondary'
          : TERTIARY_STATS.has(type) ? 'tt-stat-tertiary'
            : stat.muted ? 'tt-stat-muted'
              : stat.bonus ? 'tt-stat-secondary' : '';
      lines.push(`<div class="tt-line ${className}">${escapeHtml(stat.text)}</div>`);
    }
  }

  if (state.category?.bonusStat) {
    const statName = String(state.category.label || '').split(' / ').pop().trim();
    const alreadyShown = (tip.stats || []).some((stat) => stat.text.toLowerCase().includes(statName.toLowerCase()));
    if (statName && !alreadyShown) {
      lines.push(`<div class="tt-line tt-stat-tertiary">+ ${escapeHtml(statName)}</div>`);
    }
  }

  if (tip.spells?.length) {
    lines.push('<div class="tt-sep"></div>');
    for (const spell of tip.spells) {
      lines.push(`<div class="tt-line tt-spell">${escapeHtml(spell.description)}</div>`);
    }
  }

  if (tip.requirements) lines.push(`<div class="tt-line tt-muted">${escapeHtml(tip.requirements)}</div>`);
  if (tip.durability) lines.push(`<div class="tt-line tt-muted">${escapeHtml(tip.durability)}</div>`);
  if (tip.charges) lines.push(`<div class="tt-line">${escapeHtml(tip.charges)}</div>`);
  if (tip.conjured) lines.push(`<div class="tt-line tt-muted">${escapeHtml(tip.conjured)}</div>`);

  if (tip.sellPrice) {
    const sell = tip.sellPrice;
    const parts = [sell.gold && `${sell.gold}g`, sell.silver && `${sell.silver}s`, sell.copper && `${sell.copper}c`]
      .filter(Boolean).join(' ');
    lines.push(`<div class="tt-sell">${escapeHtml(sell.header)} ${escapeHtml(parts)}</div>`);
  }

  if (tip.description) lines.push(`<div class="tt-flavor">${escapeHtml(tip.description)}</div>`);

  const result = includeMarket ? resultItemForRow(row) : null;
  if (result?.price) {
    lines.push(`<div class="tt-sep"></div>
      <div class="tt-market">${escapeHtml(t('minPrice'))} <strong>${formatCopper(result.price.min)}</strong> · ${escapeHtml(t('quantity'))} <strong>${fmt(result.price.quantity)}</strong></div>`);
  }

  return `<div class="tt-inner" style="--tt-color:${color}">${lines.join('')}</div>`;
}

function positionTooltip(x, y) {
  const element = elements.itemTooltip;
  const gap = 18;
  const margin = 10;
  const rect = element.getBoundingClientRect();
  let left = x + gap;
  let top = y + gap;
  if (left + rect.width > window.innerWidth - margin) left = x - rect.width - gap;
  if (top + rect.height > window.innerHeight - margin) top = y - rect.height - gap;
  element.style.left = `${Math.max(margin, left)}px`;
  element.style.top = `${Math.max(margin, top)}px`;
}

function hideTooltip() {
  clearTimeout(tooltipTimer);
  tooltipRequest += 1;
  tooltipRow = null;
  tooltipKey = null;
  elements.itemTooltip.hidden = true;
}

function requestTooltip(row, x, y) {
  const id = Number(row.dataset.id);
  const ilvl = row.dataset.ilvl ? Number(row.dataset.ilvl) : null;
  const petKey = row.dataset.pet || '';
  const bonus = row.dataset.bonus || '';
  const upgradeTrack = resultItemForRow(row)?.upgradeTrack || '';
  // El mismo objeto y nivel puede pertenecer a dos vías distintas (por
  // ejemplo 305 es Campeón 5/6 y Héroe 1/6), así que el rango entra en la clave.
  const key = `${state.locale}:${id}:${ilvl}:${petKey}:${upgradeTrack}:${bonus}`;

  if (tooltipKey === key && !elements.itemTooltip.hidden) {
    positionTooltip(x, y);
    return;
  }

  tooltipKey = key;
  clearTimeout(tooltipTimer);
  elements.itemTooltip.hidden = true;
  elements.itemTooltip.innerHTML = '';
  tooltipTimer = setTimeout(async () => {
    const request = ++tooltipRequest;
    let item = tooltipCache.get(key);
    if (!item) {
      try {
        const statParam = state.category?.bonusStat ? `&bonusStat=${Number(state.category.bonusStat)}` : '';
        const petParam = petKey ? `&pet=${encodeURIComponent(petKey)}` : '';
        const trackParam = upgradeTrack ? `&track=${encodeURIComponent(upgradeTrack)}` : '';
        const levelParam = ilvl ? `&ilvl=${ilvl}` : '';
        const bonusParam = bonus ? `&bonus=${encodeURIComponent(bonus)}` : '';
        const data = await fetchJson(`/api/item/${id}/tooltip?realm=${state.realmId}${statParam}${petParam}${trackParam}${levelParam}${bonusParam}`);
        item = data.item;
        tooltipCache.set(key, item);
      } catch {
        if (request === tooltipRequest) hideTooltip();
        return;
      }
    }
    if (request !== tooltipRequest || tooltipKey !== key || !row.isConnected) return;
    syncRowLevelFromItem(item);
    elements.itemTooltip.innerHTML = renderTooltip(item, row, ilvl);
    elements.itemTooltip.hidden = false;
    positionTooltip(tooltipX, tooltipY);
  }, 130);
}

function hideSuggestions() {
  state.suggestRequest += 1;
  state.suggestions = [];
  state.suggestIndex = -1;
  state.suggestLevelHint = null;
  elements.suggestBox.hidden = true;
  elements.suggestBox.innerHTML = '';
}

function updateSuggestionHighlight() {
  const buttons = elements.suggestBox.querySelectorAll('.suggest-item');
  buttons.forEach((button, index) => {
    button.classList.toggle('active', index === state.suggestIndex);
    button.setAttribute('aria-selected', String(index === state.suggestIndex));
  });
  buttons[state.suggestIndex]?.scrollIntoView({ block: 'nearest' });
}

function renderSuggestions(items) {
  state.suggestions = items;
  state.suggestIndex = items.length ? 0 : -1;
  if (!items.length) {
    elements.suggestBox.innerHTML = `<div class="suggest-empty">${escapeHtml(t('noMatches'))}</div>`;
    elements.suggestBox.hidden = false;
    return;
  }
  elements.suggestBox.innerHTML = items.map((item, index) => `
    <button type="button" class="suggest-item" role="option" data-index="${index}">
      ${iconHtml(item, 'item-icon')}
      <span class="suggest-name ${qualityClass(item.quality)}">${escapeHtml(item.name)}</span>
      <span class="suggest-id">${item.petSpeciesId ? escapeHtml(t('pet')) : `ID ${item.id}`}</span>
    </button>`).join('');
  elements.suggestBox.hidden = false;
  updateSuggestionHighlight();
}

function mergeDynamicSearchRows(baseRows, dynamicRows) {
  const rows = Array.isArray(baseRows) ? baseRows.slice() : [];
  const seen = new Set(rows.map((row) => Number(row?.[0])));
  for (const row of dynamicRows || []) {
    const id = Number(row?.[0]);
    if (!row || !id || seen.has(id)) continue;
    seen.add(id);
    rows.push(row);
  }
  return rows;
}

// El índice llega del servidor ya normalizado (una sola petición por idioma).
// Después, cada pulsación se resuelve en memoria sin llamadas a la API.
function ensureSearchIndex() {
  if (state.searchIndex && state.searchIndexLocale === state.locale) {
    return Promise.resolve(state.searchIndex);
  }
  if (state.searchIndexInflight && state.searchIndexLocale === state.locale) {
    return state.searchIndexInflight;
  }
  state.searchIndexLocale = state.locale;
  const task = fetchJson(`/api/search/index?v=${SEARCH_INDEX_VERSION}`)
    .then(async (data) => {
      if (!data || state.searchIndexLocale !== state.locale) return data;
      // El overlay dinámico solo contiene objetos/mascotas de parches nuevos.
      // Si no existe o falla, la búsqueda sigue usando el índice estático.
      try {
        const dynamic = await fetchJson(`/api/search/index?dynamic=1&locale=${encodeURIComponent(state.locale)}&v=${SEARCH_INDEX_VERSION}`);
        if (dynamic && state.searchIndexLocale === state.locale) {
          data.items = mergeDynamicSearchRows(data.items, dynamic.items);
          data.pets = mergeDynamicSearchRows(data.pets, dynamic.pets);
        }
      } catch {
        // opcional
      }
      if (state.searchIndexLocale === state.locale) state.searchIndex = data;
      return data;
    })
    .catch(() => null)
    .finally(() => {
      if (state.searchIndexInflight === task) state.searchIndexInflight = null;
    });
  state.searchIndexInflight = task;
  return task;
}

function normalizeSearchText(value) {
  const substitutions = {
    '‘': "'", '’': "'", '‛': "'", '‚': "'", 'ʼ': "'", 'ʻ': "'", 'ʽ': "'", 'ʾ': "'", 'ʿ': "'",
    '“': '"', '”': '"', '„': '"', '«': '"', '»': '"',
    '–': '-', '—': '-', '−': '-', '…': '...', '\u00A0': ' ', '\u3000': ' ',
  };
  return String(value || '')
    .replace(/[‘’‛‚ʼʻʽʾʿ“”„«»–—−…\u00A0\u3000]/g,
      (match) => substitutions[match] ?? match)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

function escapeSearchRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function suggestionRank(query, name) {
  const text = normalizeSearchText(query);
  const candidate = normalizeSearchText(name);
  if (!text || !candidate) return 9;
  if (candidate === text) return 0;
  if (candidate.startsWith(text)) return 1;
  if (candidate.split(/[^a-z0-9]+/).some((word) => word.startsWith(text))) return 2;
  if (candidate.includes(text)) return 3;
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length && tokens.every((token) => candidate.includes(token))) return 4;
  return 9;
}

function parseSuggestPetLevel(query) {
  const text = String(query || '');
  const match = text.match(/\b(?:lvl|nivel|level)\s*(\d{1,2})\b/i);
  if (!match) return { text: text.trim(), level: null };
  const level = Number(match[1]);
  return {
    text: text.replace(match[0], ' ').replace(/\s+/g, ' ').trim(),
    level: level >= 1 && level <= 25 ? level : null,
  };
}

function localSuggestions(query, index) {
  const parsed = parseSuggestPetLevel(query);
  const text = normalizeSearchText(parsed.text);
  if (text.length < 2) return { items: [], levelHint: parsed.level };
  const tokens = text.split(/\s+/).filter(Boolean);
  const expressions = tokens.map((token) =>
    new RegExp(`(?:^|\\s)\\W*${escapeSearchRegExp(token)}`, 'iu'));
  const locale = state.locale.replace('_', '-');
  const rankRows = (rows, limit) => {
    const seen = new Set();
    const matches = [];
    for (const row of rows) {
      const normalized = row[2];
      // Igual que en el Worker: el mismo nombre puede pertenecer a un objeto
      // antiguo y a uno nuevo del parche. La clave incluye el ID para que el
      // objeto nuevo no quede oculto tras el antiguo.
      const key = `${row[0]}|${normalized}`;
      if (!normalized || seen.has(key)) continue;
      let found = true;
      for (let i = 0; i < expressions.length; i += 1) {
        if (!expressions[i].test(normalized) && !normalized.includes(tokens[i])) {
          found = false;
          break;
        }
      }
      if (!found) continue;
      const rank = suggestionRank(text, normalized);
      if (rank > 4) continue;
      seen.add(key);
      matches.push({ row, rank });
    }
    matches.sort((a, b) => a.rank - b.rank
      || a.row[1].length - b.row[1].length
      || a.row[1].localeCompare(b.row[1], locale));
    return matches.slice(0, limit).map(({ row }) => row);
  };
  const items = rankRows(index.items || [], 30).map((row) => ({
    id: row[0],
    name: row[1],
    quality: row[3],
    icon: row[4],
    iconUrl: row[4],
    itemLevel: row[5] || null,
    classId: row[6] || null,
    subclassId: row[7] || null,
    inventoryType: row[8] || null,
  }));
  const pets = rankRows(index.pets || [], 8).map((row) => ({
    id: 82800,
    petSpeciesId: row[0],
    name: row[1],
    quality: 'RARE',
    icon: row[3],
    iconUrl: row[3],
    itemLevel: null,
    classId: 17,
  }));
  return {
    items: parsed.level && pets.length ? pets.concat(items) : items.concat(pets),
    levelHint: parsed.level,
  };
}

async function loadSuggestions(query) {
  const token = ++state.suggestRequest;
  const index = await ensureSearchIndex();
  if (index?.items?.length) {
    if (token !== state.suggestRequest) return false;
    const local = localSuggestions(query, index);
    if (local.items.length) {
      state.suggestLevelHint = local.levelHint || null;
      renderSuggestions(local.items);
      return true;
    }
    // El índice solo tiene nombres en el idioma activo. Si no hay coincidencia
    // local, la API puede buscar el mismo idioma en Blizzard (objetos nuevos o
    // locales sin caché), sin traer nunca nombres traducidos.
  }
  try {
    const data = await fetchJson(`/api/search/suggest?q=${encodeURIComponent(query)}`);
    if (token !== state.suggestRequest) return false;
    const items = data.items || [];
    state.suggestLevelHint = data.levelHint || null;
    renderSuggestions(items);
    return items.length > 0;
  } catch (error) {
    if (token !== state.suggestRequest) return false;
    showError(error);
    return false;
  }
}

function selectSuggestion(index) {
  const item = state.suggestions[index];
  if (!item) return;
  const levelHint = state.suggestLevelHint;
  hideSuggestions();
  state.category = null;
  syncSelectedCategoryHighlight();
  // La sugerencia es el objeto buscado aunque este reino no lo liste: con ella
  // se mantiene visible a la izquierda de la barra y se habilita la búsqueda.
  state.crossSelection = { ...item };
  updateCrossRealmButton();
  elements.searchInput.value = item.name;
  if (item.petSpeciesId) {
    loadPetSuggestionResults(item, levelHint);
    return;
  }
  loadAllRealmItem(item.id);
}

// Una sugerencia de mascota debe abrir sus filas reales (especie, nivel y
// raza), no la jaula genérica con el nivel del objeto.
async function loadPetSuggestionResults(item, levelHint = null) {
  const token = ++state.requestId;
  hideError();
  showSpinner(true);
  elements.detailContent.innerHTML = `<div class="detail-empty"><p>${escapeHtml(t('loadingDetail'))}</p></div>`;
  try {
    const data = await fetchJson(`/api/search?q=${encodeURIComponent(item.name)}&realm=${state.realmId}`);
    if (token !== state.requestId) return;
    const speciesId = Number(item.petSpeciesId);
    let rows = (data.items || []).filter((row) => Number(row.petSpeciesId) === speciesId);
    if (levelHint) {
      rows = rows.filter((row) => Number(row.petLevel || row.itemLevel) === Number(levelHint));
    }
    state.resultLabelData = { kind: 'item', query: item.name };
    renderResults(rows, data.snapshot, currentResultLabel());
    showSpinner(false);
    if (rows.length) {
      loadDetail(rows[0].id, rows[0].itemLevel ?? null, rows[0].petKey || null);
    } else {
      elements.detailContent.innerHTML = `<div class="detail-empty"><p>${escapeHtml(t('selectItemDetail'))}</p></div>`;
    }
  } catch (error) {
    if (token !== state.requestId) return;
    showError(error);
    setEmptyResults(t('searchError'));
  } finally {
    if (token === state.requestId) showSpinner(false);
  }
}

async function loadAllRealmItem(itemId, petSpeciesId = null, preserve = false, ilvl = null, petKey = null) {
  const token = ++state.requestId;
  hideError();
  showSpinner(true);
  if (!preserve) {
    elements.detailContent.innerHTML = `<div class="detail-empty"><p>${escapeHtml(t('loadingDetail'))}</p></div>`;
  }
  try {
    const levelParam = ilvl ? `&ilvl=${ilvl}` : '';
    const chosen = state.items.find((item) => item.id === itemId
      && (item.itemLevel ?? null) === ilvl);
    const variantBonus = chosen?._variantBonuses?.length
      ? `&bonus=${encodeURIComponent(chosen._variantBonuses.join(':'))}` : '';
    const petParam = petKey ? `&pet=${encodeURIComponent(petKey)}`
      : (petSpeciesId ? `&petSpecies=${petSpeciesId}` : '');
    const url = `/api/item/${itemId}?realm=${state.realmId}${levelParam}${variantBonus}${petParam}`;
    const detail = await fetchJson(url);
    if (token !== state.requestId) return;
    state.detailRequest = { itemId, petSpeciesId, petKey, itemLevel: ilvl, allRealms: false };
    state.selectedId = itemId;
    state.selectedIlvl = ilvl ?? detail.item.itemLevel ?? null;
    state.selectedPetKey = detail.item.petSpeciesId
      ? (petKey || `pet:${detail.item.petSpeciesId}`) : null;
    state.crossSelection = { ...detail.item };
    updateCrossRealmButton();

    // Cada nivel real del objeto es una fila distinta, igual que al buscar.
    // Algunos objetos no equipables solo tienen una entrada sin nivel en
    // `levels`, aunque la ficha sí indica su nivel: en ese caso se usa la ficha
    // para que la fila quede seleccionada y no aparezca como «—».
    const hasRealLevels = detail.levels?.some((level) => knownLevelValue(level.itemLevel));
    const rows = hasRealLevels && !detail.item.petSpeciesId
      ? detail.levels.map((level) => ({
        ...detail.item,
        itemLevel: level.itemLevel,
        upgradeTrack: level.upgradeTrack || null,
        _variantBonuses: level.bonuses || [],
        price: level.price,
      }))
      : [{
        ...detail.item,
        petKey: detail.item.petSpeciesId ? (petKey || detail.item.petKey || `pet:${detail.item.petSpeciesId}`) : '',
        petLevel: detail.item.petSpeciesId ? (detail.item.itemLevel || null) : null,
        petBreed: detail.item.petSpeciesId ? (detail.item.petBreed ?? null) : null,
        price: detail.price,
      }];
    state.resultLabelData = { kind: 'item', query: detail.item.name };
    renderResults(rows, detail.snapshot, currentResultLabel());
    renderDetail(detail);
    if (detail.pending) completePendingDetail(`${url}&cross=1`, token);
  } catch (error) {
    if (token !== state.requestId) return;
    showError(error);
    setEmptyResults(t('detailLoadError'));
  } finally {
    if (token === state.requestId) showSpinner(false);
  }
}

function sortedRealms(realms) {
  const { key, direction } = state.detailSort;
  const languageTag = state.locale.replace('_', '-');
  return [...realms].sort((a, b) => {
    if (!key) return a.name.localeCompare(b.name, languageTag);
    const first = key === 'realm' ? a.name : (key === 'price' ? a.price?.min : a.price?.quantity);
    const second = key === 'realm' ? b.name : (key === 'price' ? b.price?.min : b.price?.quantity);
    if (first == null && second == null) return a.name.localeCompare(b.name, languageTag);
    if (first == null) return 1;
    if (second == null) return -1;
    const comparison = key === 'realm'
      ? String(first).localeCompare(String(second), languageTag)
      : first - second;
    return comparison * direction || a.name.localeCompare(b.name, languageTag);
  });
}

function updateDetailSortHeaders() {
  for (const button of document.querySelectorAll('.detail-sort-button')) {
    const active = button.dataset.detailSort === state.detailSort.key;
    const direction = active ? (state.detailSort.direction === 1 ? 'asc' : 'desc') : '';
    button.classList.toggle('active', active);
    button.querySelector('.sort-indicator').textContent = direction === 'asc'
      ? '↑' : direction === 'desc' ? '↓' : '↕';
    const header = button.closest('th[data-detail-sort]');
    if (header) header.setAttribute('aria-sort', active
      ? (direction === 'asc' ? 'ascending' : 'descending') : 'none');
  }
}

function toggleDetailSort(key) {
  if (state.detailSort.key === key) state.detailSort.direction *= -1;
  else state.detailSort = { key, direction: 1 };
  if (state.detail) renderDetail(state.detail);
}

function renderDetail(detail) {
  state.detail = detail;
  const { item, snapshot } = detail;
  const realms = Array.isArray(detail.realms) ? detail.realms : [];
  const tooltipLevel = item.petLevel || (item.petSpeciesId ? null : item.itemLevel);
  const tooltipHtml = renderTooltip(
    item,
    { dataset: { pet: item.petKey || (item.petSpeciesId ? 'pet' : '') } },
    tooltipLevel,
    false,
  );

  const rows = detail.pending
    ? `<tr><td colspan="3" class="empty">${escapeHtml(t('loadingRealmPrices'))}</td></tr>`
    : sortedRealms(realms).map((entry) => `<tr>
    <td title="${escapeHtml((entry.names || [entry.name]).join(', '))}">${escapeHtml(entry.name)}</td>
    <td class="num price">${formatCopper(entry.price?.min)}</td>
    <td class="num">${entry.price?.quantity != null ? fmt(entry.price.quantity) : '—'}</td>
  </tr>`).join('');

  elements.detailContent.innerHTML = `<div class="detail-body">
    <div class="detail-topbar">${wowheadLinkHtml(item)}</div>
    <div class="detail-tooltip">${tooltipHtml}</div>
    <h4>${escapeHtml(t('pricesByRealm'))}</h4>
    <div class="table-scroll"><table class="auction-table realm-prices">
      <thead><tr>
        <th data-detail-sort="realm" aria-sort="none"><button class="detail-sort-button" type="button" data-detail-sort="realm">${escapeHtml(t('realm'))} <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
        <th class="num" data-detail-sort="price" aria-sort="none"><button class="detail-sort-button" type="button" data-detail-sort="price">${escapeHtml(t('minPrice'))} <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
        <th class="num" data-detail-sort="quantity" aria-sort="none"><button class="detail-sort-button" type="button" data-detail-sort="quantity">${escapeHtml(t('quantity'))} <span class="sort-indicator" aria-hidden="true">↕</span></button></th>
      </tr></thead>
      <tbody>${rows || `<tr><td colspan="3" class="empty">${escapeHtml(t('noAuctionsAnyRealm'))}</td></tr>`}</tbody>
    </table></div>
    <p class="muted">${renderSnapshotText(snapshot)}</p>
  </div>`;
  updateDetailSortHeaders();
}

async function completePendingDetail(url, token) {
  try {
    const detail = await fetchJson(url);
    if (token !== state.requestId) return;
    renderDetail(detail);
  } catch {
    // Si falla la segunda petición se conserva el tooltip y el precio local.
  }
}

function renderSnapshotText(snapshot) {
  if (!snapshot) return '';
  const date = new Date(snapshot.snapshot).toLocaleString(languageTag());
  return t('snapshotText', { date, stale: snapshot.stale ? t('possiblyOutdated') : '' });
}

function optionButton(category, node, options) {
  const classId = node.classId || category.id;
  const subclassIds = options.subclassIds || [];
  const subclass = subclassIds.length
    ? ` data-subclasses="${subclassIds.join(',')}"`
    : '';
  const inventory = options.inventory ? ` data-inventory="${escapeHtml(options.inventory)}"` : '';
  const bonusStat = options.bonusStat ? ` data-bonus-stat="${Number(options.bonusStat)}"` : '';
  const petType = options.petType !== null && options.petType !== undefined
    ? ` data-pet-type="${Number(options.petType)}"` : '';
  const tertiaryClass = options.bonusStat ? ' category-tertiary' : '';
  const parentClass = options.expandable ? ' category-parent' : '';
  const aria = options.expandable ? ` aria-expanded="${options.expanded}"` : '';
  const label = options.label.join(' / ');
  return `<button class="category-option${tertiaryClass}${parentClass}" type="button" data-class="${Number(classId)}"${subclass}${inventory}${bonusStat}${petType}${aria}
          data-label="${escapeHtml(label)}">${escapeHtml(node.name)}</button>`;
}

function nodeSegment(node) {
  return [
    (node.subclassIds || []).join('.'),
    node.inventory || '',
    node.bonusStat ? String(node.bonusStat) : '',
    node.petType !== null && node.petType !== undefined ? String(node.petType) : '',
  ].join(':');
}

// Los nodos padre ("Una mano", "Placas"…) también son buscables: heredan las
// subclases de todos sus descendientes. El 0 es válido, así que no se filtra
// con `> 0`.
function collectSubclassIds(node) {
  const ids = new Set((node.subclassIds || []).map(Number)
    .filter((id) => Number.isFinite(id) && id >= 0));
  for (const child of node.children || []) {
    for (const id of collectSubclassIds(child)) ids.add(id);
  }
  return [...ids];
}

// La clave es estructural (clase, subclases, inventario y stat) en vez del
// nombre traducido, para que los nodos desplegados se conserven al cambiar
// de idioma.
function categoryKey(category, segmentPath = []) {
  return [String(category.id), ...segmentPath].join('|');
}

function saveCategoryExpansion() {
  localStorage.setItem('exchange.categoryExpanded', JSON.stringify([...state.categoryExpanded]));
}

// El árbol es un acordeón: como mucho queda abierta una rama. `protectedKeys`
// incluye la rama que se acaba de abrir y todos sus ancestros.
function collapseOtherCategoryNodes(protectedKeys = new Set()) {
  let changed = false;
  for (const node of elements.categoryTree.querySelectorAll('.category-node[data-key]')) {
    if (protectedKeys.has(node.dataset.key)) continue;
    if (state.categoryExpanded.delete(node.dataset.key)) changed = true;
    node.classList.remove('expanded');
    const children = node.querySelector(':scope > .category-children');
    if (children) children.hidden = true;
    const option = node.querySelector(':scope > .category-option.category-parent');
    if (option) option.setAttribute('aria-expanded', 'false');
  }
  for (const group of elements.categoryTree.querySelectorAll('.category-group[data-key]')) {
    if (protectedKeys.has(group.dataset.key)) continue;
    state.categoryExpanded.delete(group.dataset.key);
    if (group.open) {
      group.open = false;
      changed = true;
    }
  }
  return changed;
}

function setNodeExpanded(node, expanded) {
  if (!node?.dataset?.key) return false;
  let changed = false;
  if (expanded && !state.categoryExpanded.has(node.dataset.key)) {
    state.categoryExpanded.add(node.dataset.key);
    changed = true;
  } else if (!expanded && state.categoryExpanded.has(node.dataset.key)) {
    state.categoryExpanded.delete(node.dataset.key);
    changed = true;
  }
  node.classList.toggle('expanded', expanded);
  const children = node.querySelector(':scope > .category-children');
  if (children) children.hidden = !expanded;
  const option = node.querySelector(':scope > .category-option.category-parent');
  if (option) option.setAttribute('aria-expanded', String(expanded));
  return changed;
}

function expandOnlyNode(node) {
  const protectedKeys = new Set([node.dataset.key]);
  const group = node.closest('.category-group[data-key]');
  if (group) protectedKeys.add(group.dataset.key);
  const changed = collapseOtherCategoryNodes(protectedKeys);
  return setNodeExpanded(node, true) || changed;
}

function applyCategoryExpansion(root = document) {
  for (const node of root.querySelectorAll('.category-node[data-key]')) {
    const expanded = state.categoryExpanded.has(node.dataset.key);
    node.classList.toggle('expanded', expanded);
    const children = node.querySelector(':scope > .category-children');
    if (children) children.hidden = !expanded;
    const option = node.querySelector(':scope > .category-option.category-parent');
    if (option) option.setAttribute('aria-expanded', String(expanded));
  }
  for (const group of root.querySelectorAll('.category-group[data-key]')) {
    const expanded = state.categoryExpanded.has(group.dataset.key);
    if (group.open !== expanded) group.open = expanded;
  }
}

function expandAncestors(button) {
  const ancestors = [];
  let node = button.closest('.category-node');
  while (node) {
    ancestors.push(node);
    node = node.parentElement?.closest('.category-node');
  }
  // El resumen de un grupo se abre/cierra nativamente con <details>. Forzar
  // `open` aquí hacía que el clic siguiente se cancelara: el manejador abría
  // el grupo y el comportamiento por defecto lo cerraba otra vez.
  const isSummary = button.classList.contains('category-summary');
  const group = button.closest('.category-group');
  const protectedKeys = new Set();
  if (group?.dataset.key) protectedKeys.add(group.dataset.key);
  for (const ancestor of ancestors) {
    if (ancestor.dataset.key) protectedKeys.add(ancestor.dataset.key);
  }
  let changed = collapseOtherCategoryNodes(protectedKeys);
  for (const ancestor of ancestors) {
    if (setNodeExpanded(ancestor, true)) changed = true;
  }
  if (!isSummary && group && !group.open) {
    group.open = true;
    changed = true;
  }
  if (changed) {
    saveCategoryExpansion();
    applyCategoryExpansion(elements.categoryTree);
  }
}

function renderChildNodes(category, nodes, path, keyPath = [], depth = 0) {
  return nodes.map((node, index) => {
    const label = path.concat(node.name);
    const segment = nodeSegment(node);
    // Los nodos puramente estructurales (Una mano, Dos manos…) no tienen
    // subclass/inventory propios: el índice evita que compartan la misma clave.
    const childPath = keyPath.concat(`${index}:${segment}`);
    const key = categoryKey(category, childPath);
    const hasChildren = Boolean(node.children?.length);
    const expanded = hasChildren && state.categoryExpanded.has(key);
    const button = optionButton(category, node, {
      subclassIds: collectSubclassIds(node),
      inventory: node.inventory || null,
      bonusStat: node.bonusStat || null,
      petType: node.petType ?? null,
      label,
      expandable: hasChildren,
      expanded,
    });

    if (!hasChildren) {
      return `<div class="category-node depth-${depth}" data-key="${escapeHtml(key)}">${button}</div>`;
    }

    return `<div class="category-node depth-${depth} has-children${expanded ? ' expanded' : ''}"
        data-key="${escapeHtml(key)}" data-name="${escapeHtml(node.name)}">
      ${button}
      <div class="category-children"${expanded ? '' : ' hidden'}>${renderChildNodes(category, node.children, label, childPath, depth + 1)}</div>
    </div>`;
  }).join('');
}

function renderCategoryTree() {
  elements.categoryTree.innerHTML = state.categories.map((category) => {
    const key = String(category.id);
    const expanded = state.categoryExpanded.has(key);
    return `<details class="category-group" data-key="${key}"${expanded ? ' open' : ''}>
      <summary class="category-summary" data-class="${Number(category.id)}" data-label="${escapeHtml(category.name)}">${escapeHtml(category.name)}</summary>
      <div class="category-options">
        ${renderChildNodes(category, category.subclasses || [], [category.name])}
      </div>
    </details>`;
  }).join('');
}

function setActiveCategory(button) {
  for (const element of document.querySelectorAll('.category-option, .category-summary')) {
    element.classList.toggle('active', element === button);
  }
  if (button) expandAncestors(button);
}

function syncSelectedCategoryHighlight() {
  const button = state.selectedCategory ? activeButtonFor(state.selectedCategory) : null;
  setActiveCategory(button);
  elements.categorySearchButton.disabled = !state.selectedCategory;
}

function categoryFromButton(button) {
  return {
    classId: Number(button.dataset.class),
    subclassIds: button.dataset.subclasses
      ? button.dataset.subclasses.split(',').map(Number) : [],
    inventory: button.dataset.inventory ? button.dataset.inventory.split(',') : [],
    bonusStat: button.dataset.bonusStat ? Number(button.dataset.bonusStat) : null,
    petType: button.dataset.petType !== undefined ? Number(button.dataset.petType) : null,
    label: button.dataset.label,
  };
}

function activeButtonFor(category) {
  return [...elements.categoryTree.querySelectorAll('.category-option, .category-summary')].find((button) => {
    const subclass = button.dataset.subclasses || '';
    const inventory = button.dataset.inventory || null;
    const bonusStat = button.dataset.bonusStat ? Number(button.dataset.bonusStat) : null;
    const petType = button.dataset.petType !== undefined
      ? Number(button.dataset.petType) : null;
    return Number(button.dataset.class) === category.classId
      && subclass === (category.subclassIds?.join(',') || '')
      && inventory === (category.inventory?.join(',') || null)
      && bonusStat === (category.bonusStat || null)
      && petType === (category.petType ?? null);
  });
}

function resetSelection() {
  state.selectedId = null;
  state.selectedIlvl = null;
  state.selectedPetKey = null;
  state.selectedVariantKey = null;
  state.crossSelection = null;
  state.detail = null;
  state.detailRequest = null;
  elements.detailContent.innerHTML = `<div class="detail-empty"><p>${escapeHtml(t('selectItemDetail'))}</p></div>`;
  updateCrossRealmButton();
}

function clearDetailIfMissing(items) {
  if (state.crossRealmMode) {
    const keys = new Set(items.map((item) => crossItemKey(item)));
    if (!state.selectedVariantKey || keys.has(state.selectedVariantKey)) {
      updateCrossRealmButton();
      return;
    }
    state.crossRealmResults.clear();
    state.selectedVariantKey = null;
  } else if (state.selectedId != null) {
    const stillThere = items.some((item) => item.id === state.selectedId
      && (item.itemLevel ?? null) === state.selectedIlvl
      && (item.petKey || null) === (state.selectedPetKey || null));
    if (stillThere) {
      updateCrossRealmButton();
      return;
    }
  } else {
    updateCrossRealmButton();
    return;
  }

  state.selectedId = null;
  state.selectedIlvl = null;
  state.selectedPetKey = null;
  state.selectedVariantKey = null;
  state.detail = null;
  state.detailRequest = null;
  elements.detailContent.innerHTML = `<div class="detail-empty"><p>${escapeHtml(t('selectItemDetail'))}</p></div>`;
  updateCrossRealmButton();
}

function buildCategoryUrl(category, realm) {
  const subclasses = category.subclassIds?.length
    ? `&subclasses=${encodeURIComponent(category.subclassIds.join(','))}`
    : '';
  const inventory = category.inventory?.length
    ? `&inventory=${encodeURIComponent(category.inventory.join(','))}`
    : '';
  const bonusStat = category.bonusStat ? `&bonusStat=${Number(category.bonusStat)}` : '';
  const petType = category.petType !== null && category.petType !== undefined
    ? `&petType=${Number(category.petType)}` : '';
  return `/api/category/items?realm=${realm}&class=${category.classId}`
    + `${subclasses}${inventory}${bonusStat}${petType}`;
}

// Precargar al pasar el ratón (o al enfocar) aprovecha el tiempo que el usuario
// tarda en decidir el clic: cuando pulsa, el servidor ya tiene el resultado.
function prefetchCategory(button) {
  if (!button || button.classList.contains('category-parent')) return;
  const realm = state.realmId;
  if (!realm) return;
  const category = categoryFromButton(button);
  const url = buildCategoryUrl(category, realm);
  // La respuesta cambia con el idioma, así que la clave incluye el locale.
  const key = `${state.locale}:${url}`;
  if (state.prefetchedCategories.has(key)) return;
  state.prefetchedCategories.add(key);
  fetchJson(url).catch(() => state.prefetchedCategories.delete(key));
}

// La primera categoría visible (normalmente Armas) se empieza a cargar al abrir
// la página, antes de que el usuario decida qué quiere mirar.
function prefetchFirstCategory() {
  if (state.category) return;
  const first = elements.categoryTree.querySelector(
    '.category-summary[data-class], .category-option[data-class]:not(.category-parent)');
  prefetchCategory(first);
}

async function loadCategory(category) {
  const token = ++state.requestId;
  state.crossRealmResults.clear();
  resetSelection();
  state.category = category;
  state.selectedCategory = category;
  syncSelectedCategoryHighlight();
  hideError();
  showSpinner(true);

  try {
    const url = buildCategoryUrl(category, state.realmId);
    const data = await fetchJson(url);
    if (token !== state.requestId) return;
    state.resultLabelData = { kind: 'category', label: category.label };
    renderResults(data.items, data.snapshot, currentResultLabel());
    clearDetailIfMissing(data.items);
  } catch (error) {
    if (token !== state.requestId) return;
    showError(error);
    setEmptyResults(t('categoryLoadError'));
  } finally {
    if (token === state.requestId) showSpinner(false);
  }
}

function selectCategoryButton(button) {
  // Seleccionar no lanza la búsqueda: solo marca la categoría que consultará
  // el botón. La petición se hace al pulsar «Buscar».
  state.selectedCategory = categoryFromButton(button);
  setActiveCategory(button);
  elements.categorySearchButton.disabled = false;
  hideSuggestions();
  elements.searchInput.value = '';
}

function handleCategoryClick(event) {
  const parent = event.target.closest('.category-option.category-parent');
  if (parent) {
    const node = parent.closest('.category-node[data-key]');
    const wasExpanded = Boolean(node && state.categoryExpanded.has(node.dataset.key));
    // Un padre también es una categoría buscable: "Una mano" consulta todas
    // sus subclases. Mantiene además su comportamiento de acordeón.
    selectCategoryButton(parent);
    if (node) {
      if (wasExpanded) {
        if (setNodeExpanded(node, false)) saveCategoryExpansion();
      } else if (expandOnlyNode(node)) {
        saveCategoryExpansion();
      }
    }
    return;
  }

  const button = event.target.closest('[data-class]');
  if (!button || button.classList.contains('category-parent')) return;
  selectCategoryButton(button);
}

async function runCategorySearch() {
  if (!state.selectedCategory) return;
  hideSuggestions();
  elements.searchInput.value = '';
  await loadCategory(state.selectedCategory);
}

async function runSearch() {
  const query = elements.searchInput.value.trim();
  hideSuggestions();
  hideCrossRealmBar();
  state.crossRealmResults.clear();
  const token = ++state.requestId;

  if (query.length < 2) {
    if (state.category) {
      loadCategory(state.category);
    } else {
      showSpinner(false);
      setEmptyResults(t('chooseCategoryOrSearch'));
    }
    return;
  }
  if (!state.realmId) return;

  state.category = null;
  syncSelectedCategoryHighlight();
  hideError();
  showSpinner(true);
  try {
    const data = await fetchJson(`/api/search?q=${encodeURIComponent(query)}&realm=${state.realmId}`);
    if (token !== state.requestId) return;
    state.resultLabelData = { kind: 'search', query };
    renderResults(data.items, data.snapshot, currentResultLabel());
    clearDetailIfMissing(data.items);
  } catch (error) {
    if (token !== state.requestId) return;
    showError(error);
    setEmptyResults(t('searchError'));
  } finally {
    if (token === state.requestId) showSpinner(false);
  }
}

async function loadDetail(itemId, itemLevel = null, petKey = null, preserve = false) {
  const token = ++state.requestId;
  state.detailRequest = { itemId, itemLevel, petKey, allRealms: false };
  state.selectedId = itemId;
  state.selectedIlvl = itemLevel;
  state.selectedPetKey = petKey;
  state.selectedVariantKey = null;
  const chosen = state.items.find((item) => item.id === itemId
    && (item.itemLevel ?? null) === itemLevel
    && (item.petKey || null) === (petKey || null));
  if (chosen) state.crossSelection = { ...chosen };
  updateCrossRealmButton();
  for (const row of elements.resultsBody.querySelectorAll('tr[data-id]')) {
    const matches = Number(row.dataset.id) === itemId
      && (row.dataset.ilvl ? Number(row.dataset.ilvl) : null) === itemLevel
      && (row.dataset.pet || null) === (petKey || null);
    row.classList.toggle('selected', matches);
  }
  if (!preserve) {
    elements.detailContent.innerHTML = `<div class="detail-empty"><p>${escapeHtml(t('loadingDetail'))}</p></div>`;
  }

  try {
    const levelParam = itemLevel ? `&ilvl=${itemLevel}` : '';
    const statParam = state.category?.bonusStat ? `&bonusStat=${Number(state.category.bonusStat)}` : '';
    const variantBonus = chosen?._variantBonuses?.length
      ? `&bonus=${encodeURIComponent(chosen._variantBonuses.join(':'))}` : '';
    const petParam = petKey ? `&pet=${encodeURIComponent(petKey)}` : '';
    const url = `/api/item/${itemId}?realm=${state.realmId}${levelParam}${statParam}${variantBonus}${petParam}`;
    const detail = await fetchJson(url);
    if (token !== state.requestId) return;
    syncRowLevelFromItem(detail.item);
    renderDetail(detail);
    if (detail.pending) completePendingDetail(`${url}&cross=1`, token);
  } catch (error) {
    if (token !== state.requestId) return;
    showError(error);
    if (!preserve) {
      elements.detailContent.innerHTML = `<div class="detail-empty"><p>${escapeHtml(t('detailErrorShort'))}</p></div>`;
    }
  }
}

// Al cambiar de reino se repite la búsqueda del objeto ya elegido, aunque el
// reino anterior no lo tuviera. Las mascotas se buscan por nombre de especie y
// el resto de objetos por ID, manteniendo variante/nivel/raza cuando aplica.
async function reloadCurrentView() {
  const selected = crossSelectedItem();
  if (selected?.petSpeciesId) {
    const levelHint = state.suggestLevelHint
      || (selected.petLevel ? Number(selected.petLevel) : null);
    await loadPetSuggestionResults({ ...selected, id: 82800 }, levelHint);
    return;
  }
  if (selected?.id) {
    await loadAllRealmItem(Number(selected.id), null, true,
      selected.itemLevel ?? null, selected.petKey || null);
    return;
  }
  if (state.category) {
    await loadCategory(state.category);
    return;
  }
  setEmptyResults(t('selectFromSuggestions'));
}

async function reloadCurrentDetail(preserve = false) {
  const request = state.detailRequest;
  if (!request) return;
  if (request.crossKey) {
    showCrossRealmDetail(request.crossKey);
    return;
  }
  if (request.allRealms) {
    await loadAllRealmItem(request.itemId, request.petSpeciesId, preserve,
      request.itemLevel, request.petKey);
  } else {
    await loadDetail(request.itemId, request.itemLevel, request.petKey, preserve);
  }
}

async function refreshResultsLocale() {
  const items = Array.isArray(state.items) ? state.items : [];
  const ids = [...new Set(items
    .filter((item) => !item.petSpeciesId)
    .map((item) => Number(item.id))
    .filter((id) => Number.isFinite(id) && id > 0))].slice(0, 100);
  const species = [...new Set(items
    .filter((item) => Number(item.petSpeciesId) > 0)
    .map((item) => Number(item.petSpeciesId)))].slice(0, 100);

  const index = await ensureSearchIndex();
  const indexedName = (item) => {
    const row = Number(item.petSpeciesId) > 0
      ? index?.pets?.find((entry) => Number(entry[0]) === Number(item.petSpeciesId))
      : index?.items?.find((entry) => Number(entry[0]) === Number(item.id));
    if (row?.[1]) item.name = row[1];
    if (row?.[3]) item.icon = row[3];
  };
  for (const item of items) indexedName(item);

  if (ids.length || species.length) {
    try {
      const params = new URLSearchParams();
      // Sin un reino numérico (por ejemplo en «Todos los reinos»), el índice
      // local ya aporta el nombre; aquí solo se completan casos residuales.
      if (Number(state.realmId) > 0) params.set('realm', state.realmId);
      params.set('locale', state.locale);
      if (ids.length) params.set('ids', ids.join(','));
      if (species.length) params.set('species', species.join(','));
      const localized = await fetchJson(`/api/localize?${params}`);
      const applyLocalized = (item) => {
        const entry = Number(item.petSpeciesId) > 0
          ? localized.pets?.[Number(item.petSpeciesId)]
          : localized.items?.[Number(item.id)];
        if (!entry) return;
        item.name = entry.name || item.name;
        if (Number(item.petSpeciesId) > 0) {
          item.icon = entry.iconUrl || entry.icon || item.icon;
          item.iconUrl = entry.iconUrl || item.iconUrl || '';
        }
      };
      for (const item of items) applyLocalized(item);
      for (const detail of state.crossRealmResults.values()) {
        if (detail.item) applyLocalized(detail.item);
      }
    } catch (error) {
      showError(error);
    }
  }

  const namesById = new Map(state.realms.map((realm) => [realm.id, realm.names || [realm.name]]));
  const localizeRealm = (entry) => {
    if (!entry?.realmId) return entry;
    const names = namesById.get(entry.realmId);
    if (!names?.length) return entry;
    return { ...entry, realmName: names[0], realmNames: names };
  };
  for (let index = 0; index < items.length; index += 1) {
    items[index] = localizeRealm(items[index]);
  }
  for (const detail of state.crossRealmResults.values()) {
    if (Array.isArray(detail.realms)) {
      detail.realms = detail.realms.map((entry) => ({
        ...localizeRealm({ ...entry, realmId: entry.id }),
        id: entry.id,
        name: (namesById.get(entry.id) || entry.names || [entry.name])[0],
        names: namesById.get(entry.id) || entry.names || [entry.name],
      }));
    }
  }
  renderResults(items, state.snapshot, currentResultLabel(), state.crossRealmMode);
}

async function refreshDetailLocale() {
  const detail = state.detail;
  if (!detail?.item) return;
  const item = detail.item;
  const petKey = item.petKey || '';
  const petParam = item.petSpeciesId
    ? (petKey.split(':').length >= 5
      ? `&pet=${encodeURIComponent(petKey)}`
      : `&petSpecies=${Number(item.petSpeciesId)}`)
    : '';
  const levelParam = item.itemLevel ? `&ilvl=${Number(item.itemLevel)}` : '';
  const trackParam = item.upgradeTrack ? `&track=${encodeURIComponent(item.upgradeTrack)}` : '';
  const chosen = state.items.find((row) => row.id === item.id
    && (row.itemLevel ?? null) === (item.itemLevel ?? null)
    && (row.petKey || null) === (item.petKey || null));
  const detailBonuses = item._variantBonuses?.length
    ? item._variantBonuses : (chosen?._variantBonuses || []);
  const bonusParam = detailBonuses.length
    ? `&bonus=${encodeURIComponent(detailBonuses.join(':'))}` : '';
  const realmParam = Number(state.realmId) > 0 ? `&realm=${state.realmId}` : '';
  const data = await fetchJson(`/api/item/${Number(item.id)}/tooltip?${realmParam}${petParam}${levelParam}${trackParam}${bonusParam}&locale=${encodeURIComponent(state.locale)}`);
  if (!data?.item) return;

  const preserved = {
    id: item.id,
    petKey: item.petKey,
    petSpeciesId: item.petSpeciesId,
    petLevel: item.petLevel,
    petBreed: item.petBreed,
    classId: item.classId,
    itemLevel: item.itemLevel,
    upgradeTrack: item.upgradeTrack,
    _variantBonuses: detailBonuses,
  };
  detail.item = { ...item, ...data.item, ...preserved };
  syncRowLevelFromItem(detail.item);

  if (Array.isArray(detail.realms) && state.realms.length) {
    const namesById = new Map(state.realms.map((realm) => [realm.id, realm.names || [realm.name]]));
    detail.realms = detail.realms.map((entry) => {
      const names = namesById.get(entry.id) || entry.names || [entry.name];
      return { ...entry, name: names[0], names };
    });
  }
  renderDetail(detail);
}

async function loadMetadata({ prefetch = true } = {}) {
  const previousRealm = elements.realmSelect.value || localStorage.getItem('exchange.realm') || '';
  // Reinos y categorías no dependen entre sí: se cargan a la vez.
  const [{ realms }, { categories }] = await Promise.all([
    fetchJson('/api/realms'),
    fetchJson('/api/categories'),
  ]);
  state.realms = realms;
  elements.realmSelect.innerHTML = realms.length
    ? realms.map((realm) => `<option value="${realm.id}">${escapeHtml(realm.name)}</option>`).join('')
    : `<option value="">${escapeHtml(t('noRealmsAvailable'))}</option>`;
  elements.realmSelect.disabled = realms.length === 0;

  const savedRealm = Number(previousRealm);
  if (previousRealm !== 'all' && realms.some((realm) => realm.id === savedRealm)) {
    elements.realmSelect.value = previousRealm;
  } else if (realms.length) {
    // Los usuarios que tenían guardado «all» pasan al primer reino disponible.
    elements.realmSelect.value = String(realms[0].id);
    localStorage.setItem('exchange.realm', elements.realmSelect.value);
  }
  state.realmId = Number(elements.realmSelect.value) || null;

  state.categories = categories;
  renderCategoryTree();
  syncSelectedCategoryHighlight();
  if (prefetch) prefetchFirstCategory();
  state.metadataLocale = state.locale;
}

async function init() {
  try {
    const status = await fetchJson('/api/status');
    state.status = status;
    state.locale = status.locale;
    elements.localeSelect.value = state.locale;
    applyStaticTranslations();

    await loadMetadata();
    // Se descarga en paralelo al resto de la interfaz: la primera búsqueda ya
    // puede usar el índice local sin esperar a la API de Blizzard.
    ensureSearchIndex().catch(() => {});
  } catch (error) {
    showError(error);
    elements.realmSelect.innerHTML = `<option value="">${escapeHtml(t('realmsLoadError'))}</option>`;
  }

  elements.realmSelect.addEventListener('change', () => {
    state.realmId = Number(elements.realmSelect.value) || null;
    localStorage.setItem('exchange.realm', elements.realmSelect.value);
    state.prefetchedCategories.clear();
    prefetchFirstCategory();
    hideSuggestions();
    setEmptyResults(t('loadingRealmData'));
    reloadCurrentView();
  });

  elements.localeSelect.addEventListener('change', async () => {
    state.locale = elements.localeSelect.value;
    ensureSearchIndex().catch(() => {});
    localStorage.setItem('exchange.locale', state.locale);
    // No ocultar el error: applyStaticTranslations lo re-traduce al nuevo idioma.
    applyStaticTranslations();
    // Las etiquetas cambian al instante; los nombres de objetos y reinos se
    // traducen después sin repetir la búsqueda, porque su texto puede estar
    // en el idioma anterior y una búsqueda nueva borraría la pantalla.
    renderResults(state.items, state.snapshot, currentResultLabel(), state.crossRealmMode);
    if (state.detail) renderDetail(state.detail);
    try {
      // No se lanza una precarga nueva por cada cambio de idioma: saturaría
      // las conexiones y dejaría sin responder las peticiones de metadatos.
      await loadMetadata({ prefetch: false });
      for (const key of ['category', 'selectedCategory']) {
        const current = state[key];
        if (!current) continue;
        const button = activeButtonFor(current);
        if (!button) continue;
        state[key] = { ...current, label: button.dataset.label };
        if (key === 'category') {
          state.resultLabelData = { kind: 'category', label: button.dataset.label };
        }
      }
      syncSelectedCategoryHighlight();
      await refreshResultsLocale();
      // Un tooltip que no se pueda resolver no debe impedir que la selección
      // y el buscador se traduzcan al cambiar de idioma.
      try {
        await refreshDetailLocale();
      } catch {
        // Se conserva el tooltip ya mostrado.
      }
      await refreshCrossSelectionLocale();
    } catch (error) {
      showError(error);
    }
  });

  elements.searchInput.addEventListener('input', () => {
    clearTimeout(state.searchTimer);
    const query = elements.searchInput.value.trim();
    // Las sugerencias anteriores dejan de ser válidas en cuanto cambia el texto.
    hideSuggestions();
    state.category = null;
    syncSelectedCategoryHighlight();
    // Escribir no muestra resultados: solo se abre el desplegable y se espera
    // a que el usuario elija un objeto concreto de la lista.
    setEmptyResults(t('selectFromSuggestions'));
    if (query.length < 2) return;
    // Con el índice en memoria basta un debounce corto; sin él se mantiene el
    // retardo mayor para no saturar la API mientras se descarga el índice.
    const delay = state.searchIndex && state.searchIndexLocale === state.locale ? 45 : 180;
    state.searchTimer = setTimeout(() => loadSuggestions(query), delay);
  });

  elements.searchInput.addEventListener('keydown', async (event) => {
    if (event.key === 'Escape') {
      hideSuggestions();
      return;
    }
    if (!elements.suggestBox.hidden && state.suggestions.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        state.suggestIndex = (state.suggestIndex + step + state.suggestions.length)
          % state.suggestions.length;
        updateSuggestionHighlight();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        selectSuggestion(state.suggestIndex >= 0 ? state.suggestIndex : 0);
        return;
      }
    }
    // Enter antes de que llegue el desplegable fuerza una consulta y elige la
    // mejor sugerencia, en vez de no hacer nada.
    if (event.key === 'Enter' && elements.searchInput.value.trim().length >= 2) {
      event.preventDefault();
      clearTimeout(state.searchTimer);
      const found = await loadSuggestions(elements.searchInput.value.trim());
      if (found) selectSuggestion(0);
    }
  });

  elements.suggestBox.addEventListener('click', (event) => {
    const button = event.target.closest('.suggest-item');
    if (button) selectSuggestion(Number(button.dataset.index));
  });

  document.addEventListener('click', (event) => {
    if (!elements.suggestBox.hidden && !event.target.closest('.search-wrap')) hideSuggestions();
  });

  elements.crossRealmButton.addEventListener('click', crossRealmSearch);

  elements.categoryTree.addEventListener('click', handleCategoryClick);
  elements.categorySearchButton.addEventListener('click', runCategorySearch);
  let hoveredCategory = null;
  elements.categoryTree.addEventListener('mouseover', (event) => {
    const button = event.target.closest('[data-class]');
    if (!button || button === hoveredCategory) return;
    hoveredCategory = button;
    prefetchCategory(button);
  });
  elements.categoryTree.addEventListener('mouseout', (event) => {
    if (!event.relatedTarget
      || !elements.categoryTree.contains(event.relatedTarget)) hoveredCategory = null;
  });
  elements.categoryTree.addEventListener('focusin', (event) => {
    prefetchCategory(event.target.closest('[data-class]'));
  });
  elements.categoryTree.addEventListener('toggle', (event) => {
    const group = event.target.closest('.category-group[data-key]');
    if (!group) return;
    if (group.open) {
      collapseOtherCategoryNodes(new Set([group.dataset.key]));
      state.categoryExpanded.add(group.dataset.key);
    } else {
      state.categoryExpanded.delete(group.dataset.key);
    }
    saveCategoryExpansion();
  }, true);

  elements.resultsHead.addEventListener('click', (event) => {
    const header = event.target.closest('[data-sort]');
    if (header) toggleSort(header.dataset.sort);
  });

  elements.detailContent.addEventListener('click', (event) => {
    const button = event.target.closest('.detail-sort-button');
    if (button) toggleDetailSort(button.dataset.detailSort);
  });

  elements.resultsBody.addEventListener('click', (event) => {
    const row = event.target.closest('tr[data-id]');
    if (!row) return;
    if (row.dataset.crossKey) {
      for (const other of elements.resultsBody.querySelectorAll('tr[data-id]')) {
        other.classList.toggle('selected', other === row);
      }
      showCrossRealmDetail(row.dataset.crossKey);
      return;
    }
    const id = Number(row.dataset.id);
    const ilvl = row.dataset.ilvl ? Number(row.dataset.ilvl) : null;
    const petKey = row.dataset.pet || null;
    loadDetail(id, ilvl, petKey);
  });

  elements.resultsBody.addEventListener('mouseover', (event) => {
    const row = event.target.closest('tr[data-id]');
    if (!row || row === tooltipRow) return;
    tooltipRow = row;
    tooltipX = event.clientX;
    tooltipY = event.clientY;
    requestTooltip(row, tooltipX, tooltipY);
  });

  elements.resultsBody.addEventListener('mousemove', (event) => {
    tooltipX = event.clientX;
    tooltipY = event.clientY;
    if (!elements.itemTooltip.hidden) positionTooltip(tooltipX, tooltipY);
  });

  elements.resultsBody.addEventListener('mouseout', (event) => {
    const row = event.target.closest('tr[data-id]');
    if (!row || (event.relatedTarget && row.contains(event.relatedTarget))) return;
    if (row === tooltipRow) hideTooltip();
  });

  window.addEventListener('scroll', hideTooltip, true);
}

init();
