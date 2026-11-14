import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'aaavs-dynamic-resident-'));
try {
  const output = join(directory, 'check.mjs');
  await build({ entryPoints: ['tools/avs-dynamic-movement-resident-gpu-check.ts'], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent' });
  await import(pathToFileURL(output).href);
} finally { await rm(directory, { recursive: true, force: true }); }
