'use strict';

// Genera mapas compactos id -> nombre/icono a partir de los índices ya
// publicados. Se dividen en 64 cubos para que cada petición parse <100 KB.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.resolve('web', 'data');
const LOCALES = [
  'en_US', 'es_ES', 'es_MX', 'fr_FR', 'de_DE',
  'it_IT', 'pt_BR', 'ru_RU', 'ko_KR', 'zh_CN', 'zh_TW',
];
const BUCKETS = 64;

for (const locale of LOCALES) {
  const file = path.join(DATA_DIR, `searchindex_${locale}.json`);
  if (!fs.existsSync(file)) continue;
  const index = JSON.parse(fs.readFileSync(file, 'utf8'));
  const buckets = Array.from({ length: BUCKETS }, () => ({ items: {}, pets: {} }));

  for (const row of index.items || []) {
    const id = Number(row[0]);
    buckets[id % BUCKETS].items[String(id)] = {
      id,
      name: row[1],
      icon: row[4] || '',
      iconUrl: row[4] || '',
      itemLevel: row[5] || null,
      quality: row[3] || null,
      classId: row[6] ?? null,
      subclassId: row[7] ?? null,
      inventoryType: row[8] ?? null,
    };
  }
  for (const row of index.pets || []) {
    const id = Number(row[0]);
    buckets[id % BUCKETS].pets[String(id)] = {
      id,
      petSpeciesId: id,
      name: row[1],
      icon: row[3] || '',
      iconUrl: row[3] || '',
      type: row[5] || '',
    };
  }

  for (let bucket = 0; bucket < BUCKETS; bucket += 1) {
    const out = path.join(DATA_DIR, `localize_${locale}_${bucket}.json`);
    fs.writeFileSync(out, JSON.stringify(buckets[bucket]));
  }
  console.log(`${locale}: ${BUCKETS} cubos generados`);
}

// Los archivos enteros anteriores ya no se usan.
for (const file of fs.readdirSync(DATA_DIR)) {
  if (/^localize_[a-z]{2}_[A-Z]{2}\.json$/.test(file)) fs.unlinkSync(path.join(DATA_DIR, file));
}
