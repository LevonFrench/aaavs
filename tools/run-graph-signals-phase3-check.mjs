import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'aaavs-signals-p3-'));
const output = join(scratch, 'check.mjs');
try {
  await build({
    entryPoints: [resolve('tools/graph-signals-phase3-check.ts')], outfile: output,
    bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent',
    loader: { '.wgsl': 'text', '.bmp': 'dataurl', '.avs': 'dataurl' },
  });
  await import(`${pathToFileURL(output).href}?run=${Date.now()}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
