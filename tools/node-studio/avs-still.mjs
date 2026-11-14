// Usage: node tools/node-studio/avs-still.mjs <in.avs> <out.png> [frames=180] [WxH=640x360]
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [input, out, frames = '180', size = '640x360'] = process.argv.slice(2);
if (!input || !out) throw new Error('usage: avs-still.mjs <in.avs> <out.png> [frames] [WxH]');
const scratch = mkdtempSync(join(tmpdir(), 'aaavs-avs-still-'));
try {
  const output = join(scratch, 'still.mjs');
  await build({
    entryPoints: [resolve('tools/node-studio/avs-still.ts')], outfile: output,
    bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'error',
    loader: { '.wgsl': 'text', '.bmp': 'dataurl', '.avs': 'dataurl' },
  });
  const env = { ...process.env, AVS_STILL: [resolve(input), resolve(out), frames, size].join('|') };
  process.stdout.write(execFileSync(process.execPath, [output], { env }));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
