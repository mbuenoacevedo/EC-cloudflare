// Refresca el índice de precios en R2 usando los snapshots canónicos locales.
// `fetch:snapshots` los acaba de descargar con el agregador completo (subastas
// de reino + commodities + variantes). Los `live:*` del cron no se usan aquí:
// no incluyen commodities ni variantes y dejaban objetos fuera del índice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const TMP = path.join(os.tmpdir(), 'opencode');
const SNAPSHOT_DIR = path.join(TMP, 'auction-snapshot-cache');
const OUT_DIR = path.join(TMP, 'refresh-price-index');

function run(command, args, env = {}) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: 'inherit',
  });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} devolvió ${result.status}`);
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const snapshots = fs.readdirSync(SNAPSHOT_DIR)
  .filter((name) => /^\d+\.json$/.test(name))
  .sort((a, b) => Number(path.basename(a, '.json')) - Number(path.basename(b, '.json')));
if (!snapshots.length) throw new Error(`No hay snapshots en ${SNAPSHOT_DIR}; ejecuta fetch:snapshots`);
console.log(`snapshots locales: ${snapshots.length} reinos`);

let newestSnapshot = 0;
for (const name of snapshots) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(SNAPSHOT_DIR, name), 'utf8'));
    const time = new Date(data.snapshot || data.fetchedAt || 0).getTime();
    if (Number.isFinite(time) && time > newestSnapshot) newestSnapshot = time;
  } catch { /* snapshot corrupto: se ignora para la fecha */ }
}

console.log('generando índice de precios…');
run(process.execPath, ['scripts/generate-item-price-index.mjs'], {
  SNAP_DIR: SNAPSHOT_DIR,
  OUT_DIR: OUT_DIR,
});

console.log('subiendo cubos a R2…');
run(process.execPath, ['scripts/upload-dir.mjs', OUT_DIR, 'ec-items'], {
  UPLOAD_OVERWRITE: '1',
});

const builtAt = new Date(newestSnapshot || Date.now()).toISOString();
const wrangler = path.join(process.cwd(), 'node_modules', 'wrangler', 'bin', 'wrangler.js');
console.log(`publicando fecha ${builtAt} en KV…`);
run(process.execPath, [wrangler, 'kv', 'key', 'put', '--binding', 'STATE', 'priceIndex:builtAt', builtAt, '--remote']);

console.log('Refresco de precios completado');
