import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'aaavs-offline-worker-bench-'));
const outputDirectory = join(scratch, 'output');
const bundle = join(scratch, 'benchmark.mjs');
try {
  const { mkdirSync } = await import('node:fs');
  mkdirSync(outputDirectory);
  await build({
    entryPoints: [resolve('tools/offline-worker-benchmark.ts')],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2022',
    loader: { '.bmp': 'file' },
    assetNames: 'assets/[name]-[hash]',
    logLevel: 'silent',
  });
  process.env.AAAVS_BENCH_OUTPUT = outputDirectory;
  await import(`${pathToFileURL(bundle).href}?run=${Date.now()}`);
} finally {
  delete process.env.AAAVS_BENCH_OUTPUT;
  rmSync(scratch, { recursive: true, force: true });
}
