import { resolve } from 'node:path';

/** Exclude AVS Texer bitmap imports from a release build. */
export const bitmapStubPlugin = {
  name: 'release-bitmap-stub',
  setup(build) {
    build.onResolve({ filter: /(^|\/)bundled-bitmaps\.ts$/ }, () => ({ path: 'release-bitmap-resolver', namespace: 'release-bitmap' }));
    build.onLoad({ filter: /.*/, namespace: 'release-bitmap' }, () => ({
      contents: 'export async function loadBundledAvsBitmapResolver() { return () => null; }',
      loader: 'js',
    }));
  },
};

/** Select the seven-row generated catalog without changing the dev catalog or its generator check. */
export function releaseCatalogPlugin(root = resolve(import.meta.dirname, '..')) {
  const releaseCatalog = resolve(root, 'src/avs/bundled-presets.release.generated.ts');
  return {
    name: 'release-avs-catalog',
    setup(build) {
      build.onResolve({ filter: /bundled-presets\.generated\.ts$/ }, () => ({ path: releaseCatalog }));
    },
  };
}
