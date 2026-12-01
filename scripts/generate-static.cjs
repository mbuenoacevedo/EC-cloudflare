'use strict';

// Genera los JSON estáticos que el Worker sirve como assets.
// Se ejecuta con las credenciales locales del proyecto original; nunca imprime secretos.
const fs = require('node:fs');
const path = require('node:path');

const SRC_ROOT = 'C:\\Users\\Manuel\\Desktop\\EC';
const OUT_DIR = path.resolve('web', 'data');
const SUPPORTED_LOCALES = [
  'es_ES', 'es_MX', 'en_US', 'fr_FR', 'de_DE',
  'it_IT', 'pt_BR', 'ru_RU', 'ko_KR', 'zh_CN', 'zh_TW',
];

process.chdir(SRC_ROOT);
const { SUPPORTED_LOCALES: originalLocales } = require(path.join(SRC_ROOT, 'src', 'config'));
const blizzard = require(path.join(SRC_ROOT, 'src', 'blizzard'));
const categories = require(path.join(SRC_ROOT, 'src', 'blizzard-categories'));

fs.mkdirSync(OUT_DIR, { recursive: true });

function realmList(connected, locale) {
  const languageTag = locale.replace('_', '-');
  const seen = new Set();
  return connected.flatMap((realm) => {
    const names = realm.names?.length ? realm.names : [`Reino conectado ${realm.id}`];
    return names.map((name) => ({ id: Number(realm.id), name }));
  }).filter((realm) => {
    const key = `${realm.id}:${realm.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => a.name.localeCompare(b.name, languageTag));
}

(async () => {
  const locales = SUPPORTED_LOCALES.filter((locale) => originalLocales.includes(locale));
  for (const locale of locales) {
    try {
      const connected = await blizzard.getConnectedRealms(locale);
      const realms = realmList(connected, locale);
      fs.writeFileSync(path.join(OUT_DIR, `realms_${locale}.json`), JSON.stringify({ realms }));
      console.log(`${locale}: ${realms.length} reinos`);
    } catch (error) {
      console.log(`${locale}: reinos ERROR ${error.message}`);
    }
    try {
      const tree = await categories.getCategories(locale);
      fs.writeFileSync(path.join(OUT_DIR, `categories_${locale}.json`), JSON.stringify({ categories: tree }));
      console.log(`${locale}: ${tree.length} categorías`);
    } catch (error) {
      console.log(`${locale}: categorías ERROR ${error.message}`);
    }
  }
})().catch((error) => {
  console.error('fallo generando estáticos:', error.message);
  process.exitCode = 1;
});
