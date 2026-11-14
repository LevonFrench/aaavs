import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'aaavs-scope-lines-check-'));
try {
  const output = join(scratch, 'check.mjs');
  await build({ entryPoints: [resolve('tools/remastered-scope-lines-check.ts')], outfile: output,
    bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent' });
  await import(pathToFileURL(output).href);
} finally { rmSync(scratch, { recursive: true, force: true }); }
