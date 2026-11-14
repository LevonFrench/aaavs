// Playback-frame counters, timing and pixel identity for the show engine (AAAVS, CPU only). Builds src/show-render.worker.ts of
// this checkout (and of --compare <dir>), drives it in headless Chromium with SwiftShader (software GL: no GPU is touched) through
// the show dialect (src/show/protocol.ts), and renders consecutive 60 fps frames inside each plate, the way playback does (not seeks).
//
//   node tools/bench-show-frames.mjs --show nerv --plates impact,alert --scale 2 --compare .tmp/baseline
//   node tools/bench-show-frames.mjs --show haul --frames 40 --timing --repeat 3 --compare .tmp/baseline --out haul.json
//
// What it reports per plate (and per side with --compare):
//  - counters per frame, counted by instrumentation injected into the worker bundle at build time (both sides get the same code, the
//    sources are not touched): WebGL draw calls, instanced segments, the pixel area of non-instanced draws (viewport or scissor: a
//    fullscreen pass at 4K adds 8.3 M), clears, texture uploads from canvases and typed arrays and their bytes, buffer uploads and
//    their bytes, Canvas2D draw calls, measureText calls and Canvas2D state writes (font, fillStyle, ... assignments);
//  - pixel identity: a hash of every frame; with --compare the baseline renders twice (its own run-to-run noise in SwiftShader) and
//    the candidate once, and every frame's hash is compared (frames that differ are diffed: max level and % of pixels);
//  - --timing: wall time per frame from the request to the bitmap's pixels existing (a 1-pixel readback in the page), the worker's own
//    render time and its CPU stage spans (src/perf-worker.ts mode 1: canvas2d.draw = Canvas2D recording, gl.upload.canvas), with the
//    counters off. Both sides' workers run at once and render every frame back to back in alternating order, so they see the same machine
//    load; each frame takes its minimum over the --repeat N rounds (contention only adds time), then medians over the frames and the
//    median per-frame candidate/baseline ratio are reported. Software GL: relative only.
//
// Options: --show <id> (default nerv) --plates a,b (default every plate of the show's plan) --scale 1|2 --frames N (default 24)
//          --warm N (unmeasured frames first, default 3) --at f (where in the plate the run starts, 0..1, default 0.35)
//          --compare <dir> --timing --repeat N --no-identity --out <file.json> --chromium <path> (or env SHOW_CHROMIUM)
//          --cand-query / --base-query <k=v&...>  extra worker URL parameters per side, e.g. --compare . --base-query opt=-discard (one switch of
//                      src/show/opt.ts A/B within one build)
//          --pack <dir>  a local asset pack (e.g. a private one) sent to the worker as a show-pack message: its bytes stay in memory, the
//                      report holds only hashes and counters
//          --profile   a V8 CPU sampling profile of each side's worker over the measured frames: self ms per frame of the top functions
//                      (--profile-top N, default 25), the worker's busy, JS and GC time per frame
//          --stills <dir>  write each side's last identity frame of every plate as PNG
//          --coverage  also read every canvas source back at upload: how much of it holds anything and how much changed since its last
//                      upload (cov.* counters: fractions of the canvas, summed over the frame's uploads). Diagnostic only (slow).
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { classifyFrameIdentity, identityHasFailure } from './show-frame-identity.mjs';
import { fsPackSource, loadAssetPackModule } from './asset-pack-fs-source.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const VIS = resolve(here, '..');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const flag = (k) => argv.includes(`--${k}`);
const SHOW = opt('show', 'nerv');
const SCALE = Math.max(1, Math.round(+opt('scale', '1')));
const FRAMES = Math.max(1, +opt('frames', '24')), WARM = Math.max(0, +opt('warm', '3')), AT = +opt('at', '0.35');
const REPEAT = Math.max(1, +opt('repeat', '1'));
const COMPARE = opt('compare') ? resolve(opt('compare')) : null;
const TIMING = flag('timing'), IDENTITY = !flag('no-identity'), COVERAGE = flag('coverage'), PROFILE = flag('profile');
const STILLS = opt('stills') ? resolve(opt('stills')) : null;
const OUT = opt('out') ? resolve(opt('out')) : null;
// --pack: the pack's bytes go only through the in-memory worker message (never into the build directory or the report)
let packPayload = null;
if (opt('pack')) {
  const A = await loadAssetPackModule(), source = fsPackSource(A, resolve(opt('pack')));
  const result = await A.loadAssetPack(source, { decode: null });
  if (!result.pack) throw Error(JSON.stringify(result.issues));
  packPayload = { packId: source.packId, manifest: Buffer.from(await source.read('pack.json', 524288)).toString('base64'), atlases: {} };
  for (const [id, atlas] of Object.entries(result.pack.manifest.atlases)) packPayload.atlases[id] = Buffer.from(await source.read(atlas.file, 67108864)).toString('base64');
}

// ------------------------------------------------------------------ instrumentation injected into each worker bundle
const BANNER = `(() => {
  if (new URL(self.location.href).searchParams.get('count') !== '1') return;
  const C = {};
  const add = (k, v = 1) => { C[k] = (C[k] ?? 0) + v; };
  let vw = 0, vh = 0, sw = 0, sh = 0, sc = false;
  const area = () => (sc ? Math.min(vw * vh, sw * sh) : vw * vh);
  const wrap = (proto, name, fn) => { const o = proto && proto[name]; if (typeof o !== 'function') return; proto[name] = function (...a) { fn.call(this, a); return o.apply(this, a); }; };
  const isCanvas = (x) => (typeof OffscreenCanvas !== 'undefined' && x instanceof OffscreenCanvas) || (typeof ImageBitmap !== 'undefined' && x instanceof ImageBitmap);
  const G = self.WebGL2RenderingContext && WebGL2RenderingContext.prototype;
  wrap(G, 'viewport', (a) => { vw = a[2]; vh = a[3]; });
  wrap(G, 'scissor', (a) => { sw = a[2]; sh = a[3]; });
  wrap(G, 'enable', (a) => { if (a[0] === 0x0C11) sc = true; });
  wrap(G, 'disable', (a) => { if (a[0] === 0x0C11) sc = false; });
  for (const n of ['drawArrays', 'drawElements']) wrap(G, n, () => { add('gl.draws'); add('gl.drawPx', area()); });
  wrap(G, 'drawArraysInstanced', (a) => { add('gl.draws'); add('gl.instances', a[3]); });
  wrap(G, 'drawElementsInstanced', (a) => { add('gl.draws'); add('gl.instances', a[4]); });
  wrap(G, 'clear', () => { add('gl.clears'); add('gl.clearPx', area()); });
  const COV = new URL(self.location.href).searchParams.get('cov') === '1', prevPx = new WeakMap(), T = 32;
  /** --coverage: how much of a canvas source holds anything (alpha > 0) and how much changed since its last upload (fractions of its area;
   *  bbox = bounding box, tiles = 32x32 backing-px tiles that are touched). Reads the canvas back: a diagnostic, never for timing. */
  const coverage = (src) => {
    const g = src.getContext && src.getContext('2d'); if (!g) return;
    const w = src.width, h = src.height, d = new Uint32Array(g.getImageData(0, 0, w, h).data.buffer), prev = prevPx.get(src);
    const tw = Math.ceil(w / T), th = Math.ceil(h / T), lit = new Uint8Array(tw * th), chg = new Uint8Array(tw * th);
    let lx0 = w, ly0 = h, lx1 = -1, ly1 = -1, cx0 = w, cy0 = h, cx1 = -1, cy1 = -1, same = !!prev;
    for (let y = 0; y < h; y++) for (let x = 0, i = y * w; x < w; x++, i++) {
      const v = d[i], t = ((y / T) | 0) * tw + ((x / T) | 0);
      if (v >>> 24) { lit[t] = 1; if (x < lx0) lx0 = x; if (x > lx1) lx1 = x; if (y < ly0) ly0 = y; if (y > ly1) ly1 = y; }
      if (!prev || prev[i] !== v) { same = false; chg[t] = 1; if (x < cx0) cx0 = x; if (x > cx1) cx1 = x; if (y < cy0) cy0 = y; if (y > cy1) cy1 = y; }
    }
    prevPx.set(src, d);
    const A = w * h, sum = (u) => u.reduce((s, x) => s + x, 0) / u.length;
    add('cov.uploads'); if (same) add('cov.identical');
    add('cov.litBbox', lx1 < 0 ? 0 : ((lx1 - lx0 + 1) * (ly1 - ly0 + 1)) / A); add('cov.litTiles', sum(lit));
    add('cov.chgBbox', cx1 < 0 ? 0 : ((cx1 - cx0 + 1) * (cy1 - cy0 + 1)) / A); add('cov.chgTiles', sum(chg));
  };
  for (const n of ['texImage2D', 'texSubImage2D']) wrap(G, n, (a) => {
    const src = a[a.length - 1];
    if (isCanvas(src)) { add('tex.canvas'); add('tex.canvasBytes', (a.length >= 9 ? a[4] * a[5] : src.width * src.height) * 4); if (COV) coverage(src); }
    else if (src && ArrayBuffer.isView(src)) { add('tex.data'); add('tex.dataBytes', src.byteLength); }
  });
  wrap(G, 'bufferData', (a) => { add('buf.uploads'); add('buf.bytes', ArrayBuffer.isView(a[1]) ? a[1].byteLength : 0); });
  wrap(G, 'bufferSubData', (a) => { const s = a[2]; if (!s || !ArrayBuffer.isView(s)) return; add('buf.uploads'); add('buf.bytes', a[4] ? a[4] * (s.BYTES_PER_ELEMENT ?? 1) : s.byteLength - (a[3] ?? 0) * (s.BYTES_PER_ELEMENT ?? 1)); });
  const P = self.OffscreenCanvasRenderingContext2D && OffscreenCanvasRenderingContext2D.prototype;
  for (const n of ['fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText', 'drawImage', 'putImageData']) wrap(P, n, () => add('c2d.draws'));
  wrap(P, 'measureText', () => add('c2d.measure'));
  wrap(P, 'save', () => add('c2d.save'));
  for (const n of ['font', 'fillStyle', 'strokeStyle', 'lineWidth', 'globalAlpha', 'letterSpacing', 'textAlign', 'textBaseline', 'shadowBlur', 'shadowColor', 'globalCompositeOperation', 'filter']) {
    const d = P && Object.getOwnPropertyDescriptor(P, n);
    if (!d || !d.set) continue;
    Object.defineProperty(P, n, { configurable: true, get: d.get, set(v) { add('c2d.state'); d.set.call(this, v); } });
  }
  const post = self.postMessage.bind(self);
  self.postMessage = (m, t) => { if (m && m.type === 'show-frame') { m.counters = { ...C }; for (const k of Object.keys(C)) delete C[k]; } return post(m, t); };
})();`;

// ------------------------------------------------------------------ build + serve
const BUILD = join(VIS, '.tmp', 'show-frames');
const sides = [{ key: 'cand', name: 'candidate', dir: VIS, query: opt('cand-query', '') }];
if (COMPARE) {
  if (!existsSync(join(COMPARE, 'src/show-render.worker.ts'))) throw Error(`--compare ${COMPARE}: no src/show-render.worker.ts`);
  sides.push({ key: 'base', name: 'baseline', dir: COMPARE, query: opt('base-query', '') });
}
for (const s of sides) {
  s.out = join(BUILD, s.key);
  mkdirSync(s.out, { recursive: true });
  await build({ entryPoints: [join(s.dir, 'src/show-render.worker.ts')], bundle: true, format: 'esm', target: 'es2022', outdir: s.out, entryNames: '[name]', loader: { '.wgsl': 'text' }, banner: { js: BANNER }, logLevel: 'warning' });
}
writeFileSync(join(BUILD, 'index.html'), `<!doctype html><meta charset="utf-8"><title>show frames</title><link rel="icon" href="data:,"><body style="margin:0;background:#000"><script type="module">
const workers = new Map(); let seq = 0, pending = new Map(), ready = null, keep = {}, sizes = {};
const hash = (d) => { const u = new Uint32Array(d.buffer, d.byteOffset, d.byteLength >> 2); let h = 0x811c9dc5 | 0, g = 0x9e3779b9 | 0; for (let i = 0; i < u.length; i++) { h = Math.imul(h ^ u[i], 16777619); g = (g + Math.imul(u[i], 2654435761)) | 0; } return (h >>> 0).toString(16).padStart(8, '0') + (g >>> 0).toString(16).padStart(8, '0'); };
window.__drv = {
  async start(o) {
    workers.get(o.slot)?.terminate();
    const worker = new Worker('/k/' + o.key + '/show-render.worker.js?scale=' + o.scale + '&count=' + (o.count ? 1 : 0) + (o.cov ? '&cov=1' : '') + (o.query ? '&' + o.query : ''), { type: 'module' });
    workers.set(o.slot, worker);
    worker.onerror = (e) => console.error('worker error', e.message);
    const [songMap, spec] = await Promise.all([fetch('/fixtures/song-map.json').then(r => r.json()), fetch('/fixtures/spectrum.bin').then(r => r.arrayBuffer())]);
    const r = new Promise((res, rej) => { ready = { res, rej }; });
    worker.onmessage = ({ data }) => {
      if (data.type === 'show-ready') ready.res(data);
      else if (data.type === 'show-error') { if (pending.size) { for (const p of pending.values()) p.rej(new Error(data.message)); pending.clear(); } else ready.rej(new Error(data.message)); }
      else if (data.type === 'show-frame') { const p = pending.get(data.sequence); pending.delete(data.sequence); p?.res(data); }
    };
    if (o.pack) {
      const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer, manifest = decode(o.pack.manifest), atlases = {};
      for (const [id, bytes] of Object.entries(o.pack.atlases)) atlases[id] = decode(bytes);
      worker.postMessage({ type: 'show-pack', generation: 1, packId: o.pack.packId, manifest, atlases }, [manifest, ...Object.values(atlases)]);
    }
    worker.postMessage({ type: 'show-init', generation: 1, assetBase: '/k/' + o.key + '/show-assets/', songMap, spec, params: o.params, show: o.show, only: o.only }, [spec]);
    const m = await r;
    return { errors: m.errors, width: m.width, height: m.height };
  },
  async frame(t, o) {
    const s = ++seq, t0 = performance.now(), worker = workers.get(o.slot);
    const f = await new Promise((res, rej) => { pending.set(s, { res, rej }); worker.postMessage({ type: 'show-render', generation: 1, sequence: s, time: t, dt: 1 / 60, ...(o.perf ? { perf: { mode: 1 } } : {}) }); });
    const cv = new OffscreenCanvas(f.width, f.height), g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(f.bitmap, 0, 0); f.bitmap.close();
    g.getImageData(0, 0, 1, 1);
    const wall = performance.now() - t0;
    let h = null;
    if (o.hash) { const d = g.getImageData(0, 0, f.width, f.height).data; h = hash(d); if (o.keep) { keep[o.keep] = d; sizes[o.keep] = [f.width, f.height]; } }
    return { wall, renderMs: f.renderMs, plate: f.plate, counters: f.counters ?? null, hash: h, stages: f.perf?.stages ?? null };
  },
  diff(a, b) {
    const A = keep[a], B = keep[b];
    if (!A || !B) return null;
    let max = 0, off = 0;
    for (let i = 0; i < A.length; i += 4) { const d = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2])); if (d > max) max = d; if (d) off++; }
    return { max, off: (100 * off) / (A.length / 4) };
  },
  /** --stills: a kept frame as PNG bytes (base64). */
  async png(k) {
    const d = keep[k], wh = sizes[k]; if (!d) return null;
    const cv = new OffscreenCanvas(wh[0], wh[1]); cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(d), wh[0], wh[1]), 0, 0);
    const b = new Uint8Array(await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer()); let s = '';
    for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768));
    return btoa(s);
  },
  forget() { keep = {}; sizes = {}; },
  stop(slot) { workers.get(slot)?.terminate(); workers.delete(slot); },
};
window.__ready = true;
</script>`);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.bin': 'application/octet-stream', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer((req, rsp) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = null;
  if (p === '/') f = join(BUILD, 'index.html');
  else if (p.startsWith('/fixtures/')) f = join(VIS, 'tools/fixtures/nerv-reference', p.slice(10));
  else { const m = /^\/k\/(cand|base)\/(.*)$/.exec(p); const s = m && sides.find((x) => x.key === m[1]); if (s) f = m[2].startsWith('show-assets/') ? join(s.dir, m[2]) : join(s.out, m[2]); }
  if (!f || !existsSync(f) || statSync(f).isDirectory()) { rsp.writeHead(404); rsp.end(); return; }
  rsp.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  rsp.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// ------------------------------------------------------------------ plan
const fixture = JSON.parse(readFileSync(join(VIS, 'tools/fixtures/nerv-reference/song-map.json'), 'utf8'));
const planMod = await build({ stdin: { contents: `export { planShow } from './src/show/plan.ts'; export { SHOW_DEFS } from './src/shows/defs.ts';`, resolveDir: VIS, loader: 'ts' }, bundle: true, format: 'esm', write: false, logLevel: 'warning' });
const { planShow, SHOW_DEFS } = await import(`data:text/javascript;base64,${Buffer.from(planMod.outputFiles[0].text).toString('base64')}`);
if (!SHOW_DEFS[SHOW]) throw Error(`unknown show ${SHOW}`);
const PARAMS = { title: 'NEON OVERDRIVE', artist: 'mroneilovealot', titleJp: 'ネオン・オーバードライブ' };
const plan = planShow(fixture, SHOW_DEFS[SHOW], PARAMS);
const want = opt('plates') ? opt('plates').split(',') : [...new Set(plan.map((p) => p.id))];
const runs = want.map((id) => {
  const p = plan.find((x) => x.id === id && x.end - x.start >= (WARM + FRAMES) / 60 + 0.05) ?? plan.find((x) => x.id === id);
  if (!p) throw Error(`plate ${id} is not in the ${SHOW} plan`);
  const t0 = Math.min(p.start + (p.end - p.start) * AT, p.end - (WARM + FRAMES) / 60 - 1e-3);
  return { id, start: p.start, end: p.end, times: Array.from({ length: WARM + FRAMES }, (_, k) => +(Math.max(p.start, t0) + k / 60).toFixed(6)) };
});

// ------------------------------------------------------------------ run
const browser = await chromium.launch({ headless: true, executablePath: opt('chromium', process.env.SHOW_CHROMIUM) || undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-compositing', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text()); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(ORIGIN + '/');
await page.waitForFunction(() => window.__ready);
const softwareRenderer = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const ext = gl?.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '';
});
if (!/SwiftShader/i.test(softwareRenderer)) {
  await browser.close(); server.close();
  throw Error(`CPU benchmark requires SwiftShader: ${softwareRenderer}`);
}
console.log(`CPU renderer: ${softwareRenderer}`);

/** Render one plate run on one side: per-frame results (warm-up frames dropped). */
async function startSide(side, run, o) {
  const t0 = Date.now();
  const st = await page.evaluate((x) => window.__drv.start(x), { slot: side.slot ?? side.key, key: side.key, query: side.query, scale: SCALE, show: SHOW, only: [run.id], count: o.count, cov: o.count && COVERAGE, params: PARAMS, pack: packPayload });
  if (st.errors?.length) throw Error(`${side.name} ${run.id}: ${st.errors.join('\n')}`);
  if (flag('verbose')) console.log(`  [${side.name} ${run.id}: worker ready in ${Date.now() - t0} ms]`);
}
const frameOn = (side, t, x) => page.evaluate(([t, x]) => window.__drv.frame(t, x), [t, { slot: side.slot ?? side.key, ...x }]);
/** Compare every measured frame immediately, retaining at most three pixel arrays.
 * A sparse pixel cache cannot establish whether an unmatched hash is a regression. */
async function playIdentity(run) {
  const jobs = [
    { ...sides[0], slot: 'identity-c', keep: 'c', count: true },
    ...(sides[1] ? [
      { ...sides[1], slot: 'identity-b', keep: 'b', count: true },
      { ...sides[1], slot: 'identity-n', keep: 'n', count: false },
    ] : []),
  ];
  const records = { c: [], b: [], n: [], diffs: [] };
  try {
    for (const job of jobs) await startSide(job, run, { count: job.count });
    for (let k = 0; k < run.times.length; k++) {
      for (const job of jobs) {
        const frame = await frameOn(job, run.times[k], { hash: k >= WARM, keep: k >= WARM ? `${job.keep}:${k}` : null });
        if (k >= WARM) records[job.keep].push({ ...frame, k });
      }
      if (k >= WARM && sides[1]) {
        const candidateDiff = await page.evaluate(([a,b]) => window.__drv.diff(a,b), [`c:${k}`,`b:${k}`]);
        const baselineNoiseDiff = await page.evaluate(([a,b]) => window.__drv.diff(a,b), [`b:${k}`,`n:${k}`]);
        if (!candidateDiff || !baselineNoiseDiff) throw Error(`Missing pixel evidence at frame ${k}`);
        records.diffs.push({ candidateDiff, baselineNoiseDiff });
      }
      if (k !== run.times.length - 1) await page.evaluate(() => window.__drv.forget());
    }
    return records;
  } finally {
    for (const job of jobs) await page.evaluate(slot => window.__drv.stop(slot), job.slot);
  }
}
/** Timing: both sides' workers alive at once and every frame rendered on both, back to back in alternating order, so the two series see
 *  the same machine load (other processes); with no --compare, the candidate alone. Each side's worker is started once and plays the run
 *  `rounds` times (a later round begins with a seek back to the run's start; its warm-up frames are dropped as in the first). */
async function playPaired(run, o, rounds) {
  for (const s of sides) await startSide(s, run, o);
  const out = [];
  for (let r = 0; r < rounds; r++) {
    const rd = Object.fromEntries(sides.map((s) => [s.key, []]));
    for (let k = 0; k < run.times.length; k++) {
      const order = (k + r) % 2 ? [...sides].reverse() : sides;
      for (const s of order) { const f = await frameOn(s, run.times[k], { perf: o.perf }); if (k >= WARM) rd[s.key].push(f); }
    }
    out.push(rd);
  }
  for (const s of sides) await page.evaluate((k) => window.__drv.stop(k), s.key);
  return out;
}
/** --profile: a V8 CPU sampling profile (CDP Profiler, 100 us) of one side's worker over the run's measured frames; self time per function
 *  (name and bundle line), per frame. The page's own frame handling (bitmap draw, readback) is not in the worker and not counted. */
let bcdp = null;
async function profileRun(side, run) {
  bcdp ??= await browser.newBrowserCDPSession();
  await startSide(side, run, { count: false });
  const { targetInfos } = await bcdp.send('Target.getTargets');
  const target = targetInfos.filter((x) => x.type === 'worker' && x.url.includes(`/k/${side.key}/`)).pop();
  if (!target) throw Error(`--profile: no worker target for ${side.name}`);
  const { sessionId } = await bcdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  let id = 0;
  const pending = new Map();
  const onMsg = (m) => { if (m.sessionId !== sessionId) return; const msg = JSON.parse(m.message); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } };
  bcdp.on('Target.receivedMessageFromTarget', onMsg);
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, (m) => (m.error ? rej(Error(`${method}: ${m.error.message}`)) : res(m.result))); bcdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: i, method, params }) }).catch(rej); });
  await send('Profiler.enable');
  await send('Profiler.setSamplingInterval', { interval: 100 });
  for (let k = 0; k < WARM; k++) await frameOn(side, run.times[k], {});
  await send('Profiler.start');
  for (let k = WARM; k < run.times.length; k++) await frameOn(side, run.times[k], {});
  const { profile } = await send('Profiler.stop');
  bcdp.off('Target.receivedMessageFromTarget', onMsg);
  await bcdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  await page.evaluate((k) => window.__drv.stop(k), side.key);
  const byId = new Map(profile.nodes.map((n) => [n.id, n])), self = new Map(), frames = run.times.length - WARM;
  let busy = 0, gc = 0, js = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    const n = byId.get(profile.samples[i]), dt = (profile.timeDeltas[i + 1] ?? 0) / 1000, cf = n.callFrame;
    if (cf.functionName === '(idle)') continue;
    busy += dt;
    if (cf.functionName === '(garbage collector)') gc += dt;
    else if (cf.functionName !== '(program)') js += dt;
    const k = `${cf.functionName || '(anonymous)'} ${cf.url ? `${cf.url.split('/').pop().split('?')[0]}:${cf.lineNumber + 1}` : ''}`.trim();
    self.set(k, (self.get(k) ?? 0) + dt);
  }
  const fns = [...self].sort((a, b) => b[1] - a[1]).slice(0, +opt('profile-top', '25')).map(([fn, ms]) => ({ fn, ms: ms / frames }));
  return { frames, busyMs: busy / frames, jsMs: js / frames, gcMs: gc / frames, fns };
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const meanCounters = (frames) => {
  const sum = {};
  for (const f of frames) for (const [k, v] of Object.entries(f.counters ?? {})) sum[k] = (sum[k] ?? 0) + v;
  return Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, v / frames.length]));
};
const report = { format: 'aaavs-show-frames', version: 1, created: new Date().toISOString(), show: SHOW, pack: packPayload ? packPayload.packId : null, scale: SCALE, frames: FRAMES, warm: WARM, at: AT, compare: COMPARE, gl: 'SwiftShader (software)', plates: [] };
const fmt = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `${(v / 1e3).toFixed(1)}k` : v >= 100 ? v.toFixed(0) : v.toFixed(1));
for (const run of runs) {
  const row = { id: run.id, window: [run.start, run.end], t0: run.times[WARM] };
  if (IDENTITY) {
    // counters and hashes: candidate, baseline, baseline again (noise floor)
    const evidence = await playIdentity(run), cand = evidence.c;
    row.counters = { candidate: meanCounters(cand) };
    const lines = [];
    if (sides[1]) {
      const base = evidence.b, base2 = evidence.n;
      row.counters.baseline = meanCounters(base);
      const same = cand.filter((f, i) => f.hash === base[i].hash).length, noise = base.filter((f, i) => f.hash !== base2[i].hash).length;
      let worst = { max: 0, off: 0 }, floor = { max: 0, off: 0 }, unverified = 0, beyondNoise = 0;
      const identity = [];
      for (let i = 0; i < cand.length; i++) {
        const k = cand[i].k;
        const { candidateDiff, baselineNoiseDiff } = evidence.diffs[i];
        if (candidateDiff && (candidateDiff.max > worst.max || candidateDiff.off > worst.off)) worst = candidateDiff;
        if (baselineNoiseDiff && (baselineNoiseDiff.max > floor.max || baselineNoiseDiff.off > floor.off)) floor = baselineNoiseDiff;
        const status = classifyFrameIdentity({ candidateHash: cand[i].hash, baselineHash: base[i].hash, baselineAgainHash: base2[i].hash, candidateDiff, baselineNoiseDiff });
        identity.push(status);
        if (status === 'unverified') unverified++;
        if (status === 'regression') beyondNoise++;
      }
      const failed = identityHasFailure(identity);
      row.identity = { frames: cand.length, identical: same, baselineNoisyFrames: noise, unverifiedFrames: unverified, beyondNoiseFrames: beyondNoise, failed, worst, noiseFloor: floor };
      const ids = `identity: ${same}/${cand.length} frames bit-identical${same < cand.length ? ` (worst measured diff ${worst.max} levels, ${worst.off.toFixed(3)}% px; ${unverified} unverified, ${beyondNoise} beyond noise)` : ''}; baseline vs itself ${cand.length - noise}/${cand.length} identical${noise ? ` (floor ${floor.max} levels, ${floor.off.toFixed(3)}% px)` : ''}`;
      lines.push(ids);
      const keys = [...new Set([...Object.keys(row.counters.baseline), ...Object.keys(row.counters.candidate)])].sort();
      lines.push('  ' + keys.map((k) => `${k} ${fmt(row.counters.baseline[k] ?? 0)} -> ${fmt(row.counters.candidate[k] ?? 0)}`).join(' | '));
    } else {
      lines.push('  ' + Object.entries(row.counters.candidate).sort().map(([k, v]) => `${k} ${fmt(v)}`).join(' | '));
    }
    if (STILLS) {
      // the run's last frame of each side as PNG (for looking at what a pixel-changing switch does)
      mkdirSync(STILLS, { recursive: true });
      const k = run.times.length - 1;
      for (const [key, name] of [['c', 'candidate'], ['b', 'baseline']]) {
        const b64 = await page.evaluate((x) => window.__drv.png(x), `${key}:${k}`);
        if (!b64) continue;
        const file = join(STILLS, `${SHOW}-${run.id}-${1920 * SCALE}x${1080 * SCALE}-t${run.times[k].toFixed(3)}-${name}.png`);
        writeFileSync(file, Buffer.from(b64, 'base64'));
        console.log(`  still -> ${file}`);
      }
    }
    await page.evaluate(() => window.__drv.forget());
    console.log(`${SHOW}/${run.id} @${1920 * SCALE}x${1080 * SCALE} t0=${row.t0.toFixed(2)}  ${lines.join('\n')}`);
  }
  if (TIMING) {
    // CPU stage timestamps on (src/perf-worker.ts mode 1: no GPU waits): the Canvas2D recording span of the layers and the canvas uploads
    const STAGES = ['canvas2d.draw', 'gl.upload.canvas', 'engine.render'];
    // each frame's time is the minimum over the --repeat rounds (other processes only ever add time: the minimum is the least disturbed
    // run of that frame), then medians over the frames and the median of the per-frame candidate/baseline ratios
    const METRICS = { wall: (f) => f.wall, worker: (f) => f.renderMs, ...Object.fromEntries(STAGES.map((k) => [k, (f) => f.stages?.[k] ?? 0])) };
    const rounds = await playPaired(run, { count: false, perf: true }, REPEAT);
    const mins = Object.fromEntries(sides.map((s) => [s.key, Object.fromEntries(Object.entries(METRICS).map(([m, get]) => [m, rounds[0][s.key].map((_, i) => Math.min(...rounds.map((rd) => get(rd[s.key][i]))))]))]));
    row.timing = { rounds: REPEAT, frames: rounds[0].cand.length, ...Object.fromEntries(sides.map((s) => [s.key, Object.fromEntries(Object.keys(METRICS).map((m) => [m, median(mins[s.key][m])]))])) };
    if (sides[1]) row.timing.ratio = Object.fromEntries(Object.keys(METRICS).map((m) => { const r = mins.cand[m].map((v, i) => (mins.base[m][i] > 0 ? v / mins.base[m][i] : NaN)).filter(Number.isFinite); return [m, r.length ? median(r) : null]; }));
    const pc = (x) => (x == null ? 'n/a' : `${x >= 1 ? '+' : ''}${(100 * (x - 1)).toFixed(1)}%`), ms = (s) => Object.keys(METRICS).map((m) => `${m} ${row.timing[s.key][m].toFixed(2)}`).join(', ');
    console.log(`  timing (SwiftShader, relative; per-frame min of ${REPEAT} paired rounds, medians of ${row.timing.frames} frames): ${sides.map((s) => `${s.name} ${ms(s)}`).join('  |  ')}${row.timing.ratio ? `\n  per-frame ratio candidate/baseline (median): ${Object.entries(row.timing.ratio).map(([m, v]) => `${m} ${pc(v)}`).join(', ')}` : ''}`);
  }
  if (PROFILE) {
    // a V8 sampling profile of each side's worker over the run's measured frames (counters and perf stages off): self time per function
    row.profile = {};
    for (const s of sides) {
      const top = await profileRun(s, run);
      row.profile[s.key] = top;
      console.log(`  profile ${s.name} (self ms per frame, top ${top.fns.length}; JS ${top.jsMs.toFixed(2)} of ${top.busyMs.toFixed(2)} busy, GC ${top.gcMs.toFixed(2)}):\n` +
        top.fns.map((x) => `    ${x.ms.toFixed(3).padStart(7)}  ${x.fn}`).join('\n'));
    }
  }
  report.plates.push(row);
}
await browser.close();
server.close();
if (logs.length) console.error('BROWSER ERRORS:\n' + logs.slice(0, 30).join('\n'));
if (OUT) { writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n'); console.log(`-> ${OUT}`); }
const bad = report.plates.filter((p) => p.identity?.failed);
if (bad.length) { console.log(`PIXEL IDENTITY UNPROVEN OR DIFFERS beyond the baseline's own noise: ${bad.map((p) => p.id).join(', ')}`); process.exitCode = 1; }
