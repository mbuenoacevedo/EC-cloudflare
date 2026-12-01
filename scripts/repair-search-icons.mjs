// Repara las URLs de icono de `searchindex_<locale>.json` con los iconos ya
// publicados por Blizzard en `data/icons` y `data/petmeta`. El índice antiguo
// dejó vacíos 3.317 objetos y guardó el ID del objeto como si fuera el ID del
// archivo de icono en 936 filas, así que el navegador recibía un 404.
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve('web', 'data');
const ICON_DIR = path.join(DATA_DIR, 'icons');
const LOCALES = [
  'en_US', 'es_ES', 'es_MX', 'fr_FR', 'de_DE',
  'it_IT', 'pt_BR', 'ru_RU', 'ko_KR', 'zh_CN', 'zh_TW',
];

const itemIcons = new Map();
for (const name of fs.readdirSync(ICON_DIR).filter((file) => /^\d+\.json$/.test(file))) {
  const data = JSON.parse(fs.readFileSync(path.join(ICON_DIR, name), 'utf8'));
  for (const [id, url] of Object.entries(data)) {
    if (typeof url === 'string' && url) itemIcons.set(Number(id), url);
  }
}

const classification = JSON.parse(fs.readFileSync(
  path.join(DATA_DIR, 'item-classification.json'), 'utf8')).items || {};

let total = 0;
for (const locale of LOCALES) {
  const petIcons = new Map();
  const petDir = path.join(DATA_DIR, 'petmeta', locale);
  if (fs.existsSync(petDir)) {
    for (const name of fs.readdirSync(petDir).filter((file) => /^\d+\.json$/.test(file))) {
      const data = JSON.parse(fs.readFileSync(path.join(petDir, name), 'utf8'));
      for (const [id, pet] of Object.entries(data)) {
        const url = pet?.iconUrl || pet?.icon;
        if (typeof url === 'string' && url) petIcons.set(Number(id), url);
      }
    }
  }

  const file = path.join(DATA_DIR, `searchindex_${locale}.json`);
  const index = JSON.parse(fs.readFileSync(file, 'utf8'));
  let repaired = 0;
  for (const row of index.items || []) {
    const id = Number(row[0]);
    const current = String(row[4] || '');
    const icon = itemIcons.get(id);
    if (icon && icon !== current) {
      row[4] = icon;
      repaired += 1;
      continue;
    }
    if (!current) {
      const raw = classification[String(id)] || '';
      const fileId = Number(raw.split(',')[5]);
      if (Number.isFinite(fileId) && fileId > 0) {
        row[4] = `https://render.worldofwarcraft.com/us/icons/56/${fileId}.jpg`;
        repaired += 1;
      }
    }
  }
  for (const row of index.pets || []) {
    const current = String(row[3] || '');
    const icon = petIcons.get(Number(row[0]));
    if (icon && icon !== current) {
      row[3] = icon;
      repaired += 1;
    }
  }
  fs.writeFileSync(file, JSON.stringify(index));
  console.log(`${locale}: ${repaired} iconos corregidos`);
  total += repaired;
}
console.log(`iconos corregidos: ${total}`);
