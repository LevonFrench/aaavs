// Page-side presentation benchmark (AAAVS): synchronous versus pipelined FlashGate presentation in the shared Player host's
// present path, with real show workers (tools/bench-present-page.ts). See docs/PERFORMANCE.md "Pipelined presentation".
//
//   node tools/bench-present.mjs                                   software GL (SwiftShader): relative numbers only, never the GPU
//   node tools/bench-present.mjs --jobs parity,single --plates magi,impact --size 1280x720 --seconds 8 --repeat 2
//   node tools/bench-present.mjs --gpu --chromium "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --headed --out present.json   (owner, real GPU)
//
// Jobs (--jobs, default parity,single,multiview; probe on request):
//   probe      the probe alone, per size (1280x720, 1920x1080, 3840x2160), on fresh already-rendered texture-backed bitmaps: main-thread time of
//              the shipped synchronous sampler, of the matching synchronous probe (gpuProbeSampler) and of the asynchronous reader's begin and polls
//   parity     the asynchronous probe's bytes against the synchronous probe's, on real worker bitmaps and on a composited card canvas
//              (exit 1 on any difference: the product would then fall back to synchronous presentation by itself)
//   single     the single-view loop (src/mpc-host.ts frameBody) per plate, sync and pipelined interleaved (--repeat rounds, order alternates);
//              --card composes the title card first (a canvas source, as with the card or lyrics on); --tile renders the plate at the
//              Multiview tile scale for the size (below 1080p): on software GL that brings GPU time near worker CPU time, the regime where
//              the pipeline's CPU/GPU overlap shows
//   multiview  the real MultiViewSession at --tiles N (default 4), sync and pipelined interleaved
// Reported per run: presented fps, worker (or pane) fps, main-thread gate CPU per animation frame, rAF busy and interval, request-to-present
// latency and queue-to-present wait, and the gate's pipeline counters (queued, verified, mismatched, fallbacks).
// Options: --seconds N (8), --warmup N (2), --size WxH (1280x720), --plates a,b (magi), --tiles N (4), --repeat N (1), --card, --out file,
//          --chromium path, --gpu (no SwiftShader flags: the machine's own GPU), --headed.
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; };
const flag = (k) => argv.includes(`--${k}`);
if (flag('help')) { console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n')); process.exit(0); }
const JOBS = opt('jobs', 'parity,single,multiview').split(',');
const SECONDS = +opt('seconds', 8), WARMUP = +opt('warmup', 2), REPEAT = Math.max(1, +opt('repeat', 1)), TILES = +opt('tiles', 4);
const [W, H] = opt('size', '1280x720').split('x').map(Number);
const PLATES = opt('plates', 'magi').split(',');
const root = resolve(import.meta.dirname, '..'), dist = join(root, '.tmp', 'bench-present');
mkdirSync(dist, { recursive: true });
const localBitmaps = { name: 'local-preset-assets', setup(b) {
  b.onResolve({ filter: /(^|\/)bundled-bitmaps\.ts$/ }, () => ({ path: 'local-bitmap-resolver', namespace: 'mpc-local' }));
  b.onLoad({ filter: /.*/, namespace: 'mpc-local' }, () => ({ contents: 'export async function loadBundledAvsBitmapResolver() { return () => null; }', loader: 'js' }));
} };
await build({ entryPoints: { page: join(root, 'tools/bench-present-page.ts'), 'show-render.worker': join(root, 'src/show-render.worker.ts') }, outdir: dist, bundle: true, format: 'esm', target: 'es2022',
  loader: { '.wgsl': 'text' }, plugins: [localBitmaps], logLevel: 'warning' });
const MIME = { '.js': 'text/javascript', '.json': 'application/json', '.nerv': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const server = createServer((req, res) => {
  let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); res.end(); return; }
  if (p === '/') { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><meta charset="utf-8"><title>present bench</title><body style="margin:0;background:#000"><script type="module" src="/page.js"></script>'); return; }
  const assets = p.startsWith('/show-assets/') || p.startsWith('/nerv-presets/'), base = assets ? root : dist, f = resolve(base, '.' + p);
  if (!f.startsWith(base + sep) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); res.end(); return; }
  res.setHeader('content-type', MIME[extname(f)] ?? 'application/octet-stream'); res.setHeader('cache-control', 'no-store'); res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const SOFTWARE_GL = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const browser = await chromium.launch({ headless: !flag('headed'), executablePath: opt('chromium', process.env.SHOW_CHROMIUM) || undefined,
  args: [...(flag('gpu') ? ['--ignore-gpu-blocklist'] : SOFTWARE_GL), '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
const report = { created: new Date().toISOString(), browser: browser.version(), software: !flag('gpu'), options: { jobs: JOBS, seconds: SECONDS, warmup: WARMUP, size: [W, H], plates: PLATES, tiles: TILES, repeat: REPEAT, card: flag('card'), tile: flag('tile') }, runs: [] };
let failed = false;
const page = await browser.newPage({ viewport: { width: Math.max(W, 640), height: Math.max(H, 360) }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text()); });
page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
const line = (r) => `${r.job} ${r.mode ?? ''} ${r.plate ?? `${r.tiles} tiles`}: presented ${r.presentedFps} fps, ${r.workerFps !== undefined ? `worker ${r.workerFps}` : `panes ${r.paneFps?.join('/')}`} fps, gate CPU p50/p95 ${r.gateCpuMs.p50}/${r.gateCpuMs.p95} ms, rAF busy p50/p95 ${r.rafBusyMs.p50}/${r.rafBusyMs.p95} ms, rAF interval p50 ${r.rafIntervalMs.p50} ms${r.requestToPresentMs ? `, request->present p50/p95 ${r.requestToPresentMs.p50}/${r.requestToPresentMs.p95} ms` : ''}${r.queueToPresentMs ? `, queue->present p50 ${r.queueToPresentMs.p50} ms` : ''}${r.workerRenderMs ? `, worker render p50/p95 ${r.workerRenderMs.p50}/${r.workerRenderMs.p95} ms, request->bitmap p50 ${r.requestToBitmapMs.p50} ms` : ''}, pipeline ${JSON.stringify(r.pipeline)}`;
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.benchReady);
  const gpu = await page.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); const e = g?.getExtension('WEBGL_debug_renderer_info'); return g ? (e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER)) : null; });
  report.gl = gpu;
  console.log(`bench-present: ${report.browser}, ${flag('gpu') ? 'real GPU flags' : 'software GL (SwiftShader): relative numbers only'}, GL ${gpu}`);
  if (!flag('gpu') && !/swiftshader/i.test(String(gpu))) throw new Error(`expected SwiftShader without --gpu, got ${gpu}`);
  if (JOBS.includes('parity')) for (const plate of PLATES) {
    const r = await page.evaluate((o) => window.runParity(o), { plate, width: W, height: H, frames: 16 });
    report.runs.push({ job: 'parity', ...r });
    console.log(`parity ${plate}: ${r.frames} frames, ${r.bitmapMismatches} bitmap and ${r.canvasMismatches} canvas probes differ (${r.bytes} bytes each) from the gate's synchronous probe; against the shipped sampler ${r.legacyBitmapMismatches} and ${r.legacyCanvasMismatches}; fence within ${r.maxPolls} animation frames${r.firstMismatch ? `, first ${JSON.stringify(r.firstMismatch)}` : ''}`);
    if (r.bitmapMismatches || r.canvasMismatches) failed = true;
  }
  if (JOBS.includes('probe')) {
    const rows = await page.evaluate(() => window.runProbe({}));
    for (const r of rows) { report.runs.push({ job: 'probe', ...r }); console.log(`probe ${r.size.join('x')}: ${JSON.stringify(r)}`); }
  }
  for (let round = 0; round < REPEAT; round++) {
    const base = opt('modes', 'sync,pipelined').split(','), modes = round % 2 ? [...base].reverse() : base;
    if (JOBS.includes('single')) for (const plate of PLATES) for (const mode of modes) {
      const r = await page.evaluate((o) => window.runSingle(o), { mode, plate, width: W, height: H, seconds: SECONDS, warmup: WARMUP, card: flag('card'), tile: flag('tile') });
      report.runs.push({ job: 'single', round, ...r }); console.log(line({ job: 'single', ...r }));
      if (r.pipeline.mismatched) failed = true;
    }
    if (JOBS.includes('multiview')) for (const mode of modes) {
      const r = await page.evaluate((o) => window.runMultiview(o), { mode, tiles: TILES, width: W, height: H, seconds: SECONDS, warmup: WARMUP + 1 });
      report.runs.push({ job: 'multiview', round, ...r }); console.log(line({ job: 'multiview', ...r }));
      if (r.pipeline.mismatched) failed = true;
    }
  }
} finally {
  report.logs = logs;
  if (opt('out')) { writeFileSync(resolve(opt('out')), JSON.stringify(report, null, 2)); console.log(`report: ${resolve(opt('out'))}`); }
  await browser.close(); await new Promise((r) => server.close(r));
}
if (logs.length) console.log(`page errors: ${logs.slice(0, 5).join(' | ')}`);
if (failed) { console.error('bench-present: the asynchronous probe differed from the synchronous one'); process.exit(1); }
