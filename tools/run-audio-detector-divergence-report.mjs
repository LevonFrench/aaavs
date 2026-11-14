import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Diagnostic only: prints native-vs-AVS detector agreement and exits 0.
const scratch = mkdtempSync(join(tmpdir(), 'aaavs-detector-divergence-'));
const output = join(scratch, 'report.mjs');
try {
  await build({
    entryPoints: [resolve('tools/audio-detector-divergence-report.ts')], outfile: output,
    bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent',
  });
  await import(`${pathToFileURL(output).href}?run=${Date.now()}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
