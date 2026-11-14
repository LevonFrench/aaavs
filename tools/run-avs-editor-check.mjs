import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'aaavs-editor-'));
const output = join(directory, 'check.mjs');
try {
  await build({ entryPoints: ['tools/avs-editor-check.ts'], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent' });
  await import(pathToFileURL(output).href);
} finally {
  await rm(directory, { recursive: true, force: true });
}
