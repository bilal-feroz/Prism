// Copy the Relate WASM engine and Prism's Cypher files into public/.
// The engine stays out of the bundle (its glue loads relate_bg.wasm from
// beside itself), and the .cypher files are the same ones the CLI runs.
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, '..');
const pkg = join(web, 'node_modules', '@relate', 'relate-wasm');
const out = join(web, 'public', 'relate');

if (!existsSync(pkg)) {
  console.error('sync: @relate/relate-wasm is not installed; run npm install first');
  process.exit(1);
}
mkdirSync(out, { recursive: true });
for (const f of ['relate.js', 'relate_bg.wasm', 'trap.js', 'snippets']) {
  cpSync(join(pkg, f), join(out, f), { recursive: true });
}

const cypherSrc = join(web, '..', 'prism', 'cypher');
const cypherOut = join(web, 'public', 'cypher');
mkdirSync(cypherOut, { recursive: true });
for (const f of readdirSync(cypherSrc).filter((f) => f.endsWith('.cypher'))) {
  cpSync(join(cypherSrc, f), join(cypherOut, f));
}
console.log('sync: relate-wasm and prism/cypher copied into public/');
