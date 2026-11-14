// Real show-render.worker font diagnostics; never adds plates to the show registry.
// node tools/render-font-library-stills.mjs --chromium "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '.show-stills/fonts');
const TMP = join(ROOT, '.tmp/font-stills');
mkdirSync(OUT, { recursive: true }); mkdirSync(TMP, { recursive: true });
const arg = k => { const i = process.argv.indexOf('--' + k); return i < 0 ? undefined : process.argv[i + 1]; };
await build({ entryPoints: [join(ROOT, 'src/show-render.worker.ts')],
  bundle: true, format: 'esm', target: 'es2022', outdir: TMP, logLevel: 'warning' });
await build({ stdin: { contents: "export * from './src/show/font-library.ts'; export { setAssetBase } from './src/show/canvas.ts';", resolveDir: ROOT, loader: 'ts' }, bundle: true, format: 'esm', target: 'es2022', outfile: join(TMP, 'font-library.js'), logLevel: 'warning' });
const requests = [];
const server = createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/') { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Font worker stills</title><canvas id="plate" width="1920" height="1080"></canvas>'); return; }
    const p = resolve(ROOT, '.' + decodeURIComponent(url.pathname));
    if (!p.startsWith(ROOT + sep)) { res.writeHead(403).end(); return; }
    if (url.pathname.includes('/fonts/library/')) requests.push(url.pathname);
    res.setHeader('Content-Type', ({ '.js': 'text/javascript', '.json': 'application/json', '.ttf': 'font/ttf' })[extname(p)] ?? 'application/octet-stream');
    res.end(readFileSync(p));
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ executablePath: arg('chromium') ?? process.env.SHOW_CHROMIUM, headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await page.evaluate(async () => {
    const F = await import('/.tmp/font-stills/font-library.js');
    window.F = F; F.setAssetBase('/show-assets/');
    window.worker = new Worker('/.tmp/font-stills/show-render.worker.js?font-test=1', { type: 'module' });
    let seq = 0;
    const pending = new Map();
    window.worker.onmessage = ({ data }) => {
      const p = pending.get(data.sequence); pending.delete(data.sequence);
      if (data.type === 'font-library-error') p.reject(Error(data.message)); else p.resolve(data);
    };
    window.worker.onerror = e => { for (const p of pending.values()) p.reject(Error(e.message)); pending.clear(); };
    window.sample = async (mood, seed, time, wait) => {
      const sequence = seq++;
      const result = new Promise((resolve, reject) => pending.set(sequence, { resolve, reject }));
      window.worker.postMessage({ type: 'font-library-test', mood, seed, time, wait, sequence, assetBase: '/show-assets/' });
      const data = await result;
      const cv = document.getElementById('plate'), c = cv.getContext('2d');
      c.drawImage(data.bitmap, 0, 0); data.bitmap.close(); delete data.bitmap;
      // Hash just the glyph area in each row (exclude changing labels).
      const rowHashes = [], ink = [], labelInk = [];
      for (let i = 0; i < 3; i++) {
        const pixels = c.getImageData(0, 155 + i * 320, 1920, 150).data;
        let hash = 2166136261, lit = 0;
        for (let j = 0; j < pixels.length; j += 4) {
          for (let k = 0; k < 3; k++) hash = Math.imul(hash ^ pixels[j + k], 16777619) >>> 0;
          if (pixels[j] || pixels[j + 1] || pixels[j + 2]) lit++;
        }
        rowHashes.push(hash); ink.push(lit);
        const label = c.getImageData(90, 90 + i * 320, 240, 55).data;
        let labelLit = 0;
        for (let j = 0; j < label.length; j += 4) if (label[j] || label[j + 1] || label[j + 2]) labelLit++;
        labelInk.push(labelLit);
      }
      return { ...data, rowHashes, ink, labelInk, png: cv.toDataURL('image/png').split(',')[1] };
    };
  });
  assert.equal(requests.length, 0, 'page/worker module import loads no library files');
  const picks = { display: 'climatecrisis', tech: 'saira', readout: 'handjet', pixel: 'sixtyfour', gothic: 'grenzegotisch', grunge: 'foldit', colour: 'honk', serif: 'fraunces' };
  const report = { worker: 'src/show-render.worker.ts?font-test=1', browser: await browser.version(), plates: [], pageFamilies: 0 };
  for (const [mood, id] of Object.entries(picks)) {
    const seed = await page.evaluate(([mood, id]) => { for (let s = 0; s < 4096; s++) if (window.F.fontFor(mood, s) === id) return s; throw Error('unreachable pick'); }, [mood, id]);
    const fallback = await page.evaluate(([m, s]) => window.sample(m, s, 17.3, false), [mood, seed]);
    assert.equal(fallback.firstFamily, 'Archivo-1000-700', 'cold worker frame falls back');
    assert.ok(fallback.rows.every(r => r.family === 'Archivo-1000-700'), 'all cold rows draw Archivo');
    const loaded = await page.evaluate(([m, s]) => window.sample(m, s, 17.3, true), [mood, seed]);
    assert.equal(loaded.id, id); assert.equal(loaded.status, 'loaded');
    assert.ok(loaded.rows.every(r => r.family.startsWith(`ShowLibrary-${id}-v`)), 'worker draws selected face');
    assert.ok(loaded.labelInk.every(n => n > 100), `${id}: drive labels visible`);
    assert.ok(loaded.ink.every(n => n > 100), `${id}: visible glyphs`);
    assert.ok(new Set(loaded.rowHashes).size > 1, `${id}: drive changes pixels`);
    await page.evaluate(([m, s]) => window.sample(m, s, 91, true), [mood, seed]);
    const replay = await page.evaluate(([m, s]) => window.sample(m, s, 17.3, true), [mood, seed]);
    assert.deepEqual(replay.rowHashes, loaded.rowHashes, `${id}: seek replay pixel identity`);
    const file = join(OUT, `${mood}-${id}.png`);
    writeFileSync(file, Buffer.from(loaded.png, 'base64'));
    delete loaded.png; delete replay.png;
    report.plates.push({ mood, seed, file, ...loaded, seekIdentical: true });
    console.log(file);
  }
  // Real page path: all 64 fonts load/register successfully, preserving static styles/weights.
  report.pageFamilies = await page.evaluate(async () => {
    const F = window.F;
    // Asset base is configured independently on the page, by the same canvas adapter.
    for (const font of F.FONT_LIBRARY) {
      const fallback = F.fontFamily(font.id);
      if (fallback !== F.FONT_FALLBACK) throw Error('page did not begin idle');
      await F.loadFont(font.id);
      if (!F.fontFamily(font.id).startsWith(`ShowLibrary-${font.id}`)) throw Error('page font missing');
    }
    return F.FONT_LIBRARY.length;
  });
  assert.equal(report.pageFamilies, 64);
  // Each library URL once per realm: selected eight in worker, all 64 on page.
  const counts = new Map(); for (const path of requests) counts.set(path, (counts.get(path) ?? 0) + 1);
  const fonts = JSON.parse(readFileSync(join(ROOT, 'show-assets/fonts/library/fonts.json'), 'utf8'));
  for (const f of fonts) for (const name of f.files) {
    const path = `/show-assets/fonts/library/${f.id}/${encodeURIComponent(name)}`;
    assert.equal(counts.get(path), Object.values(picks).includes(f.id) ? 2 : 1, `${path}: once per realm`);
  }
  assert.deepEqual(errors, []);
  report.libraryRequests = requests.length;
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  // Contact sheet uses the actual PNGs captured above.
  const sheet = await page.evaluate(async plates => {
    const cv = document.createElement('canvas'); cv.width = 960 * 2; cv.height = 540 * 4;
    const c = cv.getContext('2d');
    for (const [i, p] of plates.entries()) {
      const im = new Image(); im.src = p; await im.decode();
      c.drawImage(im, (i % 2) * 960, Math.floor(i / 2) * 540, 960, 540);
    }
    return cv.toDataURL('image/png').split(',')[1];
  }, report.plates.map(p => 'data:image/png;base64,' + readFileSync(p.file).toString('base64')));
  writeFileSync(join(OUT, 'contact-sheet.png'), Buffer.from(sheet, 'base64'));
  console.log(`Real worker stills: ${report.plates.length} moods, axes change pixels, seek replay identical; page: ${report.pageFamilies} families.`);
} finally {
  await browser?.close(); await new Promise(r => server.close(r));
}
