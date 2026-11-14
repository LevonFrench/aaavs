import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = mkdtempSync(join(tmpdir(), 'aaavs-remastered-color-fade-'));
try {
  const outfile = join(dir, 'check.mjs');
  await build({ entryPoints: ['tools/avs-remastered-color-fade-check.ts'], bundle: true, platform: 'node',
    format: 'esm', target: 'node22', outfile, logLevel: 'silent' });
  await import(pathToFileURL(outfile).href);
} finally { rmSync(dir, { recursive: true, force: true }); }
