// Runs tools/show-graph/mockup-data.ts (bundled with esbuild, like tools/render-show-stills.mjs bundles its plan helpers).
// Writes docs/design/show-graph/data.js for the show-graph phase 0 mockups. Not part of any check or build.
//   node tools/show-graph/mockup-data.mjs
import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../..');
const out = await build({ entryPoints: [resolve(here, 'mockup-data.ts')], bundle: true, format: 'esm', platform: 'node', target: 'es2022', write: false, logLevel: 'warning' });
process.argv[2] = ROOT;
await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
