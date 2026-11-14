import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const scratch = mkdtempSync(join(tmpdir(), 'aaavs-remastered-channel-shift-'));
try {
  const output = join(scratch, 'check.mjs');
  await build({ entryPoints: [resolve('tools/remastered-channel-shift-check.ts')], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent' });
  await import(pathToFileURL(output).href);
} finally { rmSync(scratch, { recursive: true, force: true }); }
