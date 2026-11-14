import { build, context } from 'esbuild';
import { readdirSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanBuildOutput } from './clean-build-output.mjs';
import { bitmapStubPlugin, releaseCatalogPlugin } from './esbuild-release-plugins.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
export const STUDIO_ENTRY_POINTS = Object.freeze([
  { in: 'src/studio-next/index.ts', out: 'studio-next' }, 'src/main.ts', 'src/projector-window.ts',
  'src/avs-render.worker.ts', 'src/offline-render.worker.ts', 'src/offline-encode.worker.ts',
  'src/worklets/detector.worklet.ts', 'src/song-map/song-map.worker.ts', 'src/ui.css',
  'src/avs-editor.css', 'src/offline-studio.css', 'src/input/input.css', 'src/sequencer/sequencer.css',
]);
const DEV_SHADER_CHECK = 'tools/avs-gpu-shader-browser-check.ts';

// preserveSymlinks keeps the bundle's path comments repository-relative when node_modules is a link (a checkout beside others, or an export).
export function studioOptions({ outdir = path.join(root, 'dist'), release = false } = {}) {
  return {
    absWorkingDir: root,
    entryPoints: release ? [...STUDIO_ENTRY_POINTS] : [...STUDIO_ENTRY_POINTS, DEV_SHADER_CHECK],
    bundle: true, preserveSymlinks: true, format: 'esm', target: 'es2022', outdir,
    entryNames: '[name]', assetNames: 'avs/[name]-[hash]',
    loader: { '.wgsl': 'text', '.bmp': 'file', '.avs': 'file' },
    ...(release ? {
      plugins: [releaseCatalogPlugin(root), bitmapStubPlugin],
      minifyWhitespace: false, minifySyntax: true, keepNames: true, legalComments: 'eof',
    } : {}),
  };
}

function cleanStudioOutputs() {
  const dist = path.join(root, 'dist');
  cleanBuildOutput(root, path.join('dist', 'avs'));
  let entries = [];
  try { entries = readdirSync(dist, { withFileTypes: true }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(?:js|css)$/.test(entry.name)) continue;
    const file = path.join(dist, entry.name);
    if (lstatSync(file).isSymbolicLink()) throw new Error(`Refusing to clean linked Studio output: ${file}`);
    cleanBuildOutput(root, path.join('dist', entry.name));
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invoked) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--watch') || args.filter(arg => arg === '--watch').length > 1) throw new Error('usage: node tools/build-studio.mjs [--watch]');
  const watch = args.includes('--watch');
  cleanStudioOutputs();
  const options = studioOptions();
  if (watch) {
    const watcher = await context(options);
    await watcher.watch();
    console.log('Watching Studio sources (Player is not rebuilt).');
  } else {
    await build(options);
    console.log('Built Studio (development configuration).');
  }
}
