import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const scratch = mkdtempSync(join(tmpdir(), 'aaavs-remastered-primitives-'));
try {
  const output = join(scratch, 'check.mjs');
  await build({ entryPoints: [fileURLToPath(new URL('./remastered-primitives-check.ts', import.meta.url))], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent' });
  await import(pathToFileURL(output).href);
} finally { rmSync(scratch, { recursive: true, force: true }); }
