import { prepareFontVariations } from './show/font-library.ts';
/** Show render worker (AAAVS):
 * Two dialects: the show dialect of src/show/protocol.ts (a whole song map, still renderer) and the NERV preset dialect of
 * src/avs-worker-protocol.ts ('load' a .nerv preset, 'render' with a NervPlaybackFrame and an AvsAudioFrame), which the MPC
 * host and the shared Player use for NERV presets when the show engine is on (src/scene-host.ts nervEngine). In the
 * preset dialect the analysis is the live fallback over a window around the scene (src/show/preset-window.ts); if WebGL2
 * or the engine cannot start, the worker falls back to the Canvas2D NERV renderer (src/nerv-legacy-render.ts).
 * the port of bizarro/evangelion's engine (MIT, see THIRD-PARTY-NERV.txt) rendering
 * the NERV show with WebGL2 (three.js, HalfFloat linear HDR, upstream post chain) into an OffscreenCanvas.
 * Output size is 1920x1080 times the scale in the worker URL (`?scale=2` = 3840x2160); a scale change restarts the worker.
 * Frames are pure functions of media time, seed and the song map: a seek simply renders the new time.
 * Dialects: src/show/protocol.ts (show-init / show-render). */
import { Engine, type TimelineEntry } from './show/engine.ts';
import { AudioData } from './show/audio.ts';
import { PW, PH, SCALE, setShowScale } from './show/gl.ts';
import { setAssetBase } from './show/canvas.ts';
import { planShow, type PlannedPlate } from './show/plan.ts';
import { validateShowRequest, type ShowAudioMessage, type ShowInitMessage, type ShowPlanEntry, type ShowRenderMessage } from './show/protocol.ts';
import { LiveAudioData } from './show/live.ts';
import type { PresetEntry } from './show/preset-window.ts';
import { loadEngineFonts } from './show/engine.ts';
import type { AvsWorkerRequest, AvsWorkerRenderMessage, NervPlaybackFrame } from './avs-worker-protocol.ts';
import { parseShowPreset, type ShowPreset } from './show-preset.ts';
import { showPresetEntry, showPresetWindow, type ShowPresetEntry } from './show/preset-dispatch.ts';
import { createNervLegacyRenderer, drawNervTransition, validateNervClock, NERV_SILENCE, type NervTransitionCache } from './nerv-legacy-render.ts';
import { HARD_MAX_EDGE, HARD_MAX_PIXELS, fitWithin } from './render-resolution.ts';
import { ShowScaleSwitch } from './show/scale-switch.ts';
import { NERV_SCENE_CLASSES, NERV_SHOW, type NervPlateId } from './shows/nerv/index.ts';
import { SHOW_DEFS, isShowId, type ShowId } from './shows/defs.ts';
import { SHOW_SCENES } from './shows/scenes.ts';
import { validateSongMap } from './song-map/validate.ts';
import { synthesizeWave } from './song-map/synth-wave.ts';
import { PERF, perfAdd, perfBegin, perfConfigure, perfEnd, perfNow, perfTake } from './perf-worker.ts';
import { epochNow, parsePerfMode, type PerfMode } from './perf-trace.ts';
import { receiveShowPack } from './show/pack-registry.ts';
import { receiveShowTrack, retrackEntries, showTrack, trackLyrics, withTrack, type ShowTrack } from './show/track-registry.ts';
import { OPT } from './show/opt.ts';
import { GpuTransition, gpuTransitionSupported } from './show/gpu-transition.ts';
import { resolveTransitionMode } from './mpc-transition.ts';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

const canvas = new OffscreenCanvas(PW, PH);
let contextLost = false;
for (const type of ['webglcontextlost', 'webglcontextrestored']) canvas.addEventListener(type, event => {
  event.preventDefault(); contextLost = true;
  scope.postMessage({ type: 'error', generation: presetGen >= 0 ? presetGen : generation, fatal: true, code: 'context-lost', message: type === 'webglcontextlost' ? 'WebGL context lost; restarting renderer' : 'WebGL context restored; restarting renderer' });
});
let engine: Engine | null = null;
let entries: TimelineEntry[] = [];
let generation = -1;
let queue: Promise<void> = Promise.resolve();
let verbose = false;
let live: LiveAudioData | null = null;
const debug = (s: string) => { if (verbose) console.info('[show worker]', s); };
/** Stage timing (src/perf-worker.ts, docs/PERFORMANCE.md): off unless the worker URL has ?perf=1|sync or a render message carries `perf`. */
const urlPerf: PerfMode = parsePerfMode(new URL(self.location.href).searchParams.get('perf'));
/** Apply the mode of this render message (its `perf` field, else the URL default) and account the request's time in flight. */
function perfFrameStart(perf: { readonly mode: PerfMode; readonly sent?: number } | undefined) {
  perfConfigure(perf ? perf.mode : urlPerf);
  if (PERF.on && typeof perf?.sent === 'number' && Number.isFinite(perf.sent)) { const at = epochNow(); if (Number.isFinite(at)) perfAdd('msg.request', Math.max(0, at - perf.sent)); }
}

/** Timeline entries for planned plates (one scene instance per window). */
export function entriesFor(plan: readonly PlannedPlate[], show: ShowId = 'nerv'): TimelineEntry[] {
  return plan.map((p) => {
    const cls = SHOW_SCENES[show][p.id];
    if (!cls) throw new Error(`unknown ${show} plate ${p.id}`);
    return { id: p.id, key: `${p.id}@${p.start.toFixed(4)}-${p.end.toFixed(4)}`, load: () => ({ default: cls }), start: p.start, end: p.end, barMap: p.barMap, params: p.params };
  });
}

async function init(m: ShowInitMessage) {
  const t0 = performance.now();
  setAssetBase(m.assetBase);
  await prepareFontVariations(m.params?.fonts??[]);
  verbose = m.verbose === true;
  let audio: AudioData, synthesized = false;
  if (!m.songMap) {
    // live fallback: tempo grid + live AVS frames (show-audio) until a song map arrives in a new show-init
    audio = live = new LiveAudioData({ duration: m.duration!, bpm: m.bpm!, firstBeat: m.firstBeat, sampleRate: m.sampleRate });
  } else {
    live = null;
    const spec = m.spec ? new Uint8Array(m.spec) : undefined;
    const map = validateSongMap(m.songMap, { spec });
    let wave: Float32Array | undefined = m.wave ? new Float32Array(m.wave) : undefined;
    if (!wave) {
      const w = synthesizeWave(map, { spec });
      wave = w.wave; synthesized = true;
      map.wave = { rate: w.rate, channels: 2, frames: w.frames };
    }
    audio = new AudioData(map, { spec, wave });
  }
  const map = audio.map;
  debug(`analysis ready ${(performance.now() - t0).toFixed(0)} ms`);
  const showId: ShowId = isShowId(m.show) ? m.show : 'nerv';
  const full = planShow(map, SHOW_DEFS[showId], { ...(m.params ?? {}) });
  // other shows than NERV number their plates in the header (the index in the whole plan, not in the filtered one)
  if (showId !== 'nerv') full.forEach((p, i) => { p.params = { ...p.params, plateNo: i + 1 }; });
  let plan = full;
  if (m.only?.length) plan = plan.filter((p) => m.only!.includes(p.id));
  planned = entriesFor(plan, showId);
  track = showTrack();
  entries = planned.map((e) => withTrack(e, track, true));
  if (!engine) {
    engine = new Engine(canvas as unknown as HTMLCanvasElement, () => entries);
    engine.onProgress = (msg) => debug(`${msg} ${(performance.now() - t0).toFixed(0)} ms`);
    engine.setLyrics(trackLyrics(track));
    await engine.init(audio);
  } else { engine.setLyrics(trackLyrics(track)); await engine.setAudio(audio, entries); }
  debug(`engine ready ${(performance.now() - t0).toFixed(0)} ms`);
  const out: ShowPlanEntry[] = full.map((p) => ({ id: p.id, role: p.role, start: p.start, end: p.end, startBar: p.startBar, endBar: p.endBar }));
  scope.postMessage({ type: 'show-ready', generation: m.generation, plan: out, duration: map.duration, scale: SCALE, width: PW, height: PH, errors: engine.errors.slice(), synthesizedWave: synthesized, initMs: performance.now() - t0 });
}

/** AAAVS (track info): a newer track rebuilds the plates that are not on screen with its params and lyrics; a plate on screen keeps
 *  its own until it is off screen (a later frame rebuilds it), so nothing changes mid-animation. */
let planned: TimelineEntry[] = [];
let track: ShowTrack = showTrack();
async function retrack(t: number) {
  const next = showTrack();
  if (next.revision === track.revision || !engine) return;
  const r = retrackEntries(planned, entries, next, t);
  engine.setLyrics(trackLyrics(next));
  if(r.entries.some((entry,i)=>entry !== entries[i])){entries = r.entries;await engine.setTimeline(entries);}
  if (r.complete) track = next;
}

async function render(m: ShowRenderMessage) {
  if (!engine) throw new Error('show worker not initialised');
  engine.reducedMotion=m.reducedMotion===true;
  await retrack(m.time);
  perfFrameStart(m.perf);
  const t0 = performance.now();
  engine.render(m.time, m.dt ?? 1 / 60, true);
  if (m.sync) engine.renderer.getContext().finish();
  const renderMs = performance.now() - t0;
  const b0 = PERF.on ? perfBegin() : 0;
  const bitmap = canvas.transferToImageBitmap();
  if (PERF.on) { perfEnd('frame.bitmap', b0); perfAdd('frame.total', perfNow() - t0); }
  const e = entries.find((x) => m.time >= x.start && m.time < x.end);
  const perf = perfTake();
  const r0 = perf ? perfNow() : 0;
  scope.postMessage({ type: 'show-frame', generation: m.generation, sequence: m.sequence, bitmap, width: PW, height: PH, renderMs, plate: e?.id ?? null, ...(perf ? { perf } : {}) }, [bitmap]);
  if (perf) perfAdd('frame.reply', perfNow() - r0);
}

function pushAudio(m: ShowAudioMessage) {
  if (!live) return; // a song map is loaded: live frames are not needed
  const w = new Uint8Array(m.waveform), sp = new Uint8Array(m.spectrum);
  const a0 = PERF.on ? perfNow() : 0;
  live.push(m.time, { waveform: [w.subarray(0, 576), w.subarray(576)], spectrum: [sp.subarray(0, 576), sp.subarray(576)], beat: m.beat, beatLevel: m.beatLevel });
  if (PERF.on) perfAdd('live.push', perfNow() - a0);
}

// ------------------------------------------------------------------ NERV preset dialect
const params = new URL(self.location.href).searchParams;
let presetEngine: Engine | null = null, presetLive: LiveAudioData | null = null, presetEntries: TimelineEntry[] = [];
let presetSelection: ShowPreset = { show: 'nerv', plate: 'boot' };
let presetPlate: string | null = null, presetGen = -1, presetKey = '', presetLastTime = -1, presetReady = false;
let legacy: ((m: AvsWorkerRequest) => void) | null = null;
let out: OffscreenCanvas | null = null, oldOut: OffscreenCanvas | null = null, nextOut: OffscreenCanvas | null = null;
const transition: NervTransitionCache = { transition: null, key: '' };
const clocks = new Map<string, number>();
const post = (message: unknown, transfer?: Transferable[]) => scope.postMessage(message, transfer);

function surface(c: OffscreenCanvas | null, w: number, h: number): OffscreenCanvas {
  const r = c ?? new OffscreenCanvas(w, h);
  if (r.width !== w) r.width = w;
  if (r.height !== h) r.height = h;
  return r;
}
/** The engine's 16:9 frame fitted inside w x h (letterboxed). */
function drawFitted(target: OffscreenCanvas, w: number, h: number) {
  const f0 = PERF.on ? perfBegin() : 0;
  const g = target.getContext('2d', { alpha: false });
  if (!g) throw new Error('Scene preset canvas unavailable');
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  const k = Math.min(w / PW, h / PH), dw = Math.round(PW * k), dh = Math.round(PH * k);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, Math.floor((w - dw) / 2), Math.floor((h - dh) / 2), dw, dh);
  if (PERF.on) perfEnd('frame.fit', f0);
  return g;
}
/** The track of the current plate window (src/show/track-registry.ts): taken when a window starts, held until the next. */
let windowTrack: ShowTrack = showTrack();
function presetEntry(e: ShowPresetEntry): TimelineEntry { return withTrack(showPresetEntry(e, presetSelection), windowTrack); }
/** A new plate window starts: take the latest track for its plates and lyrics. */
function startWindow() { windowTrack = showTrack(); presetEngine?.setLyrics(trackLyrics(windowTrack)); }
/** Render one plate of the preset timeline at time t on its own clock (seek detection per plate); `toScreen` false keeps it in the
 *  engine's final target (the GPU crossfade). */
function renderPlate(key: string, t: number, toScreen = true) {
  const p0 = PERF.on ? perfBegin() : 0;
  const eng = presetEngine!;
  eng.filter = (e) => Engine.keyOf(e) === key;
  eng.lastT = clocks.get(key) ?? -1;
  const last = eng.lastT, dt = last >= 0 && t > last && t - last < 0.1 ? t - last : 1 / 60;
  eng.render(t, dt, toScreen);
  clocks.set(key, t);
  if (PERF.on) perfEnd('frame.plates', p0);
}

/** Forget the plate: the state a fresh worker starts a load with (a second load on a warm worker must render what a fresh one would). */
function resetPlate() {
  presetKey = ''; presetLastTime = -1; clocks.clear();
  transition.transition = null; transition.key = '';
  for (const c of [oldOut, nextOut]) if (c) { c.width = 0; c.height = 0; }
  oldOut = nextOut = null;
}

/** AAAVS (performance): the host parks a show worker it is done with instead of terminating it, and sends its next NERV preset
 *  to it as a new 'load' (src/mpc-host.ts spare). Parking drops the plate and its GPU objects but keeps the WebGL context, the fonts,
 *  the engine's passes and the compiled programs, so the next plate starts warm. Renders still queued for the old generation are
 *  dropped. Not part of AvsWorkerRequest (a frozen union): only the host's spare logic sends it. */
interface ParkMessage { readonly type: 'park'; readonly generation: number }
async function presetPark() {
  presetGen = -1;
  if (legacy || !presetEngine) return;
  await waitForGpu();
  resetPlate(); gpuFade.release();
  presetEngine.releaseScenes();
  presetPlate = null; presetLive = null; presetEntries = [];
}

/** AAAVS (performance, `preload`): build the plate for the first frame's clock and render that frame once off screen, so compiling
 *  programs, allocating targets and the first layer uploads happen before 'ready' instead of on the first visible frame. Nothing is
 *  pushed into the live analysis and no frame is posted: the first real render finds the same window key, pushes its audio and draws
 *  exactly what it would have drawn without this. */
async function preloadPlate(clock: NervPlaybackFrame, w0: number, h0: number) {
  validateNervClock(clock);
  const { width, height } = fitWithin(w0, h0, HARD_MAX_EDGE, HARD_MAX_PIXELS);
  const w = showPresetWindow(clock, presetSelection); // the same window the first real render computes (NERV or any show)
  presetLive = new LiveAudioData(w.live);
  startWindow();
  presetEntries = [presetEntry(w.current), ...(w.previous ? [presetEntry(w.previous)] : [])];
  if (!presetReady) { await presetEngine!.init(presetLive); presetReady = true; } else await presetEngine!.setAudio(presetLive, presetEntries);
  presetKey = w.key;
  out = surface(out, width, height);
  if (w.previous) renderPlate(w.previous.key, clock.previousTime ?? clock.time);
  renderPlate(w.current.key, clock.time);
  drawFitted(out, width, height);
  fenceFrame();
  await waitForGpu();
  clocks.clear();
  if (PERF.on) perfTake(); // the warm-up is not a frame: drop its stage times
}

async function presetLoad(m: Extract<AvsWorkerRequest, { type: 'load' }>) {
  presetGen = m.generation;
  if (legacy) { legacy(m); return; }
  try {
    // ?renderer=canvas2d forces the fallback (diagnostics, and the smoke test's proof of the fallback path)
    if (params.get('renderer') === 'canvas2d') throw new Error('Canvas2D renderer requested');
    presetSelection = parseShowPreset(m.preset); presetPlate = presetSelection.plate;
    setAssetBase(new URL(params.get('assets') ?? '../show-assets/', self.location.href).href);
    await loadEngineFonts();
    // WebGL2 is created here, so a device without it falls back before the first frame
    presetEngine ??= new Engine(canvas as unknown as HTMLCanvasElement, () => presetEntries);
    presetEngine.postToScreen = OPT.postdirect;
    resetPlate();
    const first = (m as { nerv?: NervPlaybackFrame }).nerv;
    if (first && OPT.preload) {
      try { await preloadPlate(first, m.width, m.height); } catch (error) { console.warn('[show worker] preload skipped:', error); resetPlate(); }
    }
    post({ type: 'ready', generation: presetGen, unsupported: 0, renderer: 'show' });
  } catch (error) {
    if (presetSelection.show !== 'nerv') { post({ type: 'error', generation: presetGen, message: String(error), fatal: true }); return; }
    console.warn('[show worker] Scene presets fall back to the Canvas2D renderer:', error);
    presetEngine = null;
    legacy = createNervLegacyRenderer((msg, transfer) => post((msg as { type?: string }).type === 'ready' ? { ...(msg as object), renderer: 'canvas2d' } : msg, transfer));
    legacy(m);
  }
}

/** Transitions v3: the GPU crossfade (src/show/gpu-transition.ts) and the style it draws for this frame's fade, or null (the Canvas2D path). */
const gpuFade = new GpuTransition();
function gpuFadeMode(clock: NervPlaybackFrame, width: number, height: number): number | null {
  if (!OPT.gpuxfade || !OPT.direct || width !== PW || height !== PH || clock.transitionStyle !== undefined) return null;
  const mode = resolveTransitionMode(clock.transitionMode ?? 1, (clock.transitionSeed ?? clock.seed) >>> 0,
    { beatsTotal: clock.transitionBeats ?? 4, boundary: (clock.transitionBoundary ?? 0) as 0 | 1 | 2 | 3, nervPair: true, reducedMotion: clock.transitionReduced === true });
  return gpuTransitionSupported(mode) ? mode : null;
}

// GPU frame pacing: at most one frame in flight. Without it, when the GPU is slower than the host's requests (4K on a
// slow GPU, SwiftShader), submitted frames pile up in the command queue: latency grows without bound and the next
// synchronous GL call (a resize, a readback) waits for the whole backlog.
let inFlight: WebGLSync | null = null;
async function waitForGpu() {
  const gl = presetEngine?.renderer.getContext() as WebGL2RenderingContext | undefined;
  if (!gl || !inFlight) return;
  const started = performance.now(); // GPU wait watchdog, not media time.
  while (true) {
    if (contextLost || gl.isContextLost()) throw Error('WebGL context lost; restarting renderer');
    const status = gl.clientWaitSync(inFlight, 0, 0);
    if (status === gl.WAIT_FAILED) throw Error('GPU fence wait failed; restarting renderer');
    if (status !== gl.TIMEOUT_EXPIRED) break;
    if (performance.now() - started > 5000) { gl.deleteSync(inFlight); inFlight = null; throw Error('GPU fence timed out after 5 seconds; restarting renderer'); }
    await new Promise((r) => setTimeout(r, 1));
  }
  gl.deleteSync(inFlight); inFlight = null;
}
function fenceFrame() {
  const gl = presetEngine?.renderer.getContext() as WebGL2RenderingContext | undefined;
  if (!gl) return;
  if (inFlight) gl.deleteSync(inFlight);
  inFlight = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
}

async function presetRender(m: AvsWorkerRenderMessage) {
  if (legacy) { legacy(m); return; }
  if (m.generation !== presetGen || !presetPlate || !presetEngine) return;
  try {
    await waitForGpu(); // the previous frame has finished on the GPU (the host measures this wait as frame time)
    perfFrameStart(m.perf);
    const started = performance.now();
    if (!Number.isFinite(m.width) || !Number.isFinite(m.height)) throw Error('Invalid scene size');
    const { width, height } = fitWithin(m.width, m.height, HARD_MAX_EDGE, HARD_MAX_PIXELS);
    const clock: NervPlaybackFrame = m.nerv ?? { time: 0, localTime: 0, progress: 0, bpm: 120, seed: 1 };
    validateNervClock(clock);
    presetEngine.lyricRead=clock.lyricRead===true;
    presetEngine.reducedMotion=clock.reducedMotion===true;
    const w0 = PERF.on ? perfNow() : 0;
    const w = showPresetWindow(clock, presetSelection);
    if (w.key !== presetKey) {
      presetLive = new LiveAudioData(w.live);
      startWindow();
      presetEntries = [presetEntry(w.current), ...(w.previous ? [presetEntry(w.previous)] : [])];
      if (!presetReady) { await presetEngine.init(presetLive); presetReady = true; } else await presetEngine.setAudio(presetLive, presetEntries);
      presetKey = w.key; clocks.clear();
    } else {
      presetLive!.extend(w.live);
      const current=presetEntries.find(entry=>entry.key === w.current.key);
      if(current)current.end=w.current.end; // live coverage only; storyEnd and path span stay fixed.
    }
    if (PERF.on) perfAdd('frame.window', perfNow() - w0);
    const audio = m.audio ?? NERV_SILENCE;
    const l0 = PERF.on ? perfNow() : 0;
    if (m.audio && clock.time !== presetLastTime) { presetLive!.push(clock.time, m.audio); if (PERF.on) perfAdd('live.push', perfNow() - l0); }
    presetLastTime = clock.time;
    // AAAVS (performance, `direct`): when the request is exactly the engine's size, the WebGL canvas already holds the frame: hand it
    // over as the bitmap instead of copying it 1:1 into the 2D output surface first (one full-frame copy less; the host still gets
    // exactly one bitmap per frame, so its flash gate sees every presented frame). Letterboxing, scaling and crossfades keep the copy.
    let frameSource: OffscreenCanvas = canvas;
    const gpuMode = w.previous ? gpuFadeMode(clock, width, height) : null;
    if (!(OPT.direct && (!w.previous || gpuMode !== null) && width === PW && height === PH)) frameSource = out = surface(out, width, height);
    if (w.previous && gpuMode !== null) {
      // transitions v3: both plates stay on the GPU; the mix pass writes the canvas, which is the frame
      const renderer = presetEngine.renderer;
      renderPlate(w.previous.key, clock.previousTime ?? clock.time, false); gpuFade.hold(renderer, presetEngine.frameTexture, PW, PH);
      renderPlate(w.current.key, clock.time, false); gpuFade.draw(renderer, presetEngine.frameTexture, gpuMode, clock.blend ?? 1, PW, PH);
    } else if (w.previous) {
      oldOut = surface(oldOut, width, height); nextOut = surface(nextOut, width, height);
      renderPlate(w.previous.key, clock.previousTime ?? clock.time); drawFitted(oldOut, width, height);
      renderPlate(w.current.key, clock.time); drawFitted(nextOut, width, height);
      const ctx = frameSource.getContext('2d', { alpha: false }); // the output surface (a crossfade always copies)
      if (!ctx) throw Error('Scene preset canvas unavailable');
      const x0 = PERF.on ? perfNow() : 0;
      drawNervTransition(ctx, oldOut, nextOut, clock, audio, width, height, transition);
      if (PERF.on) perfAdd('frame.transition', perfNow() - x0);
    } else {
      if (oldOut || nextOut) { for (const c of [oldOut, nextOut]) if (c) { c.width = 0; c.height = 0; } oldOut = nextOut = null; transition.transition = null; transition.key = ''; }
      renderPlate(w.current.key, clock.time);
      if (frameSource === out) drawFitted(out, width, height);
    }
    fenceFrame();
    const b0 = PERF.on ? perfNow() : 0;
    const bitmap = frameSource.transferToImageBitmap(), elapsed = performance.now() - started;
    if (PERF.on) { perfAdd('frame.bitmap', perfNow() - b0); perfAdd('frame.total', elapsed); }
    const perf = perfTake(), r0 = perf ? perfNow() : 0;
    post({ type: 'frame', generation: presetGen, sequence: m.sequence, bitmap, pcm: m.pcm, width, height, unsupported: 0, renderMs: elapsed > 0 ? elapsed : 0, engineScale: SCALE, ...(perf ? { perf } : {}) }, [bitmap, m.pcm]);
    if (perf) perfAdd('frame.reply', perfNow() - r0);
  } catch (error) {
    post({ type: 'error', generation: m.generation, message: String(error), fatal: true });
  }
}

// ------------------------------------------------------------------ output scale (show/scale-switch.ts)
// The engine renders at the scale the host's resolution governor needs. When the governor settles on a size that needs
// another scale for SWITCH_FRAMES requests, the engine is disposed and rebuilt in this worker at the new scale (one slow
// frame while its plate is rebuilt; never two WebGL contexts at once). Show-dialect workers keep the scale of their URL.
const scaleSwitch = new ShowScaleSwitch(SCALE, new URLSearchParams(location.search).get('tile') === '1');

function switchScale(scale: number) {
  const renderer = presetEngine?.renderer;
  gpuFade.release();
  try { presetEngine?.release(); } catch { /* best effort: the targets are unreachable either way */ }
  presetEngine = null; presetReady = false; presetKey = ''; clocks.clear();
  setShowScale(scale);
  // the same canvas and WebGL context, resized: the new engine's targets, passes and plates are built at the new scale
  presetEngine = new Engine(canvas as unknown as HTMLCanvasElement, () => presetEntries, renderer);
  presetEngine.postToScreen = OPT.postdirect;
  scaleSwitch.settle(SCALE);
}

/** One preset-dialect message; renders first let the governor's size choose the engine scale. */
async function presetMessage(m: AvsWorkerRequest | ParkMessage) {
  if (m.type === 'park') { await presetPark(); return; }
  if (m.type === 'load') { scaleSwitch.settle(SCALE); await presetLoad(m); return; }
  if (m.type === 'render') {
    if (!legacy && presetEngine && m.generation === presetGen) {
      const want = scaleSwitch.observe(m.width, m.height);
      if (want !== null) { await waitForGpu(); switchScale(want); }
    }
    await presetRender(m);
    return;
  }
  legacy?.(m);
}

scope.onmessage = ({ data }) => {
  const type = (data as { type?: unknown } | null)?.type;
  if (type === 'font-library-test' && new URL(self.location.href).searchParams.get('font-test') === '1') {
    queue = queue.then(async () => {
      const { fontTestPlate } = await import('./show/font-test-plate.ts');
      const result = await fontTestPlate(data);
      scope.postMessage(result, [result.bitmap]);
    }).catch(error => scope.postMessage({ type: 'font-library-error', sequence: (data as { sequence?: number }).sequence, message: String(error) }));
    return;
  }
  if (type === 'load' || type === 'render' || type === 'clear' || type === 'controls' || type === 'park') {
    // one failing message must never reject the queue: every later message would be skipped and the host would wait forever
    queue = queue.then(() => presetMessage(data as AvsWorkerRequest | ParkMessage)).catch((error) => {
      post({ type: 'error', generation: (data as { generation?: number }).generation ?? -1, message: String((error as Error)?.stack ?? error), fatal: true });
    });
    return;
  }
  queue = queue.then(async () => {
    let gen = -1;
    try {
      const m = validateShowRequest(data);
      gen = m.generation;
      if (m.type === 'show-pack') { debug(`asset pack ${(await receiveShowPack(m)).status}`); return; } // host-wide, never dropped by a show generation
      if (m.type === 'show-track') { debug(`track r${m.generation} ${receiveShowTrack(m)}`); return; } // host-wide, latest wins, used from the next plate window
      if (m.type === 'show-init') { generation = m.generation; await init(m); return; }
      if (m.generation !== generation) return;
      if (m.type === 'show-audio') { pushAudio(m); return; }
      await render(m);
    } catch (error) {
      scope.postMessage({ type: 'show-error', generation: gen, message: String((error as Error)?.stack ?? error) });
    }
  });
};
