import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'aaavs-clock-tempo-benchmark-'));
try {
  const outfile = join(directory, 'benchmark.mjs');
  await build({
    entryPoints: ['tools/clock-tempo-tracker-benchmark.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    logLevel: 'silent',
  });
  await import(`${pathToFileURL(outfile).href}?run=${Date.now()}`);
} finally {
  await rm(directory, { recursive: true, force: true });
}
