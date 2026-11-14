import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanBuildOutput } from './clean-build-output.mjs';
import { bitmapStubPlugin } from './esbuild-release-plugins.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
export function playerOptions({ outdir = path.join(root, 'dist', 'player'), release = false } = {}) {
  return {
    absWorkingDir: root,
    entryPoints: ['src/standalone-player.ts', 'src/mpc-host.ts', 'src/avs-render.worker.ts', 'src/nerv-render.worker.ts',
      'src/show-render.worker.ts', 'src/song-map/song-map.worker.ts',
      'src/track-tags.worker.ts', 'src/worklets/player-pcm.worklet.ts'],
    bundle: true, preserveSymlinks: true, format: 'esm', target: 'es2022', outdir, splitting: true,
    entryNames: '[name]', chunkNames: 'shared-[hash]', loader: { '.wgsl': 'text' },
    ...(release ? { plugins: [bitmapStubPlugin], minifyWhitespace: false, minifySyntax: true, keepNames: true, legalComments: 'eof' } : {
      plugins: [{ name: 'local-preset-assets', setup(build) {
        build.onResolve({ filter: /(^|\/)bundled-bitmaps\.ts$/ }, () => ({ path: 'local-bitmap-resolver', namespace: 'mpc-local' }));
        build.onLoad({ filter: /.*/, namespace: 'mpc-local' }, () => ({ contents: 'export async function loadBundledAvsBitmapResolver(){return()=>null;}', loader: 'js' }));
      } }],
    }),
  };
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invoked) {
  const outdir = path.join(root, 'dist', 'player');
  // Hashed shared chunks change names between builds: clear the folder so stale chunks never linger (or ship).
  cleanBuildOutput(root, outdir);
  await build(playerOptions({ outdir }));
  console.log('Built standalone Player using the shared MPC host, preset workers and bounded audio tap.');
}
