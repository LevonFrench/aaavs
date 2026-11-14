import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanBuildOutput } from './clean-build-output.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// The development repository retains its AVS corpus. Native playback loads
// collection-scoped assets at runtime; this host never embeds the corpus.
cleanBuildOutput(root, 'dist/mpc');
await build({
  absWorkingDir: root,
  entryPoints: ['src/mpc-host.ts', 'src/avs-render.worker.ts', 'src/nerv-render.worker.ts', 'src/show-render.worker.ts', 'src/song-map/song-map.worker.ts'],
  bundle: true, preserveSymlinks: true, format: 'esm', target: 'es2022', outdir: resolve(root, 'dist/mpc'),
  entryNames: '[name]', loader: { '.wgsl': 'text' },
  plugins: [{ name: 'local-preset-assets', setup(build) {
    build.onResolve({ filter: /(^|\/)bundled-bitmaps\.ts$/ }, () => ({ path: 'local-bitmap-resolver', namespace: 'mpc-local' }));
    build.onLoad({ filter: /.*/, namespace: 'mpc-local' }, () => ({
      contents: 'export async function loadBundledAvsBitmapResolver() { return () => null; }', loader: 'js',
    }));
  } }],
});
console.log('Built MPC host in dist/mpc (preset and bitmap assets remain external).');
