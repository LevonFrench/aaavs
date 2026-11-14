import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'aaavs-preset-sources-'));
const outfile = join(directory, 'check.mjs');
try {
  await build({
    entryPoints: ['tools/avs-preset-sources-check.ts'], outfile, bundle: true,
    platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent',
    loader: { '.avs': 'file' }, assetNames: 'assets/[name]-[hash]',
  });
  await import(`${pathToFileURL(outfile)}?${Date.now()}`);
} finally {
  await rm(directory, { recursive: true, force: true });
}
