import fs from 'node:fs';
import path from 'node:path';

const SRC = 'C:\\Users\\Manuel\\Desktop\\EC\\src';
const DEST = path.resolve('src', 'port');
fs.mkdirSync(DEST, { recursive: true });

const modules = [
  'inventory-types.js',
  'fuzzy-search.js',
  'pet-breeds.js',
  'upgrade-tracks.js',
  'shatari-levels.js',
  'aggregator.js',
];

for (const name of modules) {
  let code = fs.readFileSync(path.join(SRC, name), 'utf8');
  code = code.replace(/^'use strict';\s*/m, '');
  code = code.replace(/const \{([^}]+)\} = require\('\.\/([^']+?)(?:\.js)?'\);/g,
    (_all, names, mod) => `import {${names}} from './${mod}.js';`);
  code = code.replace(/const ([A-Za-z_$][\w$]*) = require\('\.\/([^']+?)\.json'\);/g,
    (_all, variable, file) => {
      const base = path.basename(file);
      return `import ${variable} from './data/${base}.json';`;
    });
  code = code.replace(/const ([A-Za-z_$][\w$]*) = require\('\.\/([^']+?)(?:\.js)?'\);/g,
    (_all, variable, mod) => `import * as ${variable} from './${mod}.js';`);
  code = code.replace(/module\.exports\s*=\s*\{([\s\S]*?)\};\s*$/m, 'export {$1};\n');
  fs.writeFileSync(path.join(DEST, name), code);
  console.log(`portado ${name}`);
}

const dataDir = path.join(DEST, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const dataFiles = ['data/wago/level-data.json'];
for (const file of dataFiles) {
  fs.copyFileSync(path.join(SRC, file), path.join(dataDir, path.basename(file)));
  console.log(`datos ${file}`);
}
