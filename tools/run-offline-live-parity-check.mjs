import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Bundles the real offline render worker into the check; Texer bitmaps are
// emitted as files next to the bundle so the worker's resolver can fetch them.
const scratch = mkdtempSync(join(tmpdir(), 'aaavs-offline-live-parity-'));
const output = join(scratch, 'check.mjs');
try {
  await build({
    entryPoints: [resolve('tools/offline-live-parity-check.ts')],
    outfile: output,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2022',
    loader: { '.wgsl': 'text', '.bmp': 'file', '.avs': 'file' },
    assetNames: 'avs/[name]-[hash]',
    logLevel: 'silent',
  });
  await import(`${pathToFileURL(output).href}?run=${Date.now()}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
