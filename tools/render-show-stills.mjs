// Still renderer for the show engine (AAAVS). Builds src/show-render.worker.ts, serves visualizer/, and drives
// headless Chromium with software WebGL (SwiftShader) through Playwright to render PNG stills of the NERV show
// from the reference fixture (tools/fixtures/nerv-reference). Optionally renders bizarro/evangelion itself
// (its Vite app with the same fixture data and the same synthesized waveform) at the same times and writes
// side-by-side contact sheets (upstream left, ours right).
//
//   node tools/render-show-stills.mjs --t 3.5,12.2 [--only boot,magi] [--scale 2] [--out <dir>]
//   node tools/render-show-stills.mjs --plates [--per 3] [--only ...]          times inside every plate window
//   node tools/render-show-stills.mjs --plates --compare <evangelion checkout>  + upstream + contact sheets
//   --sheet-dir <dir>  where contact sheets go (default <out>/sheets); --jpg-quality 0.82; --cell 640
//   --show <id>        which show to plan and render: nerv (default) or pixel-stage (the sprite-layer demo, src/shows/pixel-stage); the song map
//                      is always the NERV reference fixture
//   --preset <plate> --scene-start <s> --scene-end <s>  actual Player .show loading with causal live audio
//   --gpu              hardware GL on installed Edge/Chromium; rejects software and saves renderer.json
//   --clip-start <s> --clip-seconds <s>  up to 12 seconds with a synthesized diagnostic soundtrack
//   --timing           report render cost per plate (GPU-synchronised, software rendering: relative only)
//   --determinism      seek-replay proof: each time is rendered cold, then after rendering other times (a seek away and
//                      back), and the two frames are compared pixel by pixel (reported per time; SwiftShader's own
//                      run-to-run noise is measured by rendering the same time twice in a row)
//   --perf-identity    instrumentation proof (src/perf-worker.ts): each time is rendered plain, plain again (SwiftShader's own noise), with stage timing
//                      on (mode 1) and with GL-synchronised stage timing (mode 2), and the frames are compared pixel by pixel
//   --show <id>        which show to plan and render: nerv (default) or pixel-stage (the sprite-layer demo, src/shows/pixel-stage); the
//                      song map is always the NERV reference fixture (a synthetic song would also do)
//   --gpu              installed-browser hardware GL; rejects software renderers and writes renderer.json
//   --preset <plate>   actual live-preset worker instead of the analysed show
//   --clip-start <s> --clip-seconds <1..12>  bounded 30 fps audible diagnostic MP4 (requires installed ffmpeg)
//                      synthesized test soundtrack; not a real-time performance benchmark
//   --live             no song map: the live fallback (tempo grid from the fixture's tempo and first beat) fed with AVS
//                      frames made from the synthesized waveform at 60 fps up to each still time (use with --t)
//   --track '<json>'   track metadata sent as a `show-track` message (docs/TRACK-INFO.md), e.g. '{"title":"…","artist":"…","album":"…",
//                      "year":"1999","episode":"07"}', instead of the reference song's params; --placeholder: nothing known
import { build } from 'esbuild';
import { fsPackSource, loadAssetPackModule } from './asset-pack-fs-source.mjs';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const VIS = resolve(here, '..');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const flag = (k) => argv.includes(`--${k}`);
const SCALE = Math.max(1, Math.round(+opt('scale', '1')));
const OUT = resolve(opt('out', join(VIS, '.show-stills', 'wip')));
const SHEETS = resolve(opt('sheet-dir', join(OUT, 'sheets')));
if (opt('preset') && (flag('determinism') || flag('perf-identity') || flag('timing'))) throw Error('Preset capture uses causal live audio; determinism/perf comparisons require analysed mode');
const ONLY = opt('only') ? opt('only').split(',') : null;
const COMPARE = opt('compare') ? resolve(opt('compare')) : null;
const PER = +opt('per', '3');
const SHOW = opt('show', 'nerv');
const CELL = +opt('cell', '640');
const QUALITY = +opt('jpg-quality', '0.82');
const PARAMS = { title: 'NEON OVERDRIVE', artist: 'mroneilovealot', titleJp: 'ネオン・オーバードライブ', unit: opt('unit', ''), unitJp: opt('unit-jp', '') };
// Explicit seed 0 covers the reference plate order; other seeds exercise the director.
if (opt('seed') !== undefined) {
  const seed = Number(opt('seed'));
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw Error('--seed must be an unsigned 32-bit integer');
  PARAMS.seed = seed;
}
// --track '<json>': the card texts of a track (docs/TRACK-INFO.md: title, artist, album, year, episode, subtitle...; `lyrics`: timed
// lines) sent as a real `show-track` message instead of the reference params; --placeholder: nothing known (the neutral cards)
const TRACK = opt('track') ? JSON.parse(opt('track')) : null;
if (TRACK || flag('placeholder')) { delete PARAMS.title; delete PARAMS.artist; delete PARAMS.titleJp; }
// Private bytes go only through the in-memory browser message; never into the public build directory.
let packPayload = null;
if (opt('pack')) {
  if ([OUT, SHEETS].some(p => p.toLowerCase() === VIS.toLowerCase() || p.toLowerCase().startsWith(VIS.toLowerCase() + '/'.replace('/', process.platform === 'win32' ? '\\' : '/')))) throw Error('Private pack outputs must be outside the repository');
  const A = await loadAssetPackModule(), source = fsPackSource(A, resolve(opt('pack')));
  const result = await A.loadAssetPack(source, { decode: null });
  if (!result.pack) throw Error(JSON.stringify(result.issues));
  packPayload = { packId: source.packId, manifest: Buffer.from(await source.read('pack.json', 524288)).toString('base64'), atlases: {} };
  for (const [id, atlas] of Object.entries(result.pack.manifest.atlases)) packPayload.atlases[id] = Buffer.from(await source.read(atlas.file, 67108864)).toString('base64');
  PARAMS.pack = source.packId;
}
const BROWSER_ARGS = [...(flag('gpu') ? ['--use-angle=d3d11', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-compositing']), '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];

// ------------------------------------------------------------------ build + serve ours
const buildDir = join(VIS, '.tmp', 'show-stills');
mkdirSync(buildDir, { recursive: true });
await build({ entryPoints: [join(VIS, 'src/show-render.worker.ts')], bundle: true, format: 'esm', target: 'es2022', outdir: buildDir, entryNames: '[name]', logLevel: 'warning' });
// --live: the page turns the fixture's synthesized waveform into AVS audio frames (the real AvsAudioAnalyser)
await build({
  stdin: { contents: `export { synthesizeWave } from './src/song-map/synth-wave.ts'; export { AvsAudioAnalyser } from './src/avs/audio.ts';`, resolveDir: VIS, loader: 'ts' },
  bundle: true, format: 'esm', target: 'es2022', outfile: join(buildDir, 'live-feed.js'), logLevel: 'warning',
});
writeFileSync(join(buildDir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>show stills</title><link rel="icon" href="data:,"><body style="margin:0;background:#000">
<canvas id="c"></canvas>
<script type="module">
let worker, gen = 0, seq = 0, pending = new Map(), ready = null, feed = null, preset = null, presetClock = null, lastAudio = null, renderScale = 1;
const cv = document.getElementById('c');
window.__show = {
  async init(o) {
    worker = new Worker('/.tmp/show-stills/show-render.worker.js?assets=/show-assets/&scale=' + o.scale, { type: 'module' });
    worker.onerror = (e) => console.error('worker error', e.message);
    const [songMap, spec] = await Promise.all([fetch('/tools/fixtures/nerv-reference/song-map.json').then(r => r.json()), fetch('/tools/fixtures/nerv-reference/spectrum.bin').then(r => r.arrayBuffer())]);
    const r = new Promise((res, rej) => { ready = { res, rej }; });
    worker.onmessage = ({ data }) => {
      if (data.type === 'show-ready' || data.type === 'ready') ready.res(data);
      else if (data.type === 'show-error' || data.type === 'error') { if (pending.size) { for (const p of pending.values()) p.rej(new Error(data.message)); pending.clear(); } else ready.rej(new Error(data.message)); }
      else if (data.type === 'show-frame' || data.type === 'frame') { const p = pending.get(data.sequence); pending.delete(data.sequence); p?.res(data); }
    };
    if (o.packPayload) {
      const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)).buffer;
      const p=o.packPayload, manifest=decode(p.manifest), atlases={};
      for (const [id, bytes] of Object.entries(p.atlases)) atlases[id]=decode(bytes);
      worker.postMessage({type:'show-pack',generation:gen,packId:p.packId,manifest,atlases},[manifest,...Object.values(atlases)]);
    }
    if (o.track) { const { lyrics, ...params } = o.track; worker.postMessage({ type: 'show-track', generation: 1, params, lyrics: lyrics ?? null }); }
    preset = o.preset; presetClock = o.presetClock; renderScale = o.scale;
    if (o.live) {
      const { synthesizeWave, AvsAudioAnalyser } = await import('/.tmp/show-stills/live-feed.js');
      const w = synthesizeWave(songMap, { spec: new Uint8Array(spec) });
      feed = { wave: w.wave, rate: w.rate, an: new AvsAudioAnalyser(), next: 1 };
      if (preset) {
        const bytes = await fetch('/show-presets/' + o.show + '/' + preset + '.show').then(r => { if (!r.ok) throw Error('Preset not found'); return r.arrayBuffer(); });
        worker.postMessage({type:'load',generation:gen,preset:bytes,width:1920*o.scale,height:1080*o.scale,gpuLane:'cpu'},[bytes]);
      } else worker.postMessage({ type: 'show-init', generation: gen, assetBase: '/show-assets/', songMap: null, duration: songMap.duration, bpm: songMap.bpm, firstBeat: songMap.beats[0], params: o.params, show: o.show, verbose: !!o.verbose });
    } else worker.postMessage({ type: 'show-init', generation: gen, assetBase: '/show-assets/', songMap, spec, params: o.params, show: o.show, only: o.only ?? undefined, verbose: !!o.verbose }, [spec]);
    return r;
  },
  // live: AVS frames at 60 fps from the last fed frame up to song time t (44.1 kHz PCM upsampled from the synthesized wave)
  feedTo(t) {
    const SR = 44100, L = new Float32Array(576), R = new Float32Array(576);
    let k = feed.next, n = 0;
    for (; k / 60 <= t; k++, n++) {
      const end = k / 60;
      for (let i = 0; i < 576; i++) {
        const x = Math.max(0, (end - (576 - i) / SR) * feed.rate), j = Math.floor(x), f = x - j;
        L[i] = (feed.wave[2 * j] ?? 0) * (1 - f) + (feed.wave[2 * j + 2] ?? 0) * f;
        R[i] = (feed.wave[2 * j + 1] ?? 0) * (1 - f) + (feed.wave[2 * j + 3] ?? 0) * f;
      }
      const a = feed.an.analyse({ left: L, right: R });
      const wf = new Uint8Array(1152), sp = new Uint8Array(1152);
      wf.set(a.waveform[0]); wf.set(a.waveform[1], 576); sp.set(a.spectrum[0]); sp.set(a.spectrum[1], 576);
      lastAudio = {waveform:[a.waveform[0],a.waveform[1]],spectrum:[a.spectrum[0],a.spectrum[1]],beat:a.beat,beatLevel:a.beatLevel};
      if (!preset) worker.postMessage({ type: 'show-audio', generation: gen, time: end, waveform: wf.buffer, spectrum: sp.buffer, beat: a.beat, beatLevel: a.beatLevel }, [wf.buffer, sp.buffer]);
    }
    feed.next = k;
    return n;
  },
  // pixels of a render kept in the page, for the determinism comparison
  async grab(t, key, perf) {
    const s = ++seq;
    const f = await new Promise((res, rej) => { pending.set(s, { res, rej }); worker.postMessage({ type: 'show-render', generation: gen, sequence: s, time: t, sync: true, ...(perf ? { perf: { mode: perf } } : {}) }); });
    const cv = new OffscreenCanvas(f.width, f.height), g = cv.getContext('2d');
    g.drawImage(f.bitmap, 0, 0); f.bitmap.close();
    (window.__grabs ??= {})[key] = g.getImageData(0, 0, f.width, f.height).data;
    window.__lastPerf = f.perf ? Object.keys(f.perf.stages).length : 0;
    return f.plate;
  },
  compare(a, b) {
    const A = window.__grabs[a], B = window.__grabs[b];
    let max = 0, off = 0;
    for (let i = 0; i < A.length; i += 4) { const d = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2])); if (d > max) max = d; if (d > 0) off++; }
    return { max, off: (100 * off) / (A.length / 4) };
  },
  async still(t, sync, format = 'image/png') {
    const s = ++seq;
    const f = await new Promise((res, rej) => { pending.set(s, { res, rej }); if (preset) { const pcm=new ArrayBuffer(4608); worker.postMessage({type:'render',generation:gen,sequence:s,pcm,width:1920*renderScale,height:1080*renderScale,audio:lastAudio,nerv:{time:t,localTime:t-presetClock.start,progress:(t-presetClock.start)/(presetClock.end-presetClock.start),bpm:presetClock.bpm,seed:7,...(presetClock.enterFull?{enterFull:true}:{}),sceneStart:presetClock.start,sceneEnd:presetClock.end}},[pcm]); } else worker.postMessage({ type: 'show-render', generation: gen, sequence: s, time: t, sync: !!sync }); });
    cv.width = f.width; cv.height = f.height;
    cv.getContext('2d').drawImage(f.bitmap, 0, 0);
    f.bitmap.close();
    let b;
    if (format === 'image/jpeg') {
      const encoded = new OffscreenCanvas(1280,720); encoded.getContext('2d').drawImage(cv,0,0,1280,720);
      b = await encoded.convertToBlob({type:format,quality:.9});
    } else b = await new Promise((res) => cv.toBlob(res, 'image/png'));
    const u8 = new Uint8Array(await b.arrayBuffer());
    let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return { png: btoa(bin), renderMs: f.renderMs, plate: f.plate ?? preset };
  },
};
window.__ready = true;
</script>`);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.bin': 'application/octet-stream', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
function serve(root) {
  return new Promise((res) => {
    const srv = createServer((req, rsp) => {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const f = join(root, p === '/' ? '/.tmp/show-stills/index.html' : p);
      if (!f.startsWith(root) || !existsSync(f) || statSync(f).isDirectory()) { if (flag('verbose')) console.log(`404 ${p}`); rsp.writeHead(404); rsp.end('not found'); return; }
      rsp.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      rsp.end(readFileSync(f));
    });
    srv.listen(0, '127.0.0.1', () => res({ url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() }));
  });
}

async function openBrowser() {
  // --chromium <path> (or SHOW_CHROMIUM) runs an installed Chromium when playwright-core's pinned build isn't downloaded
  const executablePath = opt('chromium', process.env.SHOW_CHROMIUM) || undefined;
  return chromium.launch({ headless: true, args: BROWSER_ARGS, executablePath });
}
async function newPage(browser, logs) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (flag('verbose')) console.log(`[browser ${m.type()}] ${m.text()}`); if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  return page;
}

// ------------------------------------------------------------------ plan + times
const fixture = JSON.parse(readFileSync(join(VIS, 'tools/fixtures/nerv-reference/song-map.json'), 'utf8'));
const planMod = await build({ stdin: { contents: `export { planShow } from './src/show/plan.ts'; export { SHOW_DEFS } from './src/shows/defs.ts';`, resolveDir: VIS, loader: 'ts' }, bundle: true, format: 'esm', write: false });
const { planShow, SHOW_DEFS } = await import(`data:text/javascript;base64,${Buffer.from(planMod.outputFiles[0].text).toString('base64')}`);
if (!SHOW_DEFS[SHOW]) throw new Error(`unknown show ${SHOW}; known: ${Object.keys(SHOW_DEFS).join(', ')}`);
const plan = planShow(fixture, SHOW_DEFS[SHOW], PARAMS);

let times = [];
if (opt('t')) times = opt('t').split(',').map(Number);
if (flag('plates') || !times.length) {
  const seen = new Set();
  for (const p of plan) {
    if (flag('unique') && seen.has(p.id)) continue;
    seen.add(p.id);
    if (ONLY && !ONLY.includes(p.id)) continue;
    const pts = opt('fracs') ? opt('fracs').split(',').map(Number) : PER === 1 ? [0.55] : Array.from({ length: PER }, (_, i) => 0.18 + (0.72 * i) / (PER - 1));
    for (const u of pts) times.push(+(p.start + (p.end - p.start) * u).toFixed(3));
  }
}
const plateAt = (t) => plan.find((p) => t >= p.start && t < p.end)?.id ?? 'none';

// ------------------------------------------------------------------ render ours
mkdirSync(OUT, { recursive: true });
const ours = new Map();
const logs = [];
const browser = await openBrowser();
const srv = await serve(VIS);
const timing = new Map();
let validationFailed = false;
try {
try {
  const page = await newPage(browser, logs);
  await page.goto(srv.url + '/');
  await page.waitForFunction(() => window.__ready);
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl && ext ? { vendor: gl.getParameter(ext.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) } : null;
  });
  const hardware = !!gpu && !/swiftshader|llvmpipe|software|basic render/i.test(gpu.renderer);
  if (flag('gpu') && !hardware) throw Error('Hardware WebGL2 required: ' + JSON.stringify(gpu));
  if (!flag('gpu') && (!gpu || !/SwiftShader/i.test(gpu.renderer))) throw Error('CPU mode requires SwiftShader: ' + JSON.stringify(gpu));
  writeFileSync(join(OUT, 'renderer.json'), JSON.stringify({ browser: browser.version(), executable: opt('chromium', process.env.SHOW_CHROMIUM), args: BROWSER_ARGS, gpu, hardware, mode: opt('preset') ? 'live-preset' : flag('live') ? 'live-show' : 'analysed' }, null, 2));
  console.log('Renderer: ' + JSON.stringify(gpu));
  const LIVE = flag('live') || !!opt('preset');
  const only = LIVE ? null : ONLY ?? [...new Set(times.map(plateAt))];
  const ready = await page.evaluate(([params, only, scale, verbose, live, show, packPayload, track, preset, presetClock]) => window.__show.init({ params, only, scale, verbose, live, show, packPayload, track, preset, presetClock }), [PARAMS, only, SCALE, flag('verbose'), LIVE, SHOW, packPayload, TRACK, opt('preset',null), {start:+opt('scene-start','0'),end:+opt('scene-end','16'),bpm:fixture.bpm,enterFull:flag('enter-full')}]);
  if (LIVE && ready.plan) console.log(`live plan: ${ready.plan.map((p) => `${p.id}[${p.start.toFixed(1)}-${p.end.toFixed(1)}]`).join(' ')}`);
  if (LIVE) times.sort((a, b) => a - b);
  console.log(`ours: ${(ready.width??1920*SCALE)}x${(ready.height??1080*SCALE)}, init ${(ready.initMs??0).toFixed(0)} ms, synthesized wave ${ready.synthesizedWave}`);
  if (ready.errors?.length) throw Error('SCENE ERRORS:\n' + ready.errors.join('\n'));
  for (const t of times) {
    if (LIVE) console.log(`live: fed ${await page.evaluate(([t]) => window.__show.feedTo(t), [t])} AVS frames up to t=${t.toFixed(2)}`);
    const r = await page.evaluate(([t]) => window.__show.still(t, true), [t]);
    const f = join(OUT, `${LIVE ? 'live' : 'ours'}_${r.plate ?? 'none'}_${t.toFixed(2).padStart(7, '0')}.png`);
    writeFileSync(f, Buffer.from(r.png, 'base64'));
    ours.set(t, f);
    console.log(`ours t=${t.toFixed(2)} ${r.plate} ${r.renderMs.toFixed(1)} ms -> ${f}`);
  }
  if (opt('clip-seconds')) {
    const start = +opt('clip-start', String(times[0])), duration = +opt('clip-seconds'), fps = 30;
    if (!(duration > 0 && duration <= 12)) throw Error('Clip duration must be 0..12 seconds');
    const mod = await build({ stdin: {contents: "export { synthesizeWave } from './src/song-map/synth-wave.ts';", resolveDir: VIS, loader:'ts'}, bundle:true,format:'esm',write:false });
    const { synthesizeWave } = await import('data:text/javascript;base64,'+Buffer.from(mod.outputFiles[0].text).toString('base64'));
    const wav = synthesizeWave(fixture,{spec:new Uint8Array(readFileSync(join(VIS,'tools/fixtures/nerv-reference/spectrum.bin')))});
    const pcm = Buffer.alloc(Math.ceil(duration*wav.rate)*4);
    for(let i=0;i<pcm.length/2;i++) pcm.writeInt16LE(Math.round(Math.max(-1,Math.min(1,wav.wave[Math.floor(start*wav.rate)*2+i]??0))*32767),i*2);
    const header=Buffer.alloc(44);header.write('RIFF');header.writeUInt32LE(36+pcm.length,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(2,22);header.writeUInt32LE(wav.rate,24);header.writeUInt32LE(wav.rate*4,28);header.writeUInt16LE(4,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(pcm.length,40);
    const audioPath=join(OUT,'diagnostic-synth.wav');writeFileSync(audioPath,Buffer.concat([header,pcm]));
    const videoPath=join(OUT,(opt('preset')?'live-preset':LIVE?'live-show':'analysed')+'-diagnostic.mp4');
    const ff=spawn('ffmpeg',['-y','-hide_banner','-loglevel','error','-f','image2pipe','-framerate',String(fps),'-i','pipe:0','-i',audioPath,'-vf','scale=1280:720:flags=neighbor','-c:v','libx264','-preset','fast','-crf','18','-pix_fmt','yuv420p','-c:a','aac','-shortest',videoPath],{stdio:['pipe','ignore','pipe'],windowsHide:true});
    let err='';ff.stderr.on('data',x=>err+=x);const ended=once(ff,'close');
    for(let i=0;i<Math.round(duration*fps);i++) {
      const t=start+i/fps;
      if(LIVE)await page.evaluate(t=>window.__show.feedTo(t),t);
      const r=await page.evaluate(t=>window.__show.still(t,true,'image/jpeg'),t);
      if(!ff.stdin.write(Buffer.from(r.png,'base64')))await once(ff.stdin,'drain');
    }
    ff.stdin.end();const [code]=await ended;if(code!==0)throw Error('ffmpeg '+err);
    writeFileSync(join(OUT,'capture.json'),JSON.stringify({mode:opt('preset')?'live-preset':LIVE?'live-show':'analysed',show:SHOW,preset:opt('preset',null),start,duration,fps,video:videoPath,audio:'Synthesized diagnostic soundtrack from fixture analysis; not original song or owner listening acceptance',gpu},null,2));
    console.log('Audible diagnostic: '+videoPath);
  }
  if (flag('determinism')) {
    // cold render, the same time again (SwiftShader noise), other times (seeks), then back to the time
    const rows = [];
    for (const t of times) {
      const plate = await page.evaluate(([t]) => window.__show.grab(t, 'a'), [t]);
      await page.evaluate(([t]) => window.__show.grab(t, 'b'), [t]);
      for (const u of [t + 11.3, Math.max(0, t - 23.7), t + 0.5]) await page.evaluate(([u]) => window.__show.grab(u, 'x'), [u]);
      await page.evaluate(([t]) => window.__show.grab(t, 'c'), [t]);
      const noise = await page.evaluate(() => window.__show.compare('a', 'b')), replay = await page.evaluate(() => window.__show.compare('a', 'c'));
      rows.push({ t, plate, noise, replay });
      console.log(`determinism ${String(plate).padEnd(10)} t=${t.toFixed(2).padStart(7)}  same-time rerender: max ${noise.max} (${noise.off.toFixed(3)}% px)  after seeks: max ${replay.max} (${replay.off.toFixed(3)}% px)`);
    }
    writeFileSync(join(OUT, 'determinism.json'), JSON.stringify(rows, null, 1));
    if (rows.some(row => row.replay.max !== 0)) {
      validationFailed = true;
      console.error('FAIL exact seek replay: inspect determinism.json; same-source raster noise is recorded separately and does not establish identity.');
    }
  }
  if (flag('perf-identity')) {
    const rows = [];
    for (const t of times) {
      const plate = await page.evaluate(([t]) => window.__show.grab(t, 'a'), [t]);
      await page.evaluate(([t]) => window.__show.grab(t, 'b'), [t]);
      await page.evaluate(([t]) => window.__show.grab(t, 'c', 1), [t]);
      const stages1 = await page.evaluate(() => window.__lastPerf);
      await page.evaluate(([t]) => window.__show.grab(t, 'd', 2), [t]);
      const stages2 = await page.evaluate(() => window.__lastPerf);
      const noise = await page.evaluate(() => window.__show.compare('a', 'b')), cpu = await page.evaluate(() => window.__show.compare('a', 'c')), sync = await page.evaluate(() => window.__show.compare('a', 'd'));
      rows.push({ t, plate, noise, cpu, sync, stages: [stages1, stages2] });
      console.log(`perf-identity ${String(plate).padEnd(10)} t=${t.toFixed(2).padStart(7)}  plain rerender: max ${noise.max} (${noise.off.toFixed(3)}% px)  stage timing on: max ${cpu.max} (${cpu.off.toFixed(3)}% px, ${stages1} stages)  synchronised: max ${sync.max} (${sync.off.toFixed(3)}% px, ${stages2} stages)`);
    }
    writeFileSync(join(OUT, 'perf-identity.json'), JSON.stringify(rows, null, 1));
    const worst = Math.max(...rows.map((r) => Math.max(r.cpu.max, r.sync.max))), noiseMax = Math.max(...rows.map((r) => r.noise.max));
    console.log(`perf-identity: worst difference with instrumentation on = ${worst} levels; plain-rerender noise floor = ${noiseMax} levels; ${rows.every((r) => r.stages[0] > 0 && r.stages[1] > 0) ? 'every instrumented frame reported stages' : 'SOME INSTRUMENTED FRAMES REPORTED NO STAGES'}`);
  }
  if (flag('timing')) {
    // warm frames then 6 timed frames per plate at spread times (GPU-synchronised)
    for (const p of plan) {
      if (ONLY && !ONLY.includes(p.id)) continue;
      const ms = [];
      for (let i = 0; i < 8; i++) {
        const t = p.start + (p.end - p.start) * (0.1 + 0.8 * (i / 7));
        const r = await page.evaluate(([t]) => window.__show.still(t, true), [t]);
        if (i >= 2) ms.push(r.renderMs);
      }
      ms.sort((a, b) => a - b);
      timing.set(p.id, { median: ms[Math.floor(ms.length / 2)], max: ms[ms.length - 1] });
    }
  }
  await page.close();
} finally {
  if (logs.length) console.error('BROWSER LOGS:\n' + logs.slice(0, 40).join('\n'));
}

if (timing.size) {
  console.log(`\nrender cost per plate at ${1920 * SCALE}x${1080 * SCALE} (${flag('gpu') ? 'hardware GL' : 'SwiftShader software GL, relative only'}, GPU-synchronised):`);
  for (const [id, v] of timing) console.log(`  ${id.padEnd(10)} median ${v.median.toFixed(1).padStart(7)} ms   max ${v.max.toFixed(1).padStart(7)} ms`);
  writeFileSync(join(OUT, 'timing.json'), JSON.stringify(Object.fromEntries(timing), null, 1));
}

// ------------------------------------------------------------------ upstream + contact sheets
if (COMPARE) {
  const app = join(COMPARE, 'app');
  const port = 5400 + Math.floor(Math.random() * 400);
  const vite = spawn(process.execPath, [join(app, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort'], { cwd: app, env: { ...process.env, VIZ_NO_HMR: '1' }, stdio: 'ignore' });
  const url = `http://localhost:${port}`;
  const up = new Map();
  try {
    for (let i = 0; i < 200; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 150)); }
    const byPlate = new Map();
    for (const t of times) { const id = plateAt(t); if (!byPlate.has(id)) byPlate.set(id, []); byPlate.get(id).push(t); }
    const page = await newPage(browser, logs);
    const ids = [...byPlate.keys()].filter((x) => x !== 'none');
    await page.goto(`${url}/?export=1&only=${ids.join(',')}${SCALE !== 1 ? `&scale=${SCALE}` : ''}`);
    await page.waitForFunction(() => window.__viz?.ready || window.__viz?.error, null, { timeout: 180000 });
    const err = await page.evaluate(() => window.__viz.error);
    if (err) throw new Error('upstream failed: ' + err);
    for (const t of times) {
      await page.evaluate(([t]) => window.__viz.still(t), [t]);
      const png = await page.evaluate(() => window.__viz.png());
      const f = join(OUT, `upstream_${plateAt(t)}_${t.toFixed(2).padStart(7, '0')}.png`);
      writeFileSync(f, Buffer.from(png, 'base64'));
      up.set(t, f);
      console.log(`upstream t=${t.toFixed(2)} -> ${f}`);
    }
    await page.close();
    // contact sheets: one per plate, rows = times, upstream left / ours right
    mkdirSync(SHEETS, { recursive: true });
    const sheetPage = await newPage(browser, logs);
    await sheetPage.goto(srv.url + '/');
    for (const [id, ts] of byPlate) {
      if (id === 'none') continue;
      const rows = ts.map((t) => ({ t, a: 'data:image/png;base64,' + readFileSync(up.get(t)).toString('base64'), b: 'data:image/png;base64,' + readFileSync(ours.get(t)).toString('base64') }));
      const jpg = await sheetPage.evaluate(async ([rows, id, cell, q]) => {
        const cw = cell, ch = Math.round(cell * 9 / 16), pad = 6, lab = 22, head = 30;
        const cv = document.createElement('canvas');
        cv.width = pad * 3 + cw * 2; cv.height = head + rows.length * (ch + lab + pad) + pad;
        const c = cv.getContext('2d');
        c.fillStyle = '#1b1b1b'; c.fillRect(0, 0, cv.width, cv.height);
        c.fillStyle = '#eee'; c.font = 'bold 15px monospace';
        c.fillText(`${id}: upstream bizarro/evangelion (left)  |  AAAVS show engine port (right)`, pad, 20);
        const load = (src) => new Promise((r) => { const im = new Image(); im.onload = () => r(im); im.src = src; });
        let y = head;
        for (const row of rows) {
          const [A, B] = await Promise.all([load(row.a), load(row.b)]);
          c.fillStyle = '#bbb'; c.font = '13px monospace';
          c.fillText(`t = ${row.t.toFixed(2)} s`, pad, y + 15);
          c.drawImage(A, pad, y + lab, cw, ch); c.drawImage(B, pad * 2 + cw, y + lab, cw, ch);
          y += ch + lab + pad;
        }
        return cv.toDataURL('image/jpeg', q).split(',')[1];
      }, [rows, id, CELL, QUALITY]);
      const f = join(SHEETS, `${String(plan.findIndex((p) => p.id === id) + 1).padStart(2, '0')}-${id}.jpg`);
      writeFileSync(f, Buffer.from(jpg, 'base64'));
      console.log(`sheet ${f}`);
    }
    // pixel metrics per still (upstream vs ours, full resolution): mean abs error (8-bit), PSNR, % pixels off by > 24 levels
    const metrics = [];
    for (const t of times) {
      if (!up.has(t) || !ours.has(t)) continue;
      const a = 'data:image/png;base64,' + readFileSync(up.get(t)).toString('base64');
      const b = 'data:image/png;base64,' + readFileSync(ours.get(t)).toString('base64');
      const m = await sheetPage.evaluate(async ([a, b]) => {
        const px = async (src) => {
          const im = new Image(); im.src = src; await im.decode();
          const cv = new OffscreenCanvas(im.width, im.height), c = cv.getContext('2d');
          c.drawImage(im, 0, 0);
          return c.getImageData(0, 0, im.width, im.height).data;
        };
        const [A, B] = await Promise.all([px(a), px(b)]);
        if (A.length !== B.length) return null;
        let sum = 0, sq = 0, off = 0;
        for (let i = 0; i < A.length; i += 4) {
          let mx = 0;
          for (let k = 0; k < 3; k++) { const d = Math.abs(A[i + k] - B[i + k]); sum += d; sq += d * d; if (d > mx) mx = d; }
          if (mx > 24) off++;
        }
        const n = A.length / 4, mse = sq / (n * 3);
        return { mae: sum / (n * 3), psnr: mse ? 10 * Math.log10(255 * 255 / mse) : 99, off: (100 * off) / n };
      }, [a, b]);
      if (!m) continue;
      metrics.push({ plate: plateAt(t), t, ...m });
      console.log(`diff ${plateAt(t).padEnd(10)} t=${t.toFixed(2).padStart(7)}  MAE ${m.mae.toFixed(2).padStart(5)}  PSNR ${m.psnr.toFixed(2)} dB  px>24 ${m.off.toFixed(2)}%`);
    }
    writeFileSync(join(SHEETS, 'metrics.json'), JSON.stringify(metrics, null, 1));
    await sheetPage.close();
  } finally {
    vite.kill();
  }
}
// A self-contained contact sheet for every capture run, including without an upstream checkout.
mkdirSync(SHEETS, { recursive: true });
const sheetPage = await newPage(browser, logs);
await sheetPage.goto(srv.url + '/');
const stillRows = [...ours].map(([t, file]) => ({ t, file, png: 'data:image/png;base64,' + readFileSync(file).toString('base64') }));
for (let offset = 0; offset < stillRows.length; offset += 12) {
  const jpg = await sheetPage.evaluate(async ({ rows, cell, quality, title }) => {
    const pad = 8, label = 24, head = 34, height = Math.round(cell * 9 / 16);
    const canvas = document.createElement('canvas');
    canvas.width = cell * 2 + pad * 3;
    canvas.height = head + Math.ceil(rows.length / 2) * (height + label + pad) + pad;
    const g = canvas.getContext('2d');
    g.fillStyle = '#171717'; g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#eee'; g.font = '15px monospace'; g.fillText(title, pad, 23);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], im = new Image(); im.src = row.png; await im.decode();
      const x = pad + (i % 2) * (cell + pad), y = head + Math.floor(i / 2) * (height + label + pad);
      g.fillStyle = '#ddd'; g.font = '13px monospace';
      g.fillText(row.file.split(/[\\/]/).pop(), x, y + 17);
      g.drawImage(im, x, y + label, cell, height);
    }
    return canvas.toDataURL('image/jpeg', quality).split(',')[1];
  }, { rows: stillRows.slice(offset, offset + 12), cell: CELL, quality: QUALITY, title: SHOW + (flag('gpu') ? ' / hardware review stills' : ' / software review stills') });
  writeFileSync(join(SHEETS, 'contact-' + String(1 + offset / 12).padStart(2, '0') + '.jpg'), Buffer.from(jpg, 'base64'));
}
await sheetPage.close();
if (validationFailed) process.exitCode = 1;
} finally {
  await browser.close();
  srv.close();
}
if (logs.length) console.error('BROWSER LOGS:\n' + logs.slice(0, 60).join('\n'));
