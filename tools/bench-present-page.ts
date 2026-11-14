// @ts-nocheck -- browser half of tools/bench-present.mjs (bundled by esbuild; diagnostic access to the real session).
// Page-side presentation benchmark: the shared Player host's present path (src/mpc-host.ts) with the REAL FlashGate, either
// synchronous (`present`: a getImageData probe before every draw) or pipelined (`queue` / `ready` / `presentQueued`: the probe is
// read behind a fence and the frame drawn on a later animation frame), fed by real show workers. The host loop is mirrored
// step for step: present a queued frame whose probe is read, compose and queue (or present) the newest bitmap when nothing waits,
// then send the next render request if the worker is idle. Multiview runs the real MultiViewSession with the host's
// `presentReady` hook. Nothing here decides anything the product does not: the same gate, reader and draw order.
import { FlashGate, PROBE_H, PROBE_W, canvasProbeSampler, glProbeReader, gpuProbeSampler } from '../src/flash-gate.ts';
import { drawTitleInterstitial, loadTitleCardFont } from '../src/title-interstitial.ts';
import { unknownTrack } from '../src/track-info.ts';
import { AvsAudioAnalyser } from '../src/avs/audio.ts';
import { MultiViewSession } from '../src/multi-view-session.ts';
import { sceneWorkerLocation } from '../src/scene-host.ts';
import { DEFAULT_PREFS } from '../src/mpc-display.ts';
import { roundSummary, summarize } from '../src/perf-trace.ts';

const now = () => performance.now();
const stats = (values) => roundSummary(summarize(values));
const raf = () => new Promise((resolve) => requestAnimationFrame(resolve));
const SR = 44100;

function gpuInfo() {
  try {
    const c = document.createElement('canvas'), g = c.getContext('webgl2');
    const e = g.getExtension('WEBGL_debug_renderer_info');
    const info = { vendor: e ? g.getParameter(e.UNMASKED_VENDOR_WEBGL) : g.getParameter(g.VENDOR), renderer: e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER) };
    g.getExtension('WEBGL_lose_context')?.loseContext();
    return info;
  } catch { return null; }
}

/** Deterministic synthetic music (kick, snare, hat, bass, pad) analysed into AVS frames by the real analyser. */
function makeAudio(bpm) {
  const beat = 60 / bpm, an = new AvsAudioAnalyser(), L = new Float32Array(576), R = new Float32Array(576);
  const sample = (t, side) => {
    const bt = ((t % beat) + beat) % beat, sb = ((t - beat) % (2 * beat) + 2 * beat) % (2 * beat), hb = (bt + beat / 2) % beat;
    const kick = bt < 0.16 ? Math.sin(2 * Math.PI * (48 + 70 * Math.exp(-bt * 28)) * bt) * Math.exp(-bt * 18) * 0.85 : 0;
    const snare = sb < 0.12 ? (Math.sin(t * 91234.5 + side) * 0.6 + Math.sin(2 * Math.PI * 190 * sb)) * Math.exp(-sb * 26) * 0.35 : 0;
    const hat = hb < 0.035 ? Math.sin(t * 131071.3 + side * 3) * Math.exp(-hb * 110) * 0.22 : 0;
    const bass = Math.sin(2 * Math.PI * 55 * t) * 0.16, pad = (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 329.63 * t)) * 0.04;
    return kick + snare + hat + bass + pad;
  };
  return { at(t) {
    for (let i = 0; i < 576; i++) { const tt = t - (576 - i) / SR; L[i] = sample(tt, 0); R[i] = sample(tt, 1); }
    const frame = an.analyse({ left: L, right: R }), pcm = new Float32Array(1152); pcm.set(L); pcm.set(R, 576);
    return { frame, pcm };
  } };
}

function stage(width, height) {
  let c = document.getElementById('present');
  if (!c) { c = document.createElement('canvas'); c.id = 'present'; document.body.append(c); }
  c.width = width; c.height = height; c.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px`;
  return c;
}

/** One show worker playing a NERV plate (the host's single-view slot, without the director). */
async function showWorker(plate, width, height, bpm, tile = false) {
  // The host's own worker URL (src/scene-host.ts): a tile renders below 1080p (a lighter frame, as a Multiview pane does).
  const worker = new Worker(sceneWorkerLocation('show', location.href, { width, height }, tile), { type: 'module' });
  const w = { worker, busy: false, seq: 0, sentAt: 0, error: null, frames: 0, onFrame: null, renderMs: [], rttMs: [], measure: false };
  const replies = [];
  let wake = null;
  worker.onmessage = (e) => { replies.push(e.data); wake?.(); };
  worker.onerror = (e) => { w.error = e.message || 'worker error'; wake?.(); };
  const next = (pred) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('worker load timed out')), 180000);
    const f = () => { if (w.error) { clearTimeout(timer); reject(new Error(w.error)); return; } const i = replies.findIndex(pred); if (i >= 0) { clearTimeout(timer); resolve(replies.splice(i, 1)[0]); return; } wake = f; };
    f();
  });
  const BAR = 240 / bpm, S0 = 16 * BAR, S1 = S0 + 400 * BAR, grid = { offset: 0, beatsPerBar: 4, bpm };
  const clock = (t) => ({ time: t, localTime: t - S0, progress: (t - S0) / (S1 - S0), bpm, seed: 7, grid, sceneStart: S0, sceneEnd: S1 });
  const response = await fetch(`nerv-presets/${plate}.nerv`);
  if (!response.ok) throw new Error(`${plate}: preset HTTP ${response.status}`);
  const preset = await response.arrayBuffer();
  worker.postMessage({ type: 'load', generation: 1, preset, bitmaps: [], width, height, gpuLane: 'exact', nerv: clock(S0 + 0.2) }, [preset]);
  const ready = await next((d) => d.type === 'ready' || d.type === 'error');
  if (ready.type === 'error') throw new Error(`${plate}: ${ready.message}`);
  wake = null;
  worker.onmessage = (e) => {
    const d = e.data;
    if (d.type === 'error') { w.error = d.message; return; }
    if (d.type !== 'frame') return;
    w.busy = false; w.frames++; if (w.measure) { w.renderMs.push(d.renderMs); w.rttMs.push(now() - w.sentAt); } w.onFrame?.(d.bitmap, w.sentAt);
  };
  w.request = (media, audio) => {
    const { frame, pcm } = audio.at(media);
    w.busy = true; w.sentAt = now();
    w.worker.postMessage({ type: 'render', generation: 1, sequence: ++w.seq, pcm: pcm.buffer, audio: frame, width, height, nerv: clock(S0 + 0.2 + media) }, [pcm.buffer]);
  };
  return w;
}

/** The host's two gates (src/mpc-host.ts makeFlashGate): 'sync' the shipped synchronous gate, 'pipelined' the reader with its matching probe. */
function makeGate(mode) {
  if (mode === 'sync-early') mode = 'sync';
  if (mode === 'pipelined-gated') mode = 'pipelined';
  if (mode === 'sync') return new FlashGate('limit', canvasProbeSampler({ smoothingQuality: 'medium' }));
  const reader = glProbeReader({ smoothingQuality: 'medium' });
  if (!reader) throw new Error('pipelined mode: glProbeReader unavailable in this browser');
  return new FlashGate('limit', gpuProbeSampler({ smoothingQuality: 'medium' }), reader);
}

/** The single-view Player loop of src/mpc-host.ts frameBody, in either presentation mode. */
window.runSingle = async ({ mode, plate = 'magi', width = 1280, height = 720, seconds = 8, warmup = 2, card = false, tile = false, bpm = 128 }) => {
  const canvas = stage(width, height), ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, width, height);
  const gate = makeGate(mode), audio = makeAudio(bpm);
  const cardCanvas = document.createElement('canvas'), cc = cardCanvas.getContext('2d', { alpha: false });
  const track = { ...unknownTrack(), title: 'BENCH TRACK', artist: 'Procedural signal' };
  if (card) await loadTitleCardFont(new URL('show-assets/', location.href).href).catch(() => {});
  const w = await showWorker(plate, width, height, bpm, tile);
  let latest = null, latestSent = 0, dirty = false, queued = null;
  const presented = [], ages = [], gateMs = [], busyMs = [], rafMs = [], waits = [], arrivalMs = [];
  let workerFrames = 0, measure = false, t0 = 0, mStart = 0, lastRaf = 0;
  w.onFrame = (bitmap, sentAt) => {
    // releaseBitmap: a newer frame hands the queued bitmap to the queue instead of closing it.
    if (latest) { if (queued?.bitmap === latest && !queued.closeAfter) queued.closeAfter = true; else latest.close(); }
    latest = bitmap; latestSent = sentAt; dirty = true; if (measure) workerFrames++;
    // queueArrival: a plain frame (no card to composite) is probed the moment it arrives.
    if (!card && !queued && mode !== 'pipelined-gated') { const g0 = now(); if (gate.queue(bitmap, now())) { queued = { bitmap, closeAfter: false, sentAt, queuedAt: now() }; dirty = false; } if (measure) arrivalMs.push(now() - g0); }
  };
  const draw = (source) => ctx.drawImage(source, 0, 0, width, height);
  const compose = (bitmap) => {
    if (!card) return bitmap;
    if (cardCanvas.width !== bitmap.width || cardCanvas.height !== bitmap.height) { cardCanvas.width = bitmap.width; cardCanvas.height = bitmap.height; }
    cc.drawImage(bitmap, 0, 0); drawTitleInterstitial(cc, track, 1, cardCanvas.width, cardCanvas.height); return cardCanvas;
  };
  try {
    t0 = now();
    await new Promise((resolve, reject) => {
      const tick = (ts) => {
        try {
          if (w.error) throw new Error(w.error);
          const start = now();
          if (measure && lastRaf) rafMs.push(ts - lastRaf);
          lastRaf = ts;
          if (!measure && start - t0 >= warmup * 1000) { measure = true; mStart = start; w.measure = true; }
          let spent = 0;
          // Diagnostic order 'sync-early': the next request goes out before the synchronous present (CPU/GPU overlap without the pipeline).
          if (mode === 'sync-early' && !w.busy) w.request((now() - t0) / 1000, audio);
          // 1. the queued frame, once its probe is read
          if (queued) {
            const g0 = now();
            if (gate.ready(ts)) {
              const q = queued; queued = null;
              gate.presentQueued(ctx, ts / 1000, ts, draw);
              if (q.closeAfter) q.bitmap?.close();
              if (measure) { presented.push(ts); ages.push(now() - q.sentAt); waits.push(Math.max(0, ts - q.queuedAt)); }
            }
            spent += now() - g0;
          }
          // 2. compose the newest frame when nothing waits
          if (!queued && dirty && latest) {
            dirty = false;
            const g0 = now(), source = compose(latest);
            if (gate.queue(source, ts)) queued = { bitmap: source === latest ? latest : null, closeAfter: false, sentAt: latestSent, queuedAt: ts };
            else { gate.present(ctx, source, ts / 1000, () => draw(source)); if (measure) { presented.push(ts); ages.push(now() - latestSent); } }
            spent += now() - g0;
          }
          if (measure) gateMs.push(spent);
          // 3. the next request (the host sends it after presenting, as frameBody does)
          // Diagnostic 'pipelined-gated': no request while a frame waits for its probe (the worker never runs ahead of the GPU).
          if (!w.busy && !(mode === 'pipelined-gated' && (queued || dirty))) w.request((now() - t0) / 1000, audio);
          if (measure) busyMs.push(now() - start);
          if (measure && start - mStart >= seconds * 1000) { resolve(); return; }
          requestAnimationFrame(tick);
        } catch (error) { reject(error); }
      };
      requestAnimationFrame(tick);
    });
    const wall = (now() - mStart) / 1000;
    return { mode, plate, size: [width, height], card, tile, seconds: wall, presentedFps: +(presented.length / wall).toFixed(2), workerFps: +(workerFrames / wall).toFixed(2),
      gateCpuMs: stats(gateMs), rafBusyMs: stats(busyMs), rafIntervalMs: stats(rafMs), requestToPresentMs: stats(ages), queueToPresentMs: waits.length ? stats(waits) : null,
      arrivalProbeCpuMs: arrivalMs.length ? stats(arrivalMs) : null, workerRenderMs: stats(w.renderMs), requestToBitmapMs: stats(w.rttMs), pipeline: { ...gate.pipeline }, flashAvailable: gate.available, gpu: gpuInfo() };
  } finally {
    w.worker.terminate(); latest?.close(); if (queued?.closeAfter) queued.bitmap?.close();
  }
};

/** Probe parity on real worker frames: the asynchronous reader's bytes against the synchronous probe the gate verifies with (gpuProbeSampler),
 *  frame by frame; `legacy*` counts the same comparison against the shipped sampler (canvasProbeSampler, CPU raster from its third read). */
window.runParity = async ({ plate = 'magi', width = 1280, height = 720, frames = 24, bpm = 128 }) => {
  const reader = glProbeReader({ smoothingQuality: 'medium' }), sampler = gpuProbeSampler({ smoothingQuality: 'medium' }), legacy = canvasProbeSampler({ smoothingQuality: 'medium' });
  if (!reader) throw new Error('glProbeReader unavailable');
  const w = await showWorker(plate, width, height, bpm), audio = makeAudio(bpm);
  const cardCanvas = document.createElement('canvas'), cc = cardCanvas.getContext('2d', { alpha: false }), track = { ...unknownTrack(), title: 'PARITY', artist: 'Probe' };
  const result = { plate, size: [width, height], frames: 0, bitmapMismatches: 0, canvasMismatches: 0, legacyBitmapMismatches: 0, legacyCanvasMismatches: 0, maxPolls: 0, firstMismatch: null, bytes: PROBE_W * PROBE_H * 4 };
  const compare = async (source, key) => {
    if (!reader.begin(source)) throw new Error('reader.begin refused');
    let pixels, polls = 0;
    for (;;) { await raf(); polls++; pixels = reader.poll(); if (pixels !== undefined) break; if (polls > 600) throw new Error('fence never signalled'); }
    if (!pixels) throw new Error('reader poll failed');
    const reference = sampler(source), old = legacy(source);
    result.maxPolls = Math.max(result.maxPolls, polls);
    let diff = 0; for (let i = 0; i < pixels.length; i++) if (pixels[i] !== reference[i]) { diff++; if (!result.firstMismatch) result.firstMismatch = { key, index: i, async: pixels[i], sync: reference[i] }; }
    if (diff) result[key]++;
    let legacyDiff = 0; for (let i = 0; i < pixels.length; i++) if (pixels[i] !== old[i]) legacyDiff++;
    if (legacyDiff) result[key === 'bitmapMismatches' ? 'legacyBitmapMismatches' : 'legacyCanvasMismatches']++;
  };
  try {
    for (let f = 0; f < frames; f++) {
      const bitmap = await new Promise((resolve, reject) => { w.onFrame = resolve; w.request(f / 7, audio); setTimeout(() => reject(new Error('frame timed out')), 120000); });
      await compare(bitmap, 'bitmapMismatches');
      cardCanvas.width = bitmap.width; cardCanvas.height = bitmap.height; cc.drawImage(bitmap, 0, 0); drawTitleInterstitial(cc, track, 1, bitmap.width, bitmap.height);
      await compare(cardCanvas, 'canvasMismatches');
      bitmap.close(); result.frames++;
    }
    result.gpu = gpuInfo();
    return result;
  } finally { w.worker.terminate(); }
};

/** The real MultiViewSession composited and presented the way src/mpc-host.ts's multiview present callback does. */
window.runMultiview = async ({ mode, tiles = 4, width = 1280, height = 720, seconds = 8, warmup = 3, bpm = 120 }) => {
  const canvas = stage(width, height), ctx = canvas.getContext('2d', { alpha: false });
  const gate = makeGate(mode), audio = makeAudio(bpm);
  const plates = ['magi', 'radar', 'seele', 'berserk', 'psycho', 'battery', 'target', 'city', 'sync'];
  const catalog = plates.map((scene, i) => ({ id: scene, name: scene, fileName: `${scene}.nerv`, sha256: (i + 1).toString(16).padStart(64, '0'), autoEligible: true, kind: 'nerv', scene, rating: 5 }));
  let position = 40, playing = false, latest = audio.at(40), queued = null, presentedCount = 0, measure = false;
  const t0 = now(), gateMs = [], busyMs = [], rafMs = [], waits = [], paneFrames = new Array(tiles).fill(0);
  const errors = [], present = { spent: 0 };
  const draw = (source) => { ctx.imageSmoothingEnabled = true; ctx.drawImage(source, 0, 0, canvas.width, canvas.height); };
  const session = new MultiViewSession({
    catalog: () => catalog,
    presets: async (p) => { const r = await fetch(`nerv-presets/${p.fileName}`); if (!r.ok) throw Error(`preset ${r.status}`); return new Uint8Array(await r.arrayBuffer()); },
    bitmaps: async () => [], worker: (url) => new Worker(url, { type: 'module' }),
    sceneWorker: (kind, size) => new Worker(sceneWorkerLocation('show', location.href, size, true), { type: 'module' }),
    view: () => ({ width, height, dpr: 1 }), display: () => ({ ...DEFAULT_PREFS, quality: 'high' }),
    audio: () => latest.frame, pcm: () => latest.pcm,
    position: () => position, duration: () => 600, playing: () => playing, visible: () => true, reducedMotion: () => false,
    mode() {}, announce() {}, failed: (i) => errors.push(`failed ${i}`), failures: () => new Set(), now,
    presentReady: () => !queued,
    present: (surface, t) => {
      const g0 = now(), w = surface.width, h = surface.height, size = () => { if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gate.reset(); } };
      if (gate.queue(surface, t)) queued = { size, queuedAt: t };
      else { size(); gate.present(ctx, surface, t / 1000, () => draw(surface)); if (measure) presentedCount++; }
      present.spent += now() - g0;
    },
  });
  session.apply({ ...session.plan, count: tiles, layout: 'grid', timing: { enabled: true, bpm, offsetSeconds: 0, barsPerScene: 512, seed: 14 },
    dynamic: { ...session.plan.dynamic, enabled: false, maxTiles: tiles },
    panes: Array.from({ length: 16 }, () => ({ auto: true, shuffle: false, bars: 512, phaseBars: 0, transition: 'cut', fit: 'cover' })), gutter: 4 });
  const measured = session.measured.bind(session);
  session.measured = (index, pane, ms) => { if (measure && playing && pane < tiles) paneFrames[pane]++; measured(index, pane, ms); };
  let mStart = 0, lastRaf = 0, warmFrom = 0;
  try {
    session.enable(true);
    await new Promise((resolve, reject) => {
      const tick = (ts) => {
        try {
          if (errors.length) throw new Error(errors.join('; '));
          const start = now(); present.spent = 0;
          if (measure && lastRaf) rafMs.push(ts - lastRaf);
          lastRaf = ts;
          if (playing) position = 40 + (start - warmFrom) / 1000;
          latest = audio.at(position); session.feed(latest.frame);
          // 1. the queued composite, once its probe is read (presentQueuedFrame runs before multiView.frame in frameBody)
          if (queued && gate.ready(ts)) {
            const g0 = now(), q = queued; queued = null; q.size();
            gate.presentQueued(ctx, ts / 1000, ts, draw);
            if (measure) { presentedCount++; waits.push(ts - q.queuedAt); }
            present.spent += now() - g0;
          }
          // 2. the session: tick panes, composite and present (queue) when the host is ready
          session.frame(ts);
          if (!playing && session.runtime.lanes.slice(0, tiles).every((lane) => lane.current?.bitmap)) { playing = true; warmFrom = start; }
          if (playing && !measure && start - warmFrom >= warmup * 1000) { measure = true; mStart = start; }
          if (!playing && start - t0 > 240000) throw new Error('panes did not warm');
          if (measure) { gateMs.push(present.spent); busyMs.push(now() - start); }
          if (measure && start - mStart >= seconds * 1000) { resolve(); return; }
          requestAnimationFrame(tick);
        } catch (error) { reject(error); }
      };
      requestAnimationFrame(tick);
    });
    const wall = (now() - mStart) / 1000;
    return { mode, tiles, size: [width, height], seconds: wall, presentedFps: +(presentedCount / wall).toFixed(2), paneFps: paneFrames.map((n) => +(n / wall).toFixed(2)),
      gateCpuMs: stats(gateMs), rafBusyMs: stats(busyMs), rafIntervalMs: stats(rafMs), queueToPresentMs: waits.length ? stats(waits) : null, frameAgeMs: session.frameAge,
      pipeline: { ...gate.pipeline }, flashAvailable: gate.available, gpu: gpuInfo() };
  } finally { session.close(); }
};
window.benchReady = true;

/** Probe cost on a fresh, already rendered, texture-backed ImageBitmap per call (no worker, no queued GPU work ahead of the probe): the shipped
 *  synchronous sampler, the matching synchronous probe of pipelined presentation, and the asynchronous reader (main-thread time of begin and
 *  of its polls, and the animation frames until its fence signalled). Also counts frames whose probe bytes differ between the three. */
window.runProbe = async ({ sizes = [[1280, 720], [1920, 1080], [3840, 2160]], iterations = 40, warm = 4 }) => {
  const out = [];
  for (const [w, h] of sizes) {
    const src = new OffscreenCanvas(w, h), gl = src.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: false });
    gl.enable(gl.SCISSOR_TEST);
    const px = new Uint8Array(4);
    const frame = (i) => {
      gl.scissor(0, 0, w, h); gl.clearColor((i * 37 % 255) / 255, (i * 91 % 255) / 255, (i * 13 % 255) / 255, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      for (let k = 0; k < 24; k++) { const x = (k * 97 + i * 31) % w, y = (k * 53 + i * 17) % h; gl.scissor(x, y, Math.max(1, w >> 4), Math.max(1, h >> 5)); gl.clearColor(k & 1, (k >> 1) & 1, (k >> 2) & 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // the frame's pixels exist before the probe is timed
      return src.transferToImageBitmap();
    };
    const variants = {
      'sync-current': canvasProbeSampler({ smoothingQuality: 'medium' }),
      'sync-two-stage': gpuProbeSampler({ smoothingQuality: 'medium' }),
    };
    const reader = glProbeReader({ smoothingQuality: 'medium' });
    const row = { size: [w, h], iterations };
    let diffCurrentTwo = 0, diffTwoAsync = 0, diffCurrentAsync = 0, frames = 0;
    const times = { 'sync-current': [], 'sync-two-stage': [], 'async-begin': [], 'async-poll': [], 'async-rafs': [] };
    for (let i = 0; i < iterations + warm; i++) {
      const bitmap = frame(i);
      const t0 = now(), a = variants['sync-current'](bitmap)?.slice(), t1 = now(), b = variants['sync-two-stage'](bitmap)?.slice(), t2 = now();
      const t3 = now(); reader.begin(bitmap); const t4 = now();
      let polls = 0, pollMs = 0, c;
      for (;;) { await raf(); polls++; const p0 = now(); c = reader.poll(); pollMs += now() - p0; if (c !== undefined) break; if (polls > 600) throw new Error('fence never signalled'); }
      c = c?.slice();
      bitmap.close();
      if (i < warm) continue;
      times['sync-current'].push(t1 - t0); times['sync-two-stage'].push(t2 - t1); times['async-begin'].push(t4 - t3); times['async-poll'].push(pollMs); times['async-rafs'].push(polls);
      const count = (x, y) => { let n = 0; for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) n++; return n; };
      if (a && b) diffCurrentTwo += count(a, b) ? 1 : 0; if (b && c) diffTwoAsync += count(b, c) ? 1 : 0; if (a && c) diffCurrentAsync += count(a, c) ? 1 : 0; frames++;
    }
    for (const [k, v] of Object.entries(times)) row[k] = stats(v);
    row.framesDiffering = { currentVsTwoStage: diffCurrentTwo, twoStageVsAsync: diffTwoAsync, currentVsAsync: diffCurrentAsync, of: frames };
    reader.cancel();
    out.push(row);
  }
  return out;
};
