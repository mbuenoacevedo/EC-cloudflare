// Normalización y claves de búsqueda compartidas por el Worker y los scripts
// que generan los cubos de nombres. Sin fs/Buffer: también se usa en Workers.
export const NAME_BUCKETS = 512;

const NORMALIZATION_MAP = {
  '‘': "'", '’': "'", '‛': "'", '‚': "'", 'ʼ': "'", 'ʻ': "'", 'ʽ': "'", 'ʾ': "'", 'ʿ': "'",
  '“': '"', '”': '"', '„': '"', '«': '"', '»': '"',
  '–': '-', '—': '-', '−': '-', '…': '...', '\u00A0': ' ', '\u3000': ' ',
};

export function normalizeSearchText(value) {
  return String(value || '')
    .replace(/[‘’‛‚ʼʻʽʾʿ“”„«»–—−…\u00A0\u3000]/g,
      (match) => NORMALIZATION_MAP[match] ?? match)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

// Bigramas y trigramas: cubren coincidencias por prefijo y por substring sin
//indexar todas las longitudes posibles. Un trigrama raro mantiene el cubo pequeño.
export function ngramsOfToken(token) {
  const chars = Array.from(String(token || ''))
    .filter((char) => /[\p{L}\p{N}]/u.test(char));
  const keys = new Set();
  for (let size = 2; size <= 3; size += 1) {
    for (let index = 0; index + size <= chars.length; index += 1) {
      keys.add(chars.slice(index, index + size).join(''));
    }
  }
  if (chars.length === 1) keys.add(chars[0]);
  return keys;
}

export function bucketOf(key) {
  let hash = 0;
  for (const char of Array.from(String(key)).slice(0, 3)) {
    hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  }
  return hash % NAME_BUCKETS;
}

function compareKeys(candidate, best, frequency) {
  if (!candidate) return false;
  const count = frequency.get(candidate);
  if (!count) return false;
  const bestCount = best ? frequency.get(best) : Infinity;
  return count < bestCount
    || (count === bestCount && best && candidate.length > best.length);
}

// La clave más rara de la consulta decide el cubo. Si la palabra no existe en
// el corpus, sus n-gramas tampoco tienen frecuencia y se devuelve null.
export function chooseQueryKey(tokens, frequency) {
  let best = null;
  for (const token of tokens) {
    for (const key of ngramsOfToken(token)) {
      if (compareKeys(key, best, frequency)) best = key;
    }
  }
  return best;
}

// En la generación se elige el n-grama menos frecuente de cada fila, de modo
// que ningún término común ("of", "the", "de") concentre todas las filas.
export function chooseRowKey(keys, frequency) {
  let best = null;
  for (const key of keys) {
    if (compareKeys(key, best, frequency)) best = key;
  }
  return best;
}
