import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const scratch = mkdtempSync(join(tmpdir(), 'aaavs-blitter-benchmark-'));
const output = join(scratch, 'benchmark.mjs');
try {
  await build({ entryPoints: [resolve('tools/avs-blitter-benchmark.ts')], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent' });
  const result = spawnSync(process.execPath, [output, ...process.argv.slice(2)], { stdio: 'inherit' });
  if (result.status !== 0) process.exitCode = result.status ?? 1;
} finally { rmSync(scratch, { recursive: true, force: true }); }
