'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join('C:\\Users\\Manuel\\Desktop\\EC', 'server.js');
const OUT = path.join('C:\\Users\\Manuel\\Desktop\\EC', '_ec-generator-server.cjs');

if (fs.existsSync(OUT)) {
  console.log('generador ya existe');
  process.exit(0);
}

const original = fs.readFileSync(SRC, 'utf8');
const needle = `  if (!config.demoMode) {
    preloadIconIds();`;
if (!original.includes(needle)) throw new Error('No se encontró el bloque de arranque');

const patched = original.replace(needle, `  if (false) {
    preloadIconIds();`);
fs.writeFileSync(OUT, patched);
console.log('generador preparado');
