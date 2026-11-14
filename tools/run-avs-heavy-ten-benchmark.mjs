// CPU-only heavy-ten AVS benchmark (no browser, no GPU). See tools/avs-heavy-ten-benchmark.ts.
//   node tools/run-avs-heavy-ten-benchmark.mjs [--size=1280x720] [--warmup=12] [--frames=16]
//     [--rounds=1] [--profile-frames=6] [--no-profile] [--preset=TEXT] [--json=PATH] [--high-priority]
//     [--reference=DIR]   interleaved A/B against DIR/src/avs, failing on any pixel difference
import { build } from 'esbuild';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const scratch = mkdtempSync(join(tmpdir(), 'aaavs-avs-heavy-'));
const output = join(scratch, 'benchmark.mjs');
const options = { bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent' };
try {
  await build({ ...options, entryPoints: [resolve('tools/avs-heavy-ten-benchmark.ts')], outfile: output });
  const reference = process.argv.find(arg => arg.startsWith('--reference='))?.slice('--reference='.length);
  if (reference) {
    const entry = resolve(reference, 'src/avs/index.ts');
    if (!existsSync(entry)) throw new Error(`--reference: ${entry} does not exist`);
    const referenceOutput = join(scratch, 'reference.mjs');
    await build({ ...options, entryPoints: [entry], outfile: referenceOutput });
    process.env.AAAVS_AVS_BENCH_REFERENCE_BUNDLE = pathToFileURL(referenceOutput).href;
    process.env.AAAVS_AVS_BENCH_REFERENCE_DIR = resolve(reference);
  }
  await import(`${pathToFileURL(output).href}?run=${Date.now()}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
