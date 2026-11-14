import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const directory = await mkdtemp(join(tmpdir(), 'aaavs-audio-multiband-'));
try {
  const outfile = join(directory, 'check.mjs');
  await build({
    entryPoints: ['tools/audio-multiband-check.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    logLevel: 'silent',
  });
  await import(`file:///${outfile.replaceAll('\\', '/')}`);
} finally {
  await rm(directory, { recursive: true, force: true });
}
