import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'aaavs-blur-bench-'));
const output = join(scratch, 'bench.mjs');
try {
  await build({
    entryPoints: [resolve('tools/avs-blur-benchmark.ts')], outfile: output,
    bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent',
  });
  process.argv = [process.argv[0], output, ...process.argv.slice(2)];
  await import(`${pathToFileURL(output).href}?run=${Date.now()}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
