import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const tempRoot = resolve(tmpdir());
const scratch = mkdtempSync(join(tempRoot, 'aaavs-video-presets-'));
try {
  const output = join(scratch, 'check.mjs');
  await build({
    entryPoints: [resolve('tools/video-preset-check.ts')], outfile: output, bundle: true,
    platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent',
    loader: { '.wgsl': 'text', '.bmp': 'dataurl', '.avs': 'dataurl' },
  });
  await import(pathToFileURL(output).href);
} finally {
  const target = resolve(scratch);
  if (dirname(target) !== tempRoot || !basename(target).startsWith('aaavs-video-presets-')) throw new Error('Scratch cleanup escaped its named temp directory');
  rmSync(target, { recursive: true, force: true });
}
