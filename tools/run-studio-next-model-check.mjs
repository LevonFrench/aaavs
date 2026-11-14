import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'aaavs-studio-next-model-'));
const output = join(scratch, 'check.mjs');
try {
  await build({
    entryPoints: [resolve('tools/studio-next-model-check.ts')], outfile: output,
    bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent',
    loader: { '.wgsl': 'text', '.bmp': 'dataurl', '.avs': 'dataurl' },
  });
  await import(`${pathToFileURL(output).href}?run=${Date.now()}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
