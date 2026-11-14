import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const scratch = mkdtempSync(join(tmpdir(), 'aaavs-remastered-classic-skip-'));
try {
  const outfile = join(scratch, 'check.mjs');
  await build({ entryPoints: [resolve('tools/remastered-classic-skip-check.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent' });
  await import(`${pathToFileURL(outfile).href}?run=${Date.now()}`);
} finally { rmSync(scratch, { recursive: true, force: true }); }
