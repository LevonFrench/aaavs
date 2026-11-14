import { FlashGate, canvasProbeSampler } from '@viz/flash-gate.ts';
import { drawTitleInterstitial, loadTitleCardFont } from '@viz/title-interstitial.ts';
import { unknownTrack } from '@viz/track-info.ts';
// Browser half of tools/bench-shows.mjs (AAAVS). Bundled by esbuild with `@viz` aliased to a checkout's src/, so the same harness runs
// against the candidate and against a `--compare` baseline checkout. It imports nothing that a pre-instrumentation checkout lacks.
//
// It plays the part of the MPC host / the Player for the workers, the way src/mpc-host.ts does:
//  - one synthetic stereo signal (kick, snare, hat, bass, pad) analysed into AVS audio frames by the real AvsAudioAnalyser;
//  - requests paced by requestAnimationFrame at the display rate; a slot with a request outstanding skips the tick (a missed frame),
//    exactly like the host's `busy` flag;
//  - the media clock follows the wall clock, so a slow frame skips media time instead of slowing the music down;
//  - each returned bitmap is drawn on a visible canvas (the present) and closed.
// @ts-nocheck
import { AvsAudioAnalyser } from '@viz/avs/audio.ts';
import { MultiViewSession } from '@viz/multi-view-session.ts';
import { DEFAULT_PREFS } from '@viz/mpc-display.ts';
import { loadPresetBitmaps } from '@viz/mpc-bitmap-dependencies.ts';

function benchPresent(canvas,ctx){
  const gate=new FlashGate('limit',canvasProbeSampler({smoothingQuality:'medium'}));
  const card=document.createElement('canvas'),cc=card.getContext('2d',{alpha:false});
  const track={...unknownTrack(),title:'BENCH TRACK',artist:'Procedural signal'};void loadTitleCardFont(location.href);
  return (source,rect,media,title=true)=>{
    let shown=source;
    if(title){if(card.width!==source.width||card.height!==source.height){card.width=source.width;card.height=source.height;}cc.drawImage(source,0,0);drawTitleInterstitial(cc,track,1,card.width,card.height);shown=card;}
    gate.present(ctx,shown,now()/1000,()=>ctx.drawImage(shown,rect.x,rect.y,rect.w,rect.h));
  };
}
const SR = 44100;
const now = () => performance.now();
const epoch = () => performance.timeOrigin + performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The synthetic music: deterministic, rich enough that every band of the analyser moves. */
export function makeAudio(bpm) {
  const beat = 60 / bpm, an = new AvsAudioAnalyser();
  const L = new Float32Array(576), R = new Float32Array(576);
  const sample = (t, side) => {
    const bt = ((t - 0.37) % beat + beat) % beat, beatNo = Math.floor((t - 0.37) / beat), bar = Math.floor(beatNo / 4);
    const kick = bt < 0.16 ? Math.sin(2 * Math.PI * (48 + 70 * Math.exp(-bt * 28)) * bt) * Math.exp(-bt * 18) * 0.85 : 0;
    const sb = ((t - 0.37 - beat) % (2 * beat) + 2 * beat) % (2 * beat);
    const snare = sb < 0.12 ? (Math.sin(t * 91234.5 + side) * 0.6 + Math.sin(2 * Math.PI * 190 * sb)) * Math.exp(-sb * 26) * 0.35 : 0;
    const hb = (bt + beat / 2) % beat;
    const hat = hb < 0.035 ? Math.sin(t * 131071.3 + side * 3) * Math.exp(-hb * 110) * 0.22 : 0;
    const root = [55, 55, 65.4, 49][((bar % 4) + 4) % 4];
    const bass = Math.sin(2 * Math.PI * root * t) * 0.16 * (0.6 + 0.4 * Math.sin(2 * Math.PI * t * (bpm / 60) * 2));
    const trem = 0.6 + 0.4 * Math.sin(2 * Math.PI * 0.35 * t);
    const pad = (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 261.63 * t * (side ? 1.003 : 1)) + Math.sin(2 * Math.PI * 329.63 * t)) * 0.035 * trem;
    const lead = Math.sin(2 * Math.PI * (880 + 220 * Math.sin(t * 0.7)) * t) * 0.03 * (Math.floor(t * 4) % 2);
    return kick + snare + hat + bass + pad + lead;
  };
  return {
    /** The AVS frame and 1152-float PCM (left then right) of the 576-sample window ending at media time t. */
    at(t) {
      for (let i = 0; i < 576; i++) { const tt = t - (576 - i) / SR; L[i] = sample(tt, 0); R[i] = sample(tt, 1); }
      const frame = an.analyse({ left: L, right: R });
      const pcm = new Float32Array(1152); pcm.set(L); pcm.set(R, 576);
      return { frame, pcm };
    },
  };
}

function gpuInfo() {
  try {
    const c = document.createElement('canvas'), g = c.getContext('webgl2');
    const e = g.getExtension('WEBGL_debug_renderer_info');
    return g ? { vendor: e ? g.getParameter(e.UNMASKED_VENDOR_WEBGL) : g.getParameter(g.VENDOR), renderer: e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER) } : null;
  } catch { return null; }
}

function stage() {
  let c = document.getElementById('present');
  if (!c) { c = document.createElement('canvas'); c.id = 'present'; c.width = 1920; c.height = 1080; c.style.cssText = 'position:fixed;left:0;top:0;width:1920px;height:1080px'; document.body.append(c); }
  return c;
}

/** Fraction of lit samples in a rectangle of the present canvas (proves a plate drew something). */
function lit(ctx, r) {
  try {
    const w = Math.max(1, Math.floor(r.w)), h = Math.max(1, Math.floor(r.h));
    const d = ctx.getImageData(Math.floor(r.x), Math.floor(r.y), w, h).data;
    let n = 0, total = 0;
    for (let i = 0; i < d.length; i += 64) { total++; if (d[i] + d[i + 1] + d[i + 2] > 60) n++; }
    return n / Math.max(1, total);
  } catch { return -1; }
}

/**
 * Run worker slots concurrently for warmup + seconds. o = { seconds, warmup, perfMode, bpm, fps, slots: [{ root, file, plate, kind, width, height, scale, rect }] }.
 * A slot is one worker with its own pacing state (what the MPC host keeps per preset slot).
 */
async function runSlots(o) {
  const { seconds, warmup, perfMode = 0, bpm = 128, slots, minFrames = 0, pacing = 'timer', complete = true, fps = 60 } = o;
  const audio = makeAudio(bpm), BAR = 240 / bpm, S0 = 0.37 + 16 * BAR;
  const sceneBars = Math.max(8, Math.ceil((warmup + seconds * 3 + 6) / BAR)), S1 = S0 + sceneBars * BAR;
  const grid = { offset: 0.37, beatsPerBar: 4, bpm };
  const canvas = stage(), ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  const presentFrame=benchPresent(canvas,ctx);
  const ws = [];
  try {
    for (const s of slots) {
      const assets = new URL(`${s.root}/show-assets/`, location.href).href;
      const url = `${s.root}/${s.file}?assets=${encodeURIComponent(assets)}&scale=${s.scale ?? 1}${s.opt ? `&opt=${encodeURIComponent(s.opt)}` : ''}${s.query ? `&${s.query}` : ''}`;
      const w = { s, gen: 1, seq: 0, busy: false, sentAt: 0, replies: [], wake: null, frames: [], ticks: 0, missed: 0, first: null, loadMs: 0, error: null, renderer: null, size: null, bytes: 0, requests: 0, worker: null };
      const created = now();
      w.worker = new Worker(url, { type: 'module' });
      ws.push(w); // Register immediately so a failed fetch/load is cleaned up too.
      w.worker.onmessage = (e) => { w.replies.push([now(), e.data]); w.wake?.(); };
      w.worker.onerror = (e) => { w.error = e.message || 'worker error'; w.wake?.(); };
      w.next = (pred, timeout = 120000) => new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('timed out waiting for the worker')), timeout);
        const f = () => {
          if (w.error) { clearTimeout(timer); return rej(new Error(w.error)); }
          const i = w.replies.findIndex(([, d]) => pred(d));
          if (i >= 0) { clearTimeout(timer); return res(w.replies.splice(i, 1)[0]); }
          w.wake = f;
        };
        f();
      });
      const response = await fetch(s.presetUrl ?? `${s.root}/nerv-presets/${s.plate}.nerv`);
      if (!response.ok) throw new Error(`${s.plate}: preset HTTP ${response.status}`);
      const preset = await response.arrayBuffer();
      // the first frame's clock with the load, as src/mpc-host.ts sends it since phase 2 (older workers ignore the field)
      const first = S0 + 0.2, firstClock = { time: first, localTime: first - S0, progress: (first - S0) / (S1 - S0), bpm, seed: 7, grid, sceneStart: S0, sceneEnd: S1 };
      const bitmaps = s.kind === 'avs' && s.presetHash ? await loadPresetBitmaps(s.presetHash) : [];
      w.worker.postMessage({ type: 'load', generation: 1, preset, bitmaps, width: s.width, height: s.height, gpuLane: s.gpuLane ?? 'exact', ...(s.kind !== 'avs' ? { nerv: firstClock } : {}) }, [preset]);
      const [readyAt, ready] = await w.next((d) => d.type === 'ready' || d.type === 'error');
      if (ready.type === 'error') throw new Error(`${s.plate}: ${ready.message}`);
      w.loadMs = readyAt - created; w.renderer = ready.renderer ?? null;
      w.readyUnsupported = ready.unsupported ?? null;
    }
    const t0 = now(), warmEnd = t0 + warmup * 1000, softEnd = warmEnd + seconds * 1000, capEnd = warmEnd + seconds * 3000;
    let end = softEnd;
    const raf = [];
    let lastRaf = 0, tickMs = [];
    const onReply = (w) => {
      while (w.replies.length) {
        const [arrive, d] = w.replies.shift();
        if (d.type === 'error') { w.error = d.message; continue; }
        if (d.type !== 'frame') continue;
        w.renderer ??= d.presenter ?? null;
        const rtt = arrive - w.sentAt;
        const p0 = now();
        const r = w.s.rect;
        presentFrame(d.bitmap, r, arrive / 1000);
        const present = now() - p0;
        // completion: a 1-pixel readback forces the pixels of this frame to exist. Software GL (SwiftShader) runs the shaders on the CPU in the GPU
        // process, so without it the worker answers long before the frame is rendered and every time is meaningless.
        let done = null;
        if (complete) { ctx.getImageData(r.x + (r.w >> 1), r.y + (r.h >> 1), 1, 1); done = now() - w.sentAt; }
        w.size = [d.width, d.height];
        d.bitmap.close();
        if (w.first === null) w.first = rtt;
        if (w.sentAt >= warmEnd) {
          const ep = d.perf?.epoch;
          w.frames.push({ at: arrive - warmEnd, rtt, done, renderMs: d.renderMs, present, stages: d.perf ? d.perf.stages : null, upMB: d.perf?.bytes ? (d.perf.bytes['gl.upload.canvas'] ?? 0) / 1e6 : null, uploads: d.perf?.counts?.['gl.upload.canvas'] ?? null, reply: typeof ep === 'number' ? Math.max(0, performance.timeOrigin + arrive - ep) : null,
            fx: d.effectMs ?? null, up: d.uploadMs ?? null, enc: d.encodeSubmitMs ?? null, gpu: d.gpuMs ?? null, gpuLat: d.gpuLatencyMs ?? null,
            presenter: d.presenter ?? null, gpuEffectPasses: d.gpuEffectPasses ?? null, gpuEffectComponents: d.gpuEffectComponents ?? null, gpuEffectPlan: d.gpuEffectPlan ?? null,
            gpuLane: w.s.gpuLane ?? 'exact', gpuError: d.gpuError ?? null, unsupported: d.unsupported ?? null });
        }
        w.busy = false;
      }
    };
    for (const w of ws) w.wake = () => {
      try { onReply(w); } catch (error) { w.error = error instanceof Error ? error.message : String(error); }
    };
    await new Promise((resolve, reject) => {
      const tick = (ts) => {
        try {
          const n = now();
          if (pacing === 'raf' && lastRaf && n >= warmEnd) raf.push(ts - lastRaf);
          lastRaf = ts;
          // the run ends after `seconds`, or later (up to 3x) until every slot has delivered `minFrames` frames
          if (n >= softEnd && end === softEnd && n < capEnd && ws.some((w) => w.frames.length < minFrames)) end = capEnd;
          if (end === capEnd && ws.every((w) => w.frames.length >= minFrames)) end = n;
          const media = S0 + 0.2 + (n - t0) / 1000;
          const a = audio.at(media);
          for (const w of ws) onReply(w);
          const failed = ws.find((w) => w.error);
          if (failed) return reject(new Error(`${failed.s.plate}: ${failed.error}`));
          if (n < end) {
            for (const w of ws) {
              if (n >= warmEnd) w.ticks++;
              if (w.busy) { if (n >= warmEnd) w.missed++; continue; }
              const localTime = media - S0;
              const clock = { time: media, localTime, progress: localTime / (S1 - S0), bpm, seed: 7, grid, sceneStart: S0, sceneEnd: S1 };
              const pcm = a.pcm.slice().buffer;
              const msg = { type: 'render', generation: 1, sequence: ++w.seq, pcm, audio: a.frame, width: w.s.width, height: w.s.height };
              if (w.s.kind !== 'avs') msg.nerv = clock;
              if (perfMode > 0 && w.s.kind !== 'avs') msg.perf = { mode: perfMode, sent: epoch() };
              w.busy = true; w.sentAt = now();
              if (n >= warmEnd) { w.requests++; w.bytes += pcm.byteLength + 4 * 576 + 256; }
              w.worker.postMessage(msg, [pcm]);
            }
          }
          tickMs.push(now() - n);
          if (n >= end && ws.every((w) => !w.busy)) return resolve();
          if (n > end + 60000) return reject(new Error('Timed out draining worker frames'));
          schedule();
        } catch (error) { reject(error); }
      };
      // 'raf' paces like the host (real display vsync: headed or real-GPU runs); 'timer' is a 60 Hz timer for headless software-GL runs,
      // where the compositor produces frames at an arbitrary rate
      let nextAt = now();
      const schedule = () => {
        if (pacing === 'raf') return requestAnimationFrame(tick);
        nextAt += 1000 / fps;
        const n = now();
        if (nextAt < n - 4000 / fps) nextAt = n;
        setTimeout(() => tick(now()), Math.max(0, nextAt - n));
      };
      schedule();
    });
    const wall = Math.max(0.001, (now() - warmEnd) / 1000);
    const out = ws.map((w) => ({ plate: w.s.plate, kind: w.s.kind, width: w.s.width, height: w.s.height, scale: w.s.scale ?? 1, loadMs: w.loadMs, firstMs: w.first, renderer: w.renderer, replySize: w.size,
      gpuLane: w.s.gpuLane ?? 'exact', readyUnsupported: w.readyUnsupported,
      ticks: w.ticks, missed: w.missed, requests: w.requests, bytes: w.bytes, error: w.error, lit: lit(ctx, w.s.rect), frames: w.frames }));
    return { workers: out, raf, tickMs: tickMs.slice(-Math.max(10, raf.length)), seconds: wall, gpu: gpuInfo() };
  } finally {
    for (const w of ws) {
      w.worker.terminate();
      for (const [, reply] of w.replies) reply.bitmap?.close();
    }
  }
}

// ------------------------------------------------------------------ real Multiview
class ProbeWorker {
  constructor(url, probe) {
    this.w = new Worker(url, { type: 'module' });
    this.probe = probe; this.sent = new Map(); this.id = probe.workers.length; this.plate = '?';
    probe.workers.push({ id: this.id, plate: '?', frames: [], live: true });
  }
  postMessage(m, t) {
    if (m.type === 'load') { try { this.plate = JSON.parse(new TextDecoder().decode(m.preset)).scene; this.probe.workers[this.id].plate = this.plate; } catch {} }
    if (m.type === 'render') this.sent.set(m.sequence, now());
    this.w.postMessage(m, t);
  }
  set onmessage(fn) {
    this.w.onmessage = (e) => {
      const d = e.data;
      if (d?.type === 'frame') {
        const s = this.sent.get(d.sequence);
        if (s !== undefined) { this.sent.delete(d.sequence); if (this.probe.measuring) this.probe.workers[this.id].frames.push({ rtt: now() - s, renderMs: d.renderMs, at: now() }); }
      }
      fn(e);
    };
  }
  set onerror(fn) { this.w.onerror = fn; }
  terminate() { this.probe.workers[this.id].live = false; this.w.terminate(); }
}

/** The real MultiViewSession (lane clock, runtime, compositor) with its real Canvas2D NERV workers, driven like the host's frame loop. */
async function runMultiview(o) {
  const { root, plates, count, layout, seconds, warmup, bpm = 120, quality = 'high', pacing = 'timer', complete = true, fps = 60 } = o;
  const audio = makeAudio(bpm);
  const catalog = plates.map((plate, i) => ({ id: plate, name: plate, fileName: `${plate}.nerv`, sha256: (i + 1).toString(16).padStart(64, '0'), bytes: 60, url: '', parserStatus: 'lossless', autoEligible: true, kind: 'nerv', scene: plate }));
  const canvas = stage(), ctx = canvas.getContext('2d', { alpha: false });
  const presentFrame=benchPresent(canvas,ctx);
  const probe = { workers: [], measuring: false };
  const fails = new Set(), log = [];
  let latest = audio.at(40).frame, pcm = audio.at(40).pcm, presents = [], completes = [], presentCount = 0, surfaceSize = null;
  const t0 = now(), startMedia = 40;
  const position = () => startMedia + (now() - t0) / 1000;
  const store = new Map();
  const session = new MultiViewSession({
    catalog: () => catalog,
    presets: async (p) => new Uint8Array(await (await fetch(`${root}/nerv-presets/${p.fileName}`)).arrayBuffer()),
    bitmaps: async () => [],
    worker: (url) => new ProbeWorker(`${root}/${url}`, probe),
    view: () => ({ width: 1920, height: 1080, dpr: 1 }),
    display: () => ({ ...DEFAULT_PREFS, quality }),
    audio: () => latest, pcm: () => pcm,
    position, duration: () => 300, playing: () => true, visible: () => true, reducedMotion: () => false,
    mode: () => {}, announce: (t) => log.push(t), failed: (i) => fails.add(i), failures: () => fails,
    present: (surface) => {
      const p0 = now();
      if (canvas.width !== 1920) canvas.width = 1920;
      presentFrame(surface,{x:0,y:0,w:1920,h:1080},position());
      const d = now() - p0;
      if (complete) { ctx.getImageData(960, 540, 1, 1); const c = now() - p0 - d; if (probe.measuring) completes.push(c); }
      surfaceSize = [surface.width, surface.height];
      presentCount++; if (probe.measuring) presents.push(d);
    },
    storage: () => ({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) }),
    now,
  });
  const plan = session.plan;
  const panes = plan.panes.map((p) => ({ ...p, bars: 128, phaseBars: 0, auto: true, shuffle: false, source: null }));
  session.apply({ ...plan, count, layout, panes, source: { kind: 'all-presets' }, gutter: 4, avoidDuplicates: true });
  session.enable(true);
  // split the main-thread cost of a tick: the runtime's tick (lane clock, render requests, commits) against the compositor's draw
  const split = { tick: [], compose: [], images: [] };
  const wrap = (obj, name, bucket) => { const f = obj[name].bind(obj); obj[name] = (...a) => { const t = now(); const r = f(...a); if (probe.measuring) split[bucket].push(now() - t); return r; }; };
  wrap(session.runtime, 'tick', 'tick'); wrap(session.runtime, 'images', 'images'); wrap(session.compositor, 'draw', 'compose');
  const raf = [], frameMs = [], ages = [];
  let lastRaf = 0, measureFrom = Infinity;
  const ready = () => session.runtime && session.runtime.lanes.slice(0, count).every((l) => l.current?.bitmap);
  const tStart = now();
  await new Promise((resolve, reject) => {
    const tick = (ts) => {
      const n = now();
      if (n - tStart > 120000) return reject(new Error(`multiview panes did not load: ${JSON.stringify(log)}`));
      const a = audio.at(position());
      latest = a.frame; pcm = a.pcm; session.feed(a.frame);
      if (!probe.measuring && ready() && n - tStart > warmup * 1000) { probe.measuring = true; measureFrom = n; presents.length = 0; probe.workers.forEach((w) => { w.frames.length = 0; }); }
      const f0 = now();
      session.frame(n);
      const f1 = now(); // the whole tick: with completion on it includes the wait for the composite's pixels, which lands in drawImage or in the readback depending on the canvas's mode
      if (probe.measuring) {
        if (pacing === 'raf' && lastRaf) raf.push(ts - lastRaf);
        frameMs.push(f1 - f0);
        const age = session.frameAge; if (age !== null) ages.push(age);
      }
      lastRaf = ts;
      if (probe.measuring && n - measureFrom >= seconds * 1000) return resolve();
      schedule();
    };
    let nextAt = now();
    const schedule = () => {
      if (pacing === 'raf') return requestAnimationFrame(tick);
      nextAt += 1000 / fps;
      const n = now();
      if (nextAt < n - 4000 / fps) nextAt = n;
      setTimeout(() => tick(now()), Math.max(0, nextAt - n));
    };
    schedule();
  });
  const wall = (now() - measureFrom) / 1000;
  const info = { plates: probe.workers.filter((w) => w.live).map((w) => w.plate), log: log.slice(-6), failed: [...fails] };
  const workers = probe.workers.filter((w) => w.live).map((w) => ({ plate: w.plate, frames: w.frames }));
  const result = { workers, split, presents, completes, presentCount, wall, raf, frameMs, ages, surface: surfaceSize, info, gpu: gpuInfo() };
  session.close();
  return result;
}

/**
 * Instrumentation identity in the NERV preset dialect: the same messages (fixed media times, the same audio frames) through a fresh worker three
 * times with stage timing off, CPU timestamps and GPU-synchronised, and once more off (the renderer's own run-to-run noise); the last frames are
 * compared pixel by pixel.
 */
async function identity(o) {
  const { root, plate, width, height, scale = 1, frames = 10, bpm = 128 } = o;
  const audio = makeAudio(bpm), BAR = 240 / bpm, S0 = 0.37 + 16 * BAR, S1 = S0 + 8 * BAR, grid = { offset: 0.37, beatsPerBar: 4, bpm };
  const feed = [];
  for (let k = 0; k < frames; k++) { const media = S0 + 3 + k / 60, a = audio.at(media); feed.push({ media, frame: a.frame, pcm: a.pcm }); }
  const assets = new URL(`${root}/show-assets/`, location.href).href;
  const preset = await (await fetch(`${root}/nerv-presets/${plate}.nerv`)).arrayBuffer();
  const pixels = {};
  for (const [label, mode] of [['off', 0], ['cpu', 1], ['sync', 2], ['off2', 0]]) {
    const w = new Worker(`${root}/show-render.worker.js?assets=${encodeURIComponent(assets)}&scale=${scale}`, { type: 'module' });
    const replies = []; let wake = null;
    w.onmessage = (e) => { replies.push(e.data); wake?.(); };
    const next = (pred) => new Promise((res) => { const f = () => { const i = replies.findIndex(pred); if (i >= 0) res(replies.splice(i, 1)[0]); else wake = f; }; f(); });
    w.postMessage({ type: 'load', generation: 1, preset: preset.slice(0), bitmaps: [], width, height, gpuLane: 'exact' });
    const ready = await next((d) => d.type === 'ready' || d.type === 'error');
    if (ready.type !== 'ready') throw new Error(`${plate}: ${ready.message}`);
    let last = null, stages = 0;
    for (let k = 0; k < frames; k++) {
      const m = feed[k], localTime = m.media - S0;
      const msg = { type: 'render', generation: 1, sequence: k + 1, pcm: m.pcm.slice().buffer, audio: m.frame, width, height,
        nerv: { time: m.media, localTime, progress: localTime / (S1 - S0), bpm, seed: 7, grid, sceneStart: S0, sceneEnd: S1 }, ...(mode ? { perf: { mode, sent: epoch() } } : {}) };
      w.postMessage(msg, [msg.pcm]);
      const r = await next((d) => d.type === 'frame' || d.type === 'error');
      if (r.type === 'error') throw new Error(r.message);
      if (r.perf) stages = Object.keys(r.perf.stages).length;
      last?.close(); last = r.bitmap;
    }
    const cv = new OffscreenCanvas(last.width, last.height), g = cv.getContext('2d');
    g.drawImage(last, 0, 0); last.close();
    pixels[label] = { data: g.getImageData(0, 0, cv.width, cv.height).data, stages };
    w.terminate();
  }
  const cmp = (a, b) => { const A = pixels[a].data, B = pixels[b].data; let max = 0, off = 0; for (let i = 0; i < A.length; i += 4) { const d = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2])); if (d > max) max = d; if (d > 0) off++; } return { max, offPct: 100 * off / (A.length / 4) }; };
  return { plate, size: `${width}x${height}`, noise: cmp('off', 'off2'), cpu: cmp('off', 'cpu'), sync: cmp('off', 'sync'), stages: [pixels.cpu.stages, pixels.sync.stages], plainStages: pixels.off.stages };
}

/**
 * Pixel identity across checkouts, in the NERV preset dialect the hosts use: the same messages (fixed media times, the same audio frames) through
 * fresh workers of each side (`roots`, e.g. ['/cand', '/base']), a second baseline run as the renderer's own noise floor, and optionally
 *  - `previous`: a crossfade (the NervPlaybackFrame carries previousScene and a blend running through the captured frames), and
 *  - `warm`: warm reuse: the candidate worker first loads and renders the plate `warm`, then takes a second 'load' (a new generation) for `plate`,
 *    which must render exactly what a fresh worker renders.
 * Captured frames (indices in `capture`, default first, middle and last) are compared pixel by pixel.
 */
async function pixelAB(o) {
  const { roots, opts = [], queries = [], plate, width, height, scale = 1, frames = 8, bpm = 128, previous = null, warm = null, warmFrames = 6, t0 = 3, step = 1 / 60 } = o;
  const capture = o.capture === 'all' ? Array.from({ length: frames }, (_, k) => k) : o.capture ?? [0, frames >> 1, frames - 1];
  const audio = makeAudio(bpm), BAR = 240 / bpm, S0 = 0.37 + 16 * BAR, S1 = S0 + 8 * BAR, PS0 = S0 - 8 * BAR, grid = { offset: 0.37, beatsPerBar: 4, bpm };
  const fade = 2;
  const clockAt = (media, prev) => {
    const localTime = media - S0;
    const c = { time: media, localTime, progress: localTime / (S1 - S0), bpm, seed: 7, grid, sceneStart: S0, sceneEnd: S1, transitionMode: 1, transitionSeed: 1234 };
    if (prev) Object.assign(c, { previousScene: prev, previousTime: media, previousLocalTime: media - PS0, previousSceneStart: PS0, previousSceneEnd: S0,
      blend: Math.min(1, Math.max(0, localTime / fade)), fadeSeconds: fade, transitionBeats: 4, transitionBoundary: 1, transitionAccent: 1, transitionReduced: false });
    return c;
  };
  // a crossfade is sampled inside the fade; a plain run at t0 s into the scene
  const start = previous ? S0 + 0.1 : S0 + t0;
  const feed = [];
  for (let k = 0; k < frames; k++) { const media = start + k * step, a = audio.at(media); feed.push({ media, frame: a.frame, pcm: a.pcm }); }
  const presetOf = async (root, p) => (await fetch(`${root}/nerv-presets/${p}.nerv`)).arrayBuffer();
  /** One worker; `loads` = [{ plate, frames: [{ media, frame, pcm }], prev }] in order; returns the captured frames of the last load. */
  async function run(root, loads) {
    const assets = new URL(`${root}/show-assets/`, location.href).href, opt = opts[roots.indexOf(root)], query = queries[roots.indexOf(root)];
    const w = new Worker(`${root}/show-render.worker.js?assets=${encodeURIComponent(assets)}&scale=${scale}${opt ? `&opt=${encodeURIComponent(opt)}` : ''}${query ? `&${query}` : ''}`, { type: 'module' });
    const replies = []; let wake = null;
    w.onmessage = (e) => { replies.push(e.data); wake?.(); };
    w.onerror = (e) => { replies.push({ type: 'error', message: e.message || 'worker error' }); wake?.(); };
    const next = (pred) => new Promise((res) => { const f = () => { const i = replies.findIndex(pred); if (i >= 0) res(replies.splice(i, 1)[0]); else wake = f; }; f(); });
    let seq = 0, out = [], renderer = null;
    try {
      for (let g = 0; g < loads.length; g++) {
        const L = loads[g], gen = g + 1, last = g === loads.length - 1;
        if (g > 0) w.postMessage({ type: 'park', generation: g }); // what the host sends before it reuses a worker (src/mpc-host.ts spare)
        w.postMessage({ type: 'load', generation: gen, preset: await presetOf(root, L.plate), bitmaps: [], width, height, gpuLane: 'exact', nerv: clockAt(L.frames[0].media, L.prev) });
        const ready = await next((d) => (d.type === 'ready' || d.type === 'error') && (d.generation === gen || d.generation === undefined));
        if (ready.type !== 'ready') throw new Error(`${root} ${L.plate}: ${ready.message}`);
        renderer = ready.renderer ?? null;
        for (let k = 0; k < L.frames.length; k++) {
          const m = L.frames[k];
          const msg = { type: 'render', generation: gen, sequence: ++seq, pcm: m.pcm.slice().buffer, audio: m.frame, width, height, nerv: clockAt(m.media, L.prev) };
          w.postMessage(msg, [msg.pcm]);
          const r = await next((d) => (d.type === 'frame' && d.generation === gen) || d.type === 'error');
          if (r.type === 'error') throw new Error(`${root} ${L.plate}: ${r.message}`);
          if (last && capture.includes(k)) {
            const cv = new OffscreenCanvas(r.bitmap.width, r.bitmap.height), g2 = cv.getContext('2d');
            g2.drawImage(r.bitmap, 0, 0);
            out.push(g2.getImageData(0, 0, cv.width, cv.height).data);
          }
          r.bitmap.close();
        }
      }
    } finally { w.terminate(); }
    return { frames: out, renderer };
  }
  const cmp = (A, B) => {
    let max = 0, off = 0, n = 0;
    for (let f = 0; f < Math.min(A.frames.length, B.frames.length); f++) {
      const a = A.frames[f], b = B.frames[f];
      if (a.length !== b.length) return { max: 255, offPct: 100, sizeMismatch: true };
      for (let i = 0; i < a.length; i += 4) { const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])); if (d > max) max = d; if (d > 0) off++; n++; }
    }
    return { max, offPct: 100 * off / Math.max(1, n) };
  };
  const [cand, base] = roots;
  const main = [{ plate, frames: feed, prev: previous }];
  const b1 = await run(base, main), b2 = await run(base, main), c1 = await run(cand, main);
  // the closer of the two baseline runs: six plates are not bit-exact from one run to the next (docs/PERFORMANCE.md section 4)
  const closer = (x) => { const p = cmp(x, b1), q = cmp(x, b2); return p.max < q.max || (p.max === q.max && p.offPct <= q.offPct) ? p : q; };
  const result = { plate, size: `${width}x${height}`, scale, frames, capture, previous, warm, renderer: [c1.renderer, b1.renderer],
    noise: cmp(b1, b2), candVsBase: closer(c1) };
  if (warm) {
    const warmFeed = [];
    for (let k = 0; k < warmFrames; k++) { const media = S0 + 1 + k / 60, a = audio.at(media); warmFeed.push({ media, frame: a.frame, pcm: a.pcm }); }
    const cw = await run(cand, [{ plate: warm, frames: warmFeed, prev: null }, ...main]);
    // a warm worker must render what a fresh one does: exactly on the deterministic plates, within the renderer's own noise on the others
    const p = cmp(cw, c1), q = closer(cw);
    result.warmVsFresh = p.max <= q.max ? p : q; result.warmVsBase = q;
  }
  return result;
}

/**
 * The byte-exactness of the staged Layer2D upload (src/show/gl.ts srgbDecodePass) on this GPU: every 8-bit code (in R, G and B, with several alphas) goes into an RGBA8
 * texture, through the Layer2D decode shader into an SRGB8_ALPHA8 framebuffer (hardware sRGB encode on write), and is read back through
 * a second pass that samples the sRGB texture and re-encodes nothing: the bytes stored in the sRGB texture must equal the input.
 */
function srgbCheck() {
  const c = new OffscreenCanvas(256, 4), gl = c.getContext('webgl2');
  if (!gl) return { error: 'no WebGL2' };
  const input = new Uint8Array(256 * 4 * 4);
  const alphas = [255, 128, 7, 0];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 256; x++) { const i = (y * 256 + x) * 4; input[i] = x; input[i + 1] = 255 - x; input[i + 2] = (x * 37) & 255; input[i + 3] = alphas[y]; }
  const tex = (internal, data) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, internal, 256, 4); if (data) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 4, gl.RGBA, gl.UNSIGNED_BYTE, data); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); return t; };
  const src = tex(gl.RGBA8, input), dst = tex(gl.SRGB8_ALPHA8, null);
  const prog = (fs) => { const p = gl.createProgram(); for (const [type, text] of [[gl.VERTEX_SHADER, '#version 300 es\nin vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }'], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(p, s); } gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p); return p; };
  // the same decode as srgbDecodePass in src/show/gl.ts
  const decode = prog(`#version 300 es
    precision highp float; precision highp int; uniform sampler2D src; out vec4 fragColor;
    void main() {
      vec4 c = texelFetch(src, ivec2(gl_FragCoord.xy), 0);
      vec3 lo = c.rgb / 12.92, hi = pow((c.rgb + 0.055) / 1.055, vec3(2.4));
      fragColor = vec4(mix(hi, lo, vec3(lessThanEqual(c.rgb, vec3(0.04045)))), c.a);
    }`);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
  gl.viewport(0, 0, 256, 4); gl.useProgram(decode); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src); gl.uniform1i(gl.getUniformLocation(decode, 'src'), 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  // read the stored sRGB bytes: readPixels of an sRGB attachment returns the stored (encoded) values
  const out = new Uint8Array(256 * 4 * 4); gl.readPixels(0, 0, 256, 4, gl.RGBA, gl.UNSIGNED_BYTE, out);
  let bad = 0, first = null;
  for (let i = 0; i < out.length; i++) if (out[i] !== input[i]) { bad++; first ??= { index: i >> 2, channel: i & 3, in: input[i], out: out[i] }; }
  return { values: out.length, mismatches: bad, first, gl: gpuInfo() };
}

/**
 * Where the staged Layer2D upload's last-bit differences come from: a 2D canvas holding every (value, alpha) pair (stored premultiplied)
 * is uploaded unpremultiplied into an SRGB8_ALPHA8 texture (the direct path) and into an RGBA8 texture (the staging copy), and premultiplied
 * into RGBA8 (a plain copy of the stored bytes). Reports how many unpremultiplied channel bytes differ between the two paths, whether alpha
 * differs, and how many a set of textbook unpremultiply formulas would get wrong against the direct path.
 */
function unpremulProbe() {
  const cv = new OffscreenCanvas(256, 256), g = cv.getContext('2d'), img = new ImageData(256, 256);
  for (let a = 0; a < 256; a++) for (let v = 0; v < 256; v++) { const i = (a * 256 + v) * 4; img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = 255 - v; img.data[i + 3] = a; }
  g.putImageData(img, 0, 0);
  const gl = new OffscreenCanvas(4, 4).getContext('webgl2');
  const read = (internal, premul) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, internal, 256, 256);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premul); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const out = new Uint8Array(256 * 256 * 4); gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, out); return out;
  };
  const direct = read(gl.SRGB8_ALPHA8, false), staged = read(gl.RGBA8, false), premul = read(gl.RGBA8, true);
  const F = Math.fround, formulas = {
    floor: (p, a) => Math.floor(p * 255 / a), round: (p, a) => Math.round(p * 255 / a),
    f32: (p, a) => Math.round(F(F(F(p / 255) / F(a / 255)) * 255)), f32recip: (p, a) => Math.round(F(F(F(p / 255) * F(1 / F(a / 255))) * 255)),
  };
  const res = { channels: 0, stagedVsDirect: 0, alphaDiffers: 0, formulasVsDirect: {} };
  for (const k of Object.keys(formulas)) res.formulasVsDirect[k] = 0;
  for (let i = 0; i < premul.length; i += 4) {
    if (staged[i + 3] !== direct[i + 3] || premul[i + 3] !== direct[i + 3]) res.alphaDiffers++;
    for (let c = 0; c < 3; c++) {
      res.channels++;
      if (staged[i + c] !== direct[i + c]) res.stagedVsDirect++;
      const a = premul[i + 3];
      for (const [k, f] of Object.entries(formulas)) if ((a ? Math.min(255, f(premul[i + c], a)) : 0) !== direct[i + c]) res.formulasVsDirect[k]++;
    }
  }
  return { ...res, gl: gpuInfo() };
}

/**
 * The preset-change hitch, as the host does it: plate A is the active slot (one request per display tick), then plate B is prepared in a
 * fresh worker (`mode: 'fresh'`, the phase 1 host) or in a parked warm worker that last showed plate `spareFrom` (`mode: 'spare'`, what
 * src/mpc-host.ts does since phase 2). A keeps rendering while B loads; B renders once it is ready, like the host's prepared slot, and the
 * switch completes at B's first frame. Reports load (switch to ready), first (ready to B's first frame), switch (total), A's frame times
 * before and during the switch (the hitch the viewer sees), and B's first frames after it.
 */
async function runSwitch(o) {
  const { root, opt = '', query = '', a, b, spareFrom = a, mode = 'fresh', width, height, scale = 1, warmup = 2, after = 1.5, bpm = 128, pacing = 'timer', complete = true, fps = 60 } = o;
  const audio = makeAudio(bpm), BAR = 240 / bpm, S0 = 0.37 + 16 * BAR, S1 = S0 + 8 * BAR, grid = { offset: 0.37, beatsPerBar: 4, bpm };
  const canvas = stage(), ctx = canvas.getContext('2d', { alpha: false });
  const assets = new URL(`${root}/show-assets/`, location.href).href;
  const url = `${root}/show-render.worker.js?assets=${encodeURIComponent(assets)}&scale=${scale}${opt ? `&opt=${encodeURIComponent(opt)}` : ''}${query ? `&${query}` : ''}`;
  const presetOf = async (p) => (await fetch(`${root}/nerv-presets/${p}.nerv`)).arrayBuffer();
  const make = (worker) => {
    const s = { worker: worker ?? new Worker(url, { type: 'module' }), replies: [], wake: null, gen: 0, seq: 0, busy: false, sentAt: 0 };
    s.worker.onmessage = (e) => { s.replies.push([now(), e.data]); s.wake?.(); };
    s.worker.onerror = (e) => { s.replies.push([now(), { type: 'error', message: e.message || 'worker error' }]); s.wake?.(); };
    s.next = (pred) => new Promise((res) => { const f = () => { const i = s.replies.findIndex(([, d]) => pred(d)); if (i >= 0) { s.wake = null; res(s.replies.splice(i, 1)[0]); } else s.wake = f; }; f(); });
    return s;
  };
  const clock0 = (media) => ({ time: media, localTime: media - S0, progress: (media - S0) / (S1 - S0), bpm, seed: 7, grid, sceneStart: S0, sceneEnd: S1 });
  const load = async (s, plate, media = S0 + 2) => { s.gen++; s.worker.postMessage({ type: 'load', generation: s.gen, preset: await presetOf(plate), bitmaps: [], width, height, gpuLane: 'exact', nerv: clock0(media) }); };
  const request = (s, media) => {
    const a2 = audio.at(media), localTime = media - S0;
    const msg = { type: 'render', generation: s.gen, sequence: ++s.seq, pcm: a2.pcm.slice().buffer, audio: a2.frame, width, height, nerv: { time: media, localTime, progress: localTime / (S1 - S0), bpm, seed: 7, grid, sceneStart: S0, sceneEnd: S1 } };
    s.busy = true; s.sentAt = now(); s.worker.postMessage(msg, [msg.pcm]);
  };
  // the spare: a worker that showed another plate for a moment and was parked, as the host leaves it after a change
  let spare = null;
  if (mode === 'spare') {
    spare = make();
    await load(spare, spareFrom);
    await spare.next((d) => d.type === 'ready' || d.type === 'error');
    for (let k = 0; k < 3; k++) { request(spare, S0 + 1 + k / 60); const [, d] = await spare.next((x) => x.type === 'frame' || x.type === 'error'); if (d.type === 'error') throw new Error(d.message); d.bitmap.close(); }
    spare.busy = false; spare.worker.postMessage({ type: 'park', generation: spare.gen });
  }
  const A = make();
  await load(A, a);
  const [, readyA] = await A.next((d) => d.type === 'ready' || d.type === 'error');
  if (readyA.type === 'error') throw new Error(readyA.message);
  const t0 = now(), media0 = S0 + 2;
  let B = null, switchAt = 0, readyAt = 0, firstAt = 0, done = 0, error = null;
  const aBefore = [], aDuring = [], bAfter = [];
  await new Promise((resolve) => {
    const onReplies = (s, isA, n) => {
      while (s.replies.length) {
        const [arrive, d] = s.replies.shift();
        if (d.type === 'error') { error = d.message; continue; }
        if (d.type === 'ready') { if (!isA && d.generation === s.gen) readyAt = arrive; continue; }
        if (d.type !== 'frame') continue;
        const rtt = arrive - s.sentAt;
        ctx.drawImage(d.bitmap, 0, 0, 1920, 1080); if (complete) ctx.getImageData(960, 540, 1, 1);
        const total = now() - s.sentAt;
        d.bitmap.close(); s.busy = false;
        if (isA) (switchAt ? (firstAt ? null : aDuring) : n >= t0 + warmup * 1000 * 0.5 ? aBefore : null)?.push(total);
        else if (d.generation === s.gen) { if (!firstAt) firstAt = arrive; else bAfter.push(total); }
        void rtt;
      }
    };
    let nextAt = now();
    const tick = async () => {
      const n = now(), media = media0 + (n - t0) / 1000;
      onReplies(A, true, n); if (B) onReplies(B, false, n);
      if (error || n - t0 > 120000) return resolve();
      if (!switchAt && n >= t0 + warmup * 1000) { switchAt = now(); B = spare ?? make(); if (spare) { B.replies.length = 0; } load(B, b); }
      if (!firstAt && !A.busy) request(A, media);
      if (B && readyAt && !B.busy && (!firstAt || now() - firstAt < after * 1000)) request(B, media);
      if (firstAt && now() - firstAt >= after * 1000 && !B.busy) return resolve();
      schedule();
    };
    const schedule = () => {
      if (pacing === 'raf') return requestAnimationFrame(tick);
      nextAt += 1000 / fps; const n = now(); if (nextAt < n - 4000 / fps) nextAt = n;
      setTimeout(tick, Math.max(0, nextAt - n));
    };
    schedule();
  });
  for (const s of [A, B, spare]) s?.worker.terminate();
  if (error) throw new Error(error);
  const st = (v) => { const s = [...v].sort((x, y) => x - y); return { n: s.length, p50: s[s.length >> 1] ?? 0, p95: s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)] ?? 0, max: s.at(-1) ?? 0 }; };
  return { a, b, mode, size: `${width}x${height}`, loadMs: readyAt - switchAt, firstMs: firstAt - readyAt, switchMs: firstAt - switchAt,
    aBefore: st(aBefore), aDuring: st(aDuring), bAfter: st(bAfter) };
}

window.bench = { runSlots, runMultiview, identity, pixelAB, srgbCheck, unpremulProbe, runSwitch, gpuInfo, sleep };
window.benchReady = true;
