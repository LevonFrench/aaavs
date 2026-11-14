import './interface-theme.ts';
import { sectionCueSetting, songSectionCues } from './song-section-cues.ts';
import { environmentalFailure } from './renderer-failure.ts';
import { RollingLiveMap } from './live-analysis.ts';
import { AUDIO_DURATION_MAX } from './mpc-contract.ts';
import { PcmNormalizer, AudioHold, type SourcePcm } from './mpc-audio-stream.ts';
import { AvsAudioAnalyser } from './avs/audio.ts';
import { fetchLocalAvsCatalog, fetchLocalAvsPreset, fetchLocalTitles } from './avs/local-collection.ts';
import type { AvsWorkerRequest, AvsWorkerResponse } from './avs-worker-protocol.ts';
import { FlashGate, canvasProbeSampler, glProbeReader, gpuProbeSampler } from './flash-gate.ts';
import { RenderSizer, SurfacePresenter, sizeCanvas, watchDeviceBox } from './render-sizer.ts';
import { DisplayRateEstimator } from './avs-presentation.ts';
import { showScaleFor } from './show/scale-switch.ts';
import { FramePacer } from './frame-pacing.ts';
import { mergePrefs, parseDisplayPrefs, prefsToWire, type DisplayPrefs } from './mpc-display.ts';
import { hasRemasteredMarker, planIsResident } from './remaster-resident.ts';
import { describeResolved, transitionSurface, type RenderKind, type ResolvedRender } from './render-resolution.ts';
import { PresetNavigation } from './mpc-preset-navigation.ts';
import { loadPresetBitmaps } from './mpc-bitmap-dependencies.ts';
import { MpcAutoDirector } from './mpc-auto-director.ts';
import { AvsTransition, TRANSITIONS, TRANSITION_CUT, bands16, hash32, transitionLevel, type TransitionEnv } from './mpc-transition.ts';
import { QUEUE_QUANTIZE_COUNT, TRANSITION_COUNT } from './mpc-contract.ts';
import { PresetManagement } from './mpc-management.ts';
import { parseSettings, setupIndices, stepSetup, fadeSpecOf, configureSettings, settingsWithFade, type PresetSetup, type SetupSettings } from './mpc-setups.ts';
import { localAssetUrl } from './avs/local-assets.ts';
import { defaultSceneTiming, parseSceneTiming, compileSceneClock, scheduleSceneCue, type ClockFrame, type SceneClock, type SceneTiming, type ScenePhase, type SessionSceneCue } from './mpc-scene-clock.ts';
import { FpsMeter } from './fps-meter.ts';
import { PerfRecorder, epochNow, parsePerfMode, validateWorkerPerf } from './perf-trace.ts';
import { FpsLabel, timingLabel } from './timing-label.ts';
import { boundaryLevel, defaultFadeSpec, parseFadeFields, pickFade, planFade, type FadeSpec } from './mpc-transition-timing.ts';
import { NERV_SCENES } from './nerv-scenes.ts';
import { isSceneKind, presentPipeline, sceneWorkerLocation, showOpt } from './scene-host.ts';
import { parseOpt } from './show/opt.ts';
import { eligiblePresets } from './mpc-preset-eligibility.ts';
import { PoolCache, sanitizeOrder, overlayText, startupFolderPlan, STARTUP_FOLDER_KEY, type FolderPlayPlan, type PlaySource } from './mpc-folder-play.ts';
import { fetchLocalCategories, type TaxonMap } from './avs/preset-categories.ts';
import { NERV_PUBLIC_LABEL } from './mpc-folder-defaults.ts';
import * as collectionApi from './avs/local-collection.ts';
import type { AvsAudioFrame } from './avs/types.ts';
import { MultiViewSession } from './multi-view-session.ts';
import { isInteractiveTarget } from './keyboard-guard.ts';
import { bridgeLibraryCall, createHostSongMap } from './song-map/host.ts';
import type { SongMapSession } from './song-map/session.ts';
import { createHostShowPacks, isShowWorkerLocation, type ShowPackProvider } from './show/pack-host.ts';
import { clockFadeOwner, previousPlateFields } from './transition-owner.ts';
import { STRUCTURE_SELECTORS, adaptiveTiming, dropBoundary, structureLength, structureStyle, type StructureMap } from './transition-structure.ts';
import { SceneTransition } from './scene-transitions.ts';
import { channelLength, sceneTransitionFor } from './scene-transition-choice.ts';
import { HostLyricsOverlay } from './lyrics-host.ts';
import { drawTitleInterstitial, loadTitleCardFont, titleCardOpacity, titleCardSetting } from './title-interstitial.ts';
import type { CardFrame } from './type-fx/cards.ts';
import { mountPackStatus } from './pack-status-ui.ts';
import { parseShowPreset } from './show-preset.ts';
import { fetchPackSource } from './asset-packs/source.ts';
import { createHostTrackStore, type HostTrackStore } from './show/track-host.ts';
import { announceLivePreset } from './studio-handoff.ts';
interface Bridge { postMessage(message: string): void; /** The standalone Player's bridge also takes host-to-page messages; the native bridge does not. */ emit?(message: Record<string, unknown>): void; addEventListener(type: 'message', listener: (event: MessageEvent) => void): void }
// Both players run this host. Only media transport and library persistence vary.
const platform = window as unknown as { chrome?: { webview?: Bridge }; aaavsBridge?: Bridge; aaavsSongMap?: SongMapSession | null; aaavsShowPacks?: ShowPackProvider; aaavsTracks?: HostTrackStore };
// An explicit host adapter also works inside WebView2, whose raw bridge is
// present even when media transport belongs to the desktop sidecar.
const bridge = platform.aaavsBridge ?? platform.chrome?.webview;
// One song map per page: the standalone Player publishes its own (full-file scan); the MPC host builds one from the PCM it receives.
const songMap = platform.aaavsSongMap !== undefined ? platform.aaavsSongMap : (platform.aaavsSongMap = createHostSongMap({ call: bridge ? bridgeLibraryCall(bridge) : null, now: () => performance.now() }));
// Private show asset pack (device-local setting, none by default): the Player publishes a provider over its library server; the MPC host reads show-assets-private/<id>/ beside the page.
const showPacks = platform.aaavsShowPacks ?? (platform.aaavsShowPacks = createHostShowPacks({ source: id => fetchPackSource(id) }));
// What is playing (docs/TRACK-INFO.md, in memory only): the Player publishes a store fed by its tag reader; the MPC host feeds it from the native `track` message.
const tracks = platform.aaavsTracks ?? (platform.aaavsTracks = createHostTrackStore());
const packStatus = mountPackStatus(showPacks);
const canvas = document.querySelector<HTMLCanvasElement>('#visualizer')!;
const context = canvas.getContext('2d', { alpha: false })!;
const timing = document.querySelector<HTMLElement>('#timing')!;
const label = document.querySelector<HTMLElement>('#preset')!;
const status = document.querySelector<HTMLElement>('#status')!;
let catalog = await fetchLocalAvsCatalog().catch(error => {
  label.textContent = 'Visualizer unavailable: preset collection could not be loaded.';
  status.textContent = String(error);
  const retry = document.createElement('button');
  retry.id = 'retry'; retry.textContent = 'Retry visualizer';
  retry.addEventListener('click', () => window.location.reload());
  document.body.append(retry); document.body.classList.add('bootstrap-error');
  retry.focus(); bridge?.postMessage('bootstrap-error'); throw error;
});
type PrivateNameOverlay = { folders: Record<string,string>; titles: Record<string,string>; transitions: Record<string,string> };
const privateNameOverlay: PrivateNameOverlay | null = await fetch('/api/aaavs/library', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'load-name-overlay' }),
  signal: AbortSignal.timeout(1200),
}).then(async response => {
  if (!response.ok) return null;
  const data = await response.json() as { type?: unknown; overlay?: unknown };
  if (data.type !== 'name-overlay-loaded' || !data.overlay || typeof data.overlay !== 'object') return null;
  return data.overlay as PrivateNameOverlay;
}).catch(() => null);
function nervDisplayLabel(key: string, fallback: string): string {
  const value = key === 'nerv' ? privateNameOverlay?.folders.nerv : privateNameOverlay?.titles[key];
  return typeof value === 'string' ? value : fallback;
}
const transitionDisplayNames = (): readonly string[] => TRANSITIONS.map((name, index) =>
  index === 18 || index === 19 ? (privateNameOverlay?.transitions[String(index)] ?? name) : name);
const presets = new PresetNavigation(catalog.length), director = new MpcAutoDirector(), flash = makeFlashGate(presentPipeline());
/** Pipelined (the default): the asynchronous reader, verified against the synchronous probe that downsamples exactly as it does. 'sync': the
 *  shipped synchronous gate exactly as it was, the A/B baseline. Both decide every frame before it is shown (src/flash-gate.ts). */
function makeFlashGate(mode: 'pipelined' | 'sync'): FlashGate {
  if (mode === 'sync') return new FlashGate('limit', canvasProbeSampler({ smoothingQuality: 'medium' }));
  return new FlashGate('limit', gpuProbeSampler({ smoothingQuality: 'medium' }), glProbeReader({ smoothingQuality: 'medium' }));
}
// Device-local display preferences (contract C-14) and the render-resolution policy; the sizer reads the view on every resolve.
const sizer = new RenderSizer({ cssSize: () => ({ width: canvas.clientWidth, height: canvas.clientHeight }), dpr: () => devicePixelRatio || 1, now: () => performance.now() });
const presenter = new SurfacePresenter((width, height) => { const scratch = document.createElement('canvas'); scratch.width = width; scratch.height = height; return scratch; });
const stopDeviceWatch=watchDeviceBox(canvas, sizer);
// Framerate first: the Auto tier budgets one display refresh (rAF deltas; capped at 120 fps), not a fixed 60 fps. Pacing only.
const displayRate = new DisplayRateEstimator();
// "Lock to refresh": one new frame request every whole number of display refreshes (frame-pacing.ts). Only the request for a NEW frame is gated.
const pacer = new FramePacer();
let paceSlot: Slot | null = null, paceKey = '', paceVisible = false;
/** The show engine renders 1920x1080 x its scale whatever the surface (show/scale-switch.ts), so that is its work per tier. */
const showEngineWork = (render: { width: number; height: number }): number => showScaleFor(render.width, render.height) ** 2;
/** `resident`: the preset is running on the resident WebGPU remaster path (the worker's report; see Slot.resident), so it is sized by the
 *  Render quality tier like a scene instead of the classic 640-wide AVS rules. Only an AVS row can be resident. */
const kindOf = (index: number, resident = false): RenderKind => (catalog[index]?.kind === 'nerv' || catalog[index]?.kind === 'show') ? 'nerv' : resident ? 'avs-resident' : 'avs';
const resolveSlot=(index:number,resident=false)=>sizer.resolve(kindOf(index,resident));
const kindOfSlot=(slot:{index:number;resident:boolean}):RenderKind=>kindOf(slot.index,slot.resident);
const resolveOf=(slot:{index:number;resident:boolean})=>resolveSlot(slot.index,slot.resident);
/** The render size a slot's next request must carry: what a resident remaster and a scene follow when the view or the tier changes. */
const sizeDriven=(slot:Slot)=>isSceneKind(catalog[slot.index])||slot.resident;
let presentedKey = '';
const composite = document.createElement('canvas'), cc = composite.getContext('2d', { alpha: false })!;
// Transitions v3: the title-card interstitial on a track change is drawn over the presented frame on this surface (src/title-interstitial.ts).
const cardSurface = document.createElement('canvas'), cardContext = cardSurface.getContext('2d', { alpha: false })!, cardSetting = titleCardSetting();
const lyricOverlay = new HostLyricsOverlay();
window.addEventListener('aaavs-section-cues',()=>{clockRevision++;cancelPrepared();dirty=true;});
window.addEventListener('aaavs-lyrics-options',()=>{lyricOverlay.refresh();dirty=true;multiView.invalidatePresentation();});
if (cardSetting !== 'off') void loadTitleCardFont(document.baseURI);
const normalizer = new PcmNormalizer(), analyser = new AvsAudioAnalyser();
let trackDuration:number|null=null;let captureLive=false;const rollingLive=new RollingLiveMap();
interface Slot { expectedPack?:string; sentAt: number; sized: string; audio: AudioHold; worker: Worker; generation: number; index: number; busy: boolean; ready: boolean; bitmap: ImageBitmap | null; timeout: number; dead: boolean; start: number; renderRevision: number; renderedPosition: number; lastAudio:AvsAudioFrame; href: string; renderer: string; engineScale: number;
  /** The worker runs this preset on the resident WebGPU path. Seeded before load from the preset bytes' REMASTERED marker (a hint), then set by the worker's own report: `ready.renderer === 'avs-resident'`, and every frame's `gpuEffectPlan`. */
  resident: boolean }
let active: Slot | null = null, prepared: Slot | null = null, outgoing: Slot | null = null;
// Transitions v3 (src/transition-owner.ts): a host-owned clocked fade runs on the absolute clock (`transitionClock` = the incoming scene
// ordinal, null for live fades). After a seek into such a fade the previous preset is reloaded as `fadeSource`, then becomes `outgoing`.
let transitionClock: number | null = null, fadeSource: Slot | null = null, fadeTicket = 0, fadePending: number | null = null;
showPacks.subscribe(() => {
  // Pack mutations also refresh a paused scene; the worker processes pack delivery before this queued render.
  for (const slot of [active, prepared, outgoing]) if (slot) slot.renderedPosition = NaN;
});
// Warm show worker (performance phase 2, docs/PERFORMANCE.md): a show-engine worker the host is done with is parked (it keeps its WebGL
// context, fonts and compiled programs) instead of terminated, and the next NERV preset whose worker URL matches is loaded into it.
// At most one spare, and only while at most one other slot lives, so a page never holds more than two show contexts in single view.
// `?showopt=-spare` (or the device setting, scene-host.ts showOpt) turns it off.
let spare: { worker: Worker; href: string; timer: number } | null = null;
const hostOpt = parseOpt(showOpt()), SPARE_TTL_MS = 60000, spareOn = hostOpt.spare;
function retireWorker(worker: Worker) { showPacks.detach(worker); tracks.detach(worker); worker.terminate(); }
function dropSpare() { if (!spare) return; clearTimeout(spare.timer); retireWorker(spare.worker); spare = null; }
function takeSpare(href: string): Worker | null {
  if (!spare) return null;
  if (spare.href !== href || closed || multiView.enabled) { dropSpare(); return null; }
  const worker = spare.worker; clearTimeout(spare.timer); spare = null; return worker;
}
/** Park a slot's worker as the spare, if it is a healthy show-engine worker at the scale of its URL; false: terminate it. */
function park(slot: Slot): boolean {
  if (!spareOn || closed || multiView.enabled || !slot.ready || slot.renderer !== 'show') return false;
  let scale = 1;
  try { scale = Number(new URL(slot.href).searchParams.get('scale') ?? 1); } catch { return false; }
  if (slot.engineScale !== scale) return false;
  if ([active, prepared, outgoing, fadeSource].filter(s => s && s !== slot && !s.dead).length > 1) return false;
  dropSpare();
  const worker = slot.worker;
  worker.onmessage = (event: MessageEvent<AvsWorkerResponse>) => { if (event.data?.type === 'frame') event.data.bitmap.close(); else if (event.data?.type === 'error' && event.data.fatal) dropSpare(); };
  worker.onerror = () => { if (spare?.worker === worker) { clearTimeout(spare.timer); spare = null; } retireWorker(worker); };
  worker.postMessage({ type: 'park', generation: slot.generation });
  spare = { worker, href: slot.href, timer: window.setTimeout(dropSpare, SPARE_TTL_MS) };
  return true;
}
let retryAfter = 0;
let loading = false, ticket = 0, generation = 0, sequence = 0, autoPending = false;
let hostVisible = true;
let playing = false, epoch = -1, lastAudio = 0, position = 0, pcm = new Float32Array(1152);
let announceTimer = 0, transitionMode = 1, keepOld = true;
let manualFade = true, autoFade = true;
// Timing System v2: one stored fade spec (length family, Random set, anchor, Seconds fallback) replaces durationBeats and durationMs.
let fadeSpec: FadeSpec = defaultFadeSpec, queueQuantize = 0;
// Frame-rate channels: present (headline), display, render and clock. Timestamps are rAF time or performance.now(), one time base per meter.
const fps = { present: new FpsMeter(), display: new FpsMeter(), render: new FpsMeter(), clock: new FpsMeter() }, fpsLabel = new FpsLabel();
let timingText = '';
// Stage timing (src/perf-trace.ts, docs/PERFORMANCE.md): OFF unless ?perf=1|sync, localStorage mpcaaavs.perf, Ctrl+Alt+P or window.__aaavsPerf.enable().
// Every site below tests `perf.enabled` (one boolean) before it measures anything.
const perf = new PerfRecorder(() => performance.now());
let perfLineText: string | null = null, perfLineAt = -Infinity, lastRaf = 0;
/** A PCM block of the audio message (1152 floats: left then right): a JSON number[] from the native bridge, or a Float32Array from the
 *  in-page Player (phase 2: no number[] round trip on the main thread). Both are clamped to -1..1, non-finite values become 0. */
const isPcm = (p: unknown): p is ArrayLike<unknown> => (Array.isArray(p) || p instanceof Float32Array) && p.length === 1152;
function pcmOf(p: ArrayLike<unknown>): Float32Array<ArrayBuffer> {
  if (!(p instanceof Float32Array)) return Float32Array.from(p, x => typeof x === 'number' && Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0);
  const out = new Float32Array(1152);
  for (let i = 0; i < 1152; i++) { const v = p[i]!; out[i] = v === v && v !== Infinity && v !== -Infinity ? (v > 1 ? 1 : v < -1 ? -1 : v) : 0; }
  return out;
}
function perfSet(mode: 0 | 1 | 2) {
  if (mode) perf.enable(mode); else perf.disable();
  perfLineText = null; perfLineAt = -Infinity; lastRaf = 0;
  try { if (mode) document.body.classList.add('timing-always'); else if (sizer.prefs.timingOverlay !== 1) document.body.classList.remove('timing-always'); } catch { /* minimal DOM */ }
}
/** The `perf` field of a render request: the mode, and the host's epoch time where the platform has one (the worker then reports the request's time in flight). */
function perfRequest() { const sent = epochNow(); return Number.isFinite(sent) ? { mode: perf.level, sent } : { mode: perf.level }; }
/** Trace metadata: the page and the existing FPS meter channels (present, display, render, clock) as they read now. */
function perfMeta(page: string) {
  const at = performance.now();
  return { page, fps: { present: fps.present.read(at), display: fps.display.read(at), render: fps.render.read(at), clock: fps.clock.read(at) } };
}
function perfTraceDownload() {
  try {
    const blob = new Blob([JSON.stringify(perf.trace(true, { ...perfMeta('mpc-host'), ua: navigator.userAgent, dpr: devicePixelRatio || 1 }))], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `aaavs-perf-${Date.now()}.json`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (error) { announce(`Perf trace download failed: ${String(error)}`); }
}
{
  (window as unknown as { __aaavsPerf?: unknown }).__aaavsPerf = {
    enable: (mode: number | string = 1) => perfSet(parsePerfMode(mode) || 1), disable: () => perfSet(0), reset: () => perf.reset(),
    trace: (withSeries = true) => perf.trace(withSeries, perfMeta('mpc-host')), download: perfTraceDownload, get mode() { return perf.level; },
  };
  try {
    const query = (window as { location?: { search?: string } }).location?.search;
    const fromUrl = query ? parsePerfMode(new URLSearchParams(query).get('perf')) : 0;
    const mode = fromUrl || parsePerfMode(globalThis.localStorage?.getItem('mpcaaavs.perf'));
    if (mode) perfSet(mode);
  } catch { /* storage unavailable: stays off */ }
}
// Live Random picks: per-activation counter plus a session seed created once (tests replace Math.random before the host loads).
let liveFadeCount = 0;
const liveFadeSeed = Math.floor(Math.random() * 4294967296) >>> 0;
// Transition layer (TRX): reduced motion is read once from the platform and never assumed; a live transition freezes its band levels and accent at start.
function hostCardFrame(show?:string):CardFrame {return {time:captureLive?position-(tracks.playback?.trackStart??position):position,bpm:tracks.track.bpm??(director.tempo.locked?director.tempo.bpm:120),beatsPerBar:sceneTiming.beatsPerBar??4,show,energy:transitionLevel(latestAudio),kick:latestAudio.beat?1:0,reducedMotion};}
let reducedMotion = false;
try { const g = globalThis as { matchMedia?: (query: string) => { matches?: boolean } }; reducedMotion = typeof g.matchMedia === 'function' && g.matchMedia('(prefers-reduced-motion: reduce)').matches === true; } catch { reducedMotion = false; }
let transitionBands: number[] | undefined, transitionAccent: 0 | 1 = 0;
let dirty = true, closed = false, lastPresentedPosition = -1, lastCard = 0;
/**
 * Pipelined presentation (src/flash-gate.ts `queue`): the frame whose flash probe is in flight, drawn by presentQueuedFrame on a
 * later animation frame once the probe is read. Its source stays exactly as it was probed until then: a worker bitmap is not
 * closed (a newer frame hands it over: `closeAfter`), a disposed slot drops it, and nothing composites into the transition,
 * card or Multiview surfaces while it waits (the compose paths and the session's `presentReady` check `queuedFrame`).
 */
interface QueuedFrame { slot: Slot | null; bitmap: ImageBitmap | null; closeAfter: boolean; plain?: boolean; prepare(): void; show(source: CanvasImageSource): void; done(now: number): void }
let queuedFrame: QueuedFrame | null = null, pipelineWarned = false;
function protectionStatus(): void {
  if (!flash.available) { status.textContent = 'Visualizer paused: flash protection unavailable'; document.body.classList.add('protection-error'); }
  else document.body.classList.remove('protection-error');
}
/** Draw the queued frame once its probe is read (never waits for the GPU); the decision is made now, at the time it is shown. */
function presentQueuedFrame(now: number): void {
  const queued = queuedFrame;
  if (!queued) return;
  // A frame probed on arrival is shown only while it is still plain; otherwise the compose path redraws the newest frame.
  if (!flash.queued || queued.plain && (multiView.enabled || queued.slot !== active || !plainFrame())) { dropQueuedFrame(); dirty = true; return; }
  if (!flash.ready(now)) return;
  queuedFrame = null;
  const presentFrom = perf.enabled ? performance.now() : 0;
  queued.prepare();
  flash.presentQueued(context, now / 1000, now, source => queued.show(source));
  if (perf.enabled) perf.record('host.present', performance.now() - presentFrom);
  if (queued.closeAfter) queued.bitmap?.close();
  queued.done(now);
  if (flash.pipeline.disabled && !pipelineWarned) {
    pipelineWarned = true;
    console.warn(flash.pipeline.disabled === 'mismatch' ? 'AAAVS: the asynchronous flash probe read differently from the synchronous one; presenting synchronously from now on.'
      : 'AAAVS: the asynchronous flash probe kept failing; presenting synchronously from now on.');
  }
}
/** The title card of a new track over the single view: a function of the media position and the track (a NERV boot plate shows its own card). */
function singleCardOpacity(): number {
  const own = active ? catalog[active.index] : undefined;
  return titleCardOpacity(tracks.track, captureLive?position-(tracks.playback?.trackStart??position):position, transitionMode, captureLive&&cardSetting==='auto'?'on':cardSetting,
    own?.kind === 'nerv' && own.scene === 'boot' || own?.kind === 'show' && own.show === 'nerv' && own.plate === 'boot',hostCardFrame().bpm,hostCardFrame().beatsPerBar);
}
/** True when the single view would show the active bitmap as it is: no transition, title card or lyrics to composite over it. */
function plainFrame(): boolean { return !transition && !lyricOverlay.enabled && lastCard <= 0 && singleCardOpacity() <= 0; }
/**
 * A plain frame is probed the moment it arrives instead of on the next animation frame, so a light frame's probe is usually read by
 * then and it is drawn in the same display frame as the synchronous path would draw it (no added latency). If the frame stops being
 * plain before it is drawn (a card or a transition starts), presentQueuedFrame drops it and the compose path takes over.
 */
function queueArrival(slot: Slot, now: number): void {
  const bitmap = slot.bitmap;
  if (queuedFrame || slot !== active || !bitmap || multiView.enabled || !hostVisible || document.hidden || !plainFrame()) return;
  const probeFrom = perf.enabled ? performance.now() : 0;
  if (!flash.queue(bitmap, now)) return;
  if (perf.enabled) perf.record('host.probe', performance.now() - probeFrom);
  // Resolved when drawn (inside the animation frame), never here: reading the view outside a frame could force a layout.
  let r: ResolvedRender | null = null;
  const size = { width: bitmap.width, height: bitmap.height };
  dirty = false;
  queuedFrame = { slot, bitmap, closeAfter: false, plain: true,
    prepare: () => { r = resolveOf(slot); if (sizeCanvas(canvas, r)) flash.reset(); }, show: shown => presenter.draw(context, shown, size, r!),
    done: at => { presentedKey = r!.key; lastPresentedPosition = position; fps.present.mark(at); protectionStatus(); } };
}
/** Forget the queued frame (it is never shown) and close the bitmap it owns. */
function dropQueuedFrame(): void {
  const queued = queuedFrame;
  if (!queued) return;
  queuedFrame = null; flash.dropQueued();
  if (queued.closeAfter) queued.bitmap?.close();
}
/** Close a slot's retained frame, unless the queued frame still needs it: the queue then owns it and closes it once drawn. */
function releaseBitmap(slot: Slot): void {
  const bitmap = slot.bitmap;
  if (!bitmap) return;
  slot.bitmap = null;
  if (queuedFrame?.bitmap === bitmap && !queuedFrame.closeAfter) queuedFrame.closeAfter = true; else bitmap.close();
}
let transition: AvsTransition | SceneTransition | null = null, transitionStart = 0, transitionDuration = 2;
const failed = new Set<number>();
let setupOrder:number[]|null=null;
let playSource:PlaySource={kind:'library'}, failureRevision=0;
// True while the automatic start-up folder is still the source; saved settings that leave it empty fall back to the library.
let startupFolder=false;
const poolCache=new PoolCache(), noFailures=new Set<number>();
let taxa:TaxonMap|null=null;
const wholeOrder=catalog.map((_,index)=>index);
let minimumRating=0, pendingFiltered=false;
let eligibleCount=eligiblePresets(catalog,wholeOrder,false,0).length;
let sceneTiming:SceneTiming={...defaultSceneTiming}, sceneClock:SceneClock|null=null, sequenceSuspended=false, clockRevision=0;
let pendingIndex:number|null=null;
let pendingClock=false;
let pendingPhase:ScenePhase|null=null, sceneCues:SessionSceneCue[]=[];
const silence=():AvsAudioFrame=>({waveform:[new Uint8Array(576),new Uint8Array(576)],spectrum:[new Uint8Array(576),new Uint8Array(576)],beat:false,beatLevel:0});
let latestAudio=silence();
function selectionPool(skipFailures=true){return poolCache.get(setupOrder??wholeOrder,catalog,presets.shuffle,minimumRating,skipFailures?failed:noFailures,failureRevision*2+(skipFailures?1:0));}
// The clock resolves end and hit anchors too, but this host acts on start-anchored windows only (the end anchor needs the wider lookahead,
// an early commit and director.rearm(origin): Wave 4). A stored anchor of 1 or 2 therefore reads as 0 here, exactly as C-06 says for `hit`.
const startAnchored=(spec:FadeSpec):FadeSpec=>spec.anchor===0?spec:{...spec,anchor:0};
/** Transitions v3: the song map that structure-aware transitions follow (a complete map only, so every decision replays after a seek). */
function structureMap():StructureMap|null{
  if(captureLive)return rollingLive.map(position,director.tempo);
  const state=songMap?.state;
  return state&&state.status==='complete'&&state.update?.map?state.update.map:null;
}
function clockPhase(at=position,withFade=false):ClockFrame|null{
  if(!sceneClock||!director.enabled||sequenceSuspended||!setupOrder)return null;
  const pool=selectionPool(),follow=withFade&&STRUCTURE_SELECTORS.has(transitionMode),adaptive=withFade&&fadeSpec.timing===6;
  const cueOn=sectionCueSetting();
  const map=follow||adaptive||cueOn?structureMap():null;
  // With a structure selector each boundary's fade length follows the song (drop downbeat: cut; build: tension) and a channel change is short.
  // Adaptive timing picks each boundary's length from its section (src/transition-structure.ts adaptiveTiming).
  const hooks=follow||(adaptive&&map)||cueOn?{
    ...(cueOn&&map?{sectionCues:songSectionCues(map,sceneClock,true)}:{}),
    ...(follow?{adjustFade:(_n:number,boundary:number,seconds:number,beats:number,from:number,to:number)=>{
      const l=map?structureLength(map,transitionMode,boundary,seconds,beats):{seconds,beats};
      return l.seconds>0?channelLength(catalog[from],catalog[to],transitionMode,l.seconds,l.beats):l;}}:{}),
    ...(adaptive&&map?{adaptTiming:(n:number,boundary:number)=>adaptiveTiming(map,boundary,fadeSpec.randomSet??31,sceneTiming.seed,n)}:{}),
  }:undefined;
  return poolCache.memoPhase(`${poolCache.poolRevision}:${clockRevision}:${at}:${withFade}:${map?(captureLive?rollingLive.size:songMap!.state.revision):-1}`,()=>sceneClock!.at(at,pool,presets.shuffle,sceneCues.filter(c=>pool.includes(c.index)),withFade?startAnchored(fadeSpec):undefined,hooks));
}
function eligibilityChanged(){
  const pool=selectionPool();
  eligibleCount=pool.length;
  sceneCues=sceneCues.filter(c=>pool.includes(c.index));
  if(pendingIndex!==null&&(autoPending||pendingFiltered||pendingClock)&&!pool.includes(pendingIndex))cancelPrepared();
  presets.cancel();clockRevision++;syncSceneClock();management.refresh();multiView.refreshSources();
}
/** The owner's settings and the live settings.
 *  `ownerSettings` is the one copy of what the owner chose in the Options dialog or the Preset Manager's settings controls: only those
 *  controls change it and only it is persisted. A folder's or setup's own options are `overlay`: a temporary layer over the owner's
 *  settings that is never sent to the library. `liveSettings()` is the single place that combines them; `applyLive()` copies the result
 *  into the host's working variables, so those always show what is in force. */
type LiveSettings = ReturnType<typeof configureSettings>;
const OWNER_KEYS = ['enabled','bars','shuffle','minimumRating','transition','durationMs','keepOld','manualFade','autoFade','fadeTiming','fadeRandomSet','fadeAnchor','queueQuantize'] as const;
type OwnerKey = typeof OWNER_KEYS[number];
let ownerSettings: LiveSettings = configureSettings(managementSettings());
let overlay: Partial<Pick<LiveSettings, OwnerKey>> | null = null;
/** Library `configure` payloads sent to correct the persisted owner settings, whose echoes must not be read as owner changes. */
const pendingEchoes: LiveSettings[] = [];
let publishingLive = false;
const liveSettings = (): LiveSettings => overlay ? configureSettings({ ...ownerSettings, ...overlay } as SetupSettings) : ownerSettings;
function applyLive() {
  const s = liveSettings();
  director.configure(s.enabled, s.bars); presets.shuffle = s.shuffle; minimumRating = s.minimumRating ?? 0;
  transitionMode = s.transition; fadeSpec = fadeSpecOf(s); queueQuantize = s.queueQuantize; keepOld = s.keepOld; manualFade = s.manualFade; autoFade = s.autoFade;
}
/** Shows the live settings to the page (Options dialog, Shuffle and Auto buttons). Only the standalone bridge takes this; its own `settings` echo is ignored here. */
function publishLive() {
  if (!bridge?.emit) return;
  publishingLive = true;
  try { bridge.emit({ type: 'settings', ...liveSettings() }); } finally { publishingLive = false; }
}
/** A folder's or setup's options (or none) become the overlay. Nothing is persisted; with none, the owner's settings return. */
function setOverlay(next: SetupSettings | null) {
  if (!next && !overlay) return;
  if (next) { const full = configureSettings(next); overlay = Object.fromEntries(OWNER_KEYS.map(k => [k, full[k]])) as Partial<Pick<LiveSettings, OwnerKey>>; }
  else { overlay = null; pendingEchoes.length = 0; }
  applyLive(); publishLive();
}
/** An owner action on a setting: it is the owner's, applies at once and replaces that key of the overlay too. */
function ownerChange(patch: Partial<Pick<LiveSettings, OwnerKey>>) {
  ownerSettings = configureSettings({ ...ownerSettings, ...patch } as SetupSettings);
  if (overlay) for (const k of Object.keys(patch) as OwnerKey[]) delete overlay[k];
  applyLive();
}
/** Persists the owner's settings (never the overlay). While an overlay is active its echo is recognised and not read as an owner change. */
function persistOwner() {
  const payload = { ...ownerSettings, durationMs: Math.min(8000, ownerSettings.durationMs) };
  if (overlay) { pendingEchoes.push(payload); if (pendingEchoes.length > 8) pendingEchoes.shift(); }
  sendLibrary({ op: 'configure', settings: payload });
}
/** A `settings` message from the page was just parsed into the working variables. Without an overlay it is the owner's settings. With
 *  one, only the keys that differ from the live settings are owner actions (the page sends the live values for every other key); the rest of the overlay stays. */
function reconcileOwner(parsed: LiveSettings, before: LiveSettings) {
  if (!overlay) { ownerSettings = parsed; return; }
  const changed = OWNER_KEYS.filter(k => parsed[k] !== before[k]);
  if (!changed.length) { applyLive(); return; }
  ownerChange(Object.fromEntries(changed.map(k => [k, parsed[k]])) as Partial<Pick<LiveSettings, OwnerKey>>);
  // The page persisted the live values merged with the change; store the owner's settings instead.
  persistOwner();
}
/** True when `message` is the library's echo of one of this host's corrective `configure` requests. */
function consumeEcho(message: Record<string, unknown>) {
  const at = pendingEchoes.findIndex(p => OWNER_KEYS.every(k => message[k] === p[k]));
  if (at < 0) return false;
  pendingEchoes.splice(at, 1); return true;
}
function setMinimumRating(value:number){
  if(!Number.isInteger(value)||value<0||value>5)return;
  ownerChange({minimumRating:value});eligibilityChanged();
  persistOwner();
  announce(`Shuffle rating: ${value?`${value} stars or higher`:'all ratings'}${presets.shuffle&&!selectionPool().length?' · no eligible presets':''}`);
}
function manualSelection(index:number,filtered=false){
  if(multiView.selectPreset(index))return;
  const phase=clockPhase();
  // Queue on the scene clock only when the owner chose a quantized manual queue; the default (0) is immediate, as the
  // Manual queue control promises. An immediate pick suspends the clock sequence and Auto continues from the new preset.
  if(queueQuantize>0&&phase&&isSceneKind(catalog[phase.index])&&isSceneKind(catalog[index])&&selectionPool().includes(index)){
    if(failed.has(index)){announce('This scene could not be loaded; choose another preset.');return;}
    try{sceneCues=scheduleSceneCue(sceneCues,phase,index);}catch(error){announce(String(error));return;}
    clockRevision++;syncSceneClock();
    announce(`Queued: ${catalog[index]!.name} · next scene boundary`);return;
  }
  sequenceSuspended=sceneTiming.enabled;clockRevision++;director.rearm();void prepare(index,false,undefined,filtered);
}
function syncSceneClock(){
  if(multiView.enabled)return;
  // A host-owned clocked fade survives a seek only while the clock is still inside that same fade (src/transition-owner.ts).
  if(transition&&transitionClock!==null){const at=clockPhase(position,true);
    if(!(at&&at.ordinal===transitionClock&&outgoing&&at.previousIndex===outgoing.index&&hostFadeAt(at,active))){dispose(outgoing,true);outgoing=null;transition=null;}}
  const phase=clockPhase();
  const next=phase?clockPhase(phase.end):null;
  // Retain lookahead only while it still matches the next absolute boundary.
  if(pendingClock&&(!phase||!pendingPhase||!(phase.ordinal===pendingPhase.ordinal&&phase.index===pendingIndex||next?.ordinal===pendingPhase.ordinal&&next.index===pendingIndex)))cancelPrepared();
  if(!phase||management.open||!hostVisible||document.hidden)return;
  if(pendingClock&&pendingPhase?.ordinal===phase.ordinal&&prepared?.bitmap){
    if(prepared.busy)return;
    // A preloaded image is never presented with its future time-zero audio.
    if(prepared.renderedPosition<phase.start||prepared.renderRevision!==clockRevision){render(prepared);return;}
    commit();
  }
  if(active?.index!==phase.index){
    if(pendingIndex!==phase.index&&!failed.has(phase.index))void prepare(phase.index,false,phase);
    return;
  }
  // A seek (playing or paused) landed inside a host-owned clocked fade: reload the previous scene's preset as the outgoing plate.
  const fadePhase=clockPhase(position,true);
  if(active.bitmap&&hostFadeAt(fadePhase,active)&&!(outgoing&&transition&&transitionClock===fadePhase!.ordinal)&&fadeSource?.index!==fadePhase!.previousIndex&&fadePending!==fadePhase!.previousIndex&&!failed.has(fadePhase!.previousIndex))void prepare(fadePhase!.previousIndex,false,undefined,false,'fade');
  const queued=sceneCues.some(c=>c.ordinal===phase.ordinal+1);
  const lookahead=Math.min(2,phase.beatsPerBar*60/phase.bpm,phase.duration/4);
  if(next&&isSceneKind(catalog[phase.index])&&isSceneKind(catalog[next.index])&&next.index!==phase.index&&!loading&&!prepared&&!outgoing&&!failed.has(next.index)&&(queued||phase.duration-phase.localTime<=lookahead))void prepare(next.index,true,next);
}
const ratings:{index:number;value:number}[]=[];
const marks:{index:number;value:boolean}[]=[];
const sendLibrary=(value:unknown)=>bridge?.postMessage(`library:${JSON.stringify(value)}`);
function markNotWorking(index:number,value:boolean){
  if(!catalog[index])return;
  const previous=[...marks].reverse().find(m=>m.index===index)?.value??catalog[index]!.notWorking??false;
  if(previous===value){announce(value?'Preset already marked not working.':'Preset is available.');return;}
  marks.push({index,value});
  if(marks.length===1)sendLibrary({op:'set-not-working',hash:catalog[index]!.sha256,notWorking:value});
}
function markCurrent(){
  const index=multiView.currentIndex??active?.index;
  if(index===undefined||index===null){announce('Load a preset before marking it.');return;}
  markNotWorking(index,true);
}
function updateLabel(){if(multiView.enabled){label.textContent=multiView.summary;return;}if(active){const p=catalog[active.index]!,pool=selectionPool();label.textContent=overlayText({source:playSource,index:active.index,catalogLength:catalog.length,name:p.name,rating:p.rating??0,notWorking:p.notWorking??false,position:pool.indexOf(active.index)+1,poolSize:pool.length,shuffle:presets.shuffle});}}
function rate(index:number,value:number){
  if(!catalog[index])return;
  value=Math.max(1,Math.min(5,value));
  const previous=[...ratings].reverse().find(r=>r.index===index)?.value??catalog[index]!.rating??0;
  if(previous===value)return;
  ratings.push({index,value});
  if(ratings.length===1)sendLibrary({op:'rate',hash:catalog[index]!.sha256,rating:ratings[0]!.value});
}
function rateCurrent(delta:number){
  const index=multiView.currentIndex??active?.index;
  if(index===undefined||index===null){announce('Load a preset before rating it.');return;}
  const pending=[...ratings].reverse().find(r=>r.index===index);
  rate(index,(pending?.value??catalog[index]!.rating??0)+delta);
}
function activateSetup(setup:PresetSetup|null){
  if(multiView.useSet(setup))return;
  const order=setup?setupIndices(setup,catalog):null;
  const nextTiming=parseSceneTiming(setup?.timing);
  const nextClock=nextTiming.enabled?compileSceneClock(nextTiming):null;
  if(setup&&!order?.length)throw Error('Add at least one preset before activating this setup.');
  if(order?.some(i=>!catalog[i]!.autoEligible))throw Error('Remove unavailable presets before activating this setup.');
  playSource=setup?{kind:'setup',label:setup.name}:{kind:'library'};
  setupOrder=order;sceneTiming=nextTiming;sceneClock=nextClock;liveFadeCount=0;director.beatsPerBar=nextTiming.beatsPerBar??4;sceneCues=[];sequenceSuspended=false;clockRevision++;cancelPrepared();director.rearm();presets.cancel();
  setOverlay(setup?setup.settings:null);
  eligibleCount=selectionPool().length;
  if(setup){
    const pool=selectionPool(),phase=clockPhase();
    eligibleCount=pool.length;
    if(pool.length)void prepare(phase?.index??pool[0]!,false,phase??undefined,true);
    else announce('No eligible presets in this setup. Lower the shuffle rating or restore a preset in Preset Manager.');
  }
}
function playFolder(plan:FolderPlayPlan):{ok:true;eligible:number}|{ok:false;reason:string}{
  try{
    const clean=sanitizeOrder(plan.order,catalog);
    if(!clean)return {ok:false,reason:'No playable presets in this folder.'};
    if(multiView.enabled){const eligible=eligiblePresets(catalog,clean.order,false,0,failed).length;
      if(!eligible)return {ok:false,reason:'No eligible presets in this folder.'};
      multiView.useFolder({id:plan.key,name:plan.label,order:clean.order});return {ok:true,eligible};}
    const settings=plan.settings?parseSettings(plan.settings):null;
    const nextTiming=parseSceneTiming(plan.timing??undefined),nextClock=nextTiming.enabled?compileSceneClock(nextTiming):null;
    const pool=eligiblePresets(catalog,clean.order,settings?settings.shuffle:ownerSettings.shuffle,settings?settings.minimumRating:ownerSettings.minimumRating,failed);
    if(!pool.length)return {ok:false,reason:'No eligible presets in this folder. Lower the shuffle rating or restore a preset.'};
    const start=plan.startAt!==null&&pool.includes(plan.startAt)?plan.startAt:pool[0]!;
    setupOrder=clean.order;playSource={kind:'folder',key:plan.key,label:plan.label,total:clean.order.length};
    sceneTiming=nextTiming;sceneClock=nextClock;sceneCues=nextClock&&start!==pool[0]?[{ordinal:0,index:start}]:[];
    sequenceSuspended=false;clockRevision++;liveFadeCount=0;director.beatsPerBar=nextTiming.beatsPerBar??4;
    cancelPrepared();director.rearm();presets.cancel();
    setOverlay(settings);
    eligibleCount=selectionPool().length;
    const phase=clockPhase();void prepare(phase?.index??start,false,phase??undefined,true);updateLabel();management.refresh();
    return {ok:true,eligible:eligibleCount};
  }catch(error){return {ok:false,reason:String(error instanceof Error?error.message:error)};}
}
function stopFolder(){if(playSource.kind!=='folder')return;activateSetup(null);updateLabel();management.refresh();announce('Stopped folder play.');}
// C-04: `beats` is the projection of the fade timing; the four v2 fields appear only when they differ from their defaults.
function managementSettings(){return settingsWithFade({enabled:director.enabled,bars:director.bars,shuffle:presets.shuffle,minimumRating,transition:transitionMode,beats:0,durationMs:fadeSpec.fixedMs,keepOld,manualFade,autoFade},fadeSpec,queueQuantize);}
const management=new PresetManagement({catalog:()=>catalog,current:()=>multiView.currentIndex??active?.index??presets.index,
  settings:managementSettings,
  source:()=>playSource,playFolder,stopFolder,timing:()=>sceneTiming,failedIndices:()=>failed,
  sources:()=>typeof collectionApi.fetchLocalAvsSources==='function'?collectionApi.fetchLocalAvsSources():Promise.resolve(new Map()),taxa:()=>taxa,
  load:manualSelection,rate,markNotWorking,setMinimumRating,send:sendLibrary,activate:activateSetup,
  nervSetup:()=>({id:'nerv-scene-set',name:nervDisplayLabel('nerv',NERV_PUBLIC_LABEL) + ' · repeatable sequence',presets:NERV_SCENES.map(id=>catalog.find(p=>p.kind==='nerv'&&p.scene===id)?.sha256).filter((h):h is string=>!!h),
    settings:{enabled:true,bars:8,shuffle:false,minimumRating:0,transition:1,beats:2,durationMs:1000,keepOld:true,manualFade:true,autoFade:true},
    timing:{...defaultSceneTiming,enabled:true,bpm:director.tempo.locked?Math.round(director.tempo.bpm*100)/100:120}}),
  titles:async()=>{
    const local=await fetchLocalTitles().catch(()=>null), titles=new Map(local??[]);
    for(const [key,value] of Object.entries(privateNameOverlay?.titles??{})) titles.set(key,value);
    if(privateNameOverlay?.folders.nerv) titles.set('nerv',privateNameOverlay.folders.nerv);
    return titles;
  },
  transitionNames:transitionDisplayNames,
  display:()=>sizer.prefs,
  setDisplay:patch=>{const next=mergePrefs(sizer.prefs,patch);if(next===sizer.prefs)return;applyDisplay(next);bridge?.postMessage(`display:${JSON.stringify(prefsToWire(next))}`);},
  position:()=>position,playing:()=>playing,tempo:()=>({locked:director.tempo.locked,bpm:director.tempo.bpm,phase:director.tempo.phase}),
  panel:mode=>bridge?.postMessage(`panel-state:${mode}`),close:()=>{bridge?.postMessage('panel-close');syncSceneClock();}});
const multiView=new MultiViewSession({catalog:()=>catalog,presets:fetchLocalAvsPreset,bitmaps:loadPresetBitmaps,
  songMap:()=>songMap?.state.status==='complete'?songMap.clock:null,
  worker:url=>new Worker(new URL('./'+url,import.meta.url),{type:'module'}),
  // NERV lanes render on the show engine (unless the device opted out), like the single-preset view
  sceneWorker:(kind,size)=>{const url=sceneWorkerLocation(kind,import.meta.url,size,true),worker=new Worker(url,{type:'module'});if(isShowWorkerLocation(url))showPacks.attach(worker);if(isShowWorkerLocation(url)){tracks.attach(worker);const terminate=worker.terminate.bind(worker);worker.terminate=()=>{showPacks.detach(worker);tracks.detach(worker);terminate();};}return worker;},
  view:()=>({width:canvas.clientWidth,height:canvas.clientHeight,dpr:devicePixelRatio||1}),display:()=>sizer.prefs,
  audio:()=>latestAudio,pcm:()=>pcm,position:()=>position,duration:()=>trackDuration,playing:()=>playing,
  visible:()=>hostVisible&&!document.hidden,reducedMotion:()=>reducedMotion,
  storage:()=>{try{return globalThis.localStorage;}catch{return undefined;}},requestSets:()=>sendLibrary({op:'load-setups'}),
  // Single view resumes what was loading or showing. It used to load `presets.index`, which at start-up is the library's first
  // preset: the Player announced the start-up folder and showed a preset from outside it.
  mode:enabled=>{const resume=pendingIndex??active?.index??null;dropQueuedFrame();cancelPrepared();dispose(active);active=null;dispose(outgoing);outgoing=null;dropSpare();transition=null;director.rearm();dirty=true;
    if(enabled){label.textContent='Multiview · loading panels';return;}
    const phase=clockPhase(),pool=selectionPool(false);
    const index=phase?.index??(resume!==null&&(!setupOrder||pool.includes(resume))?resume:setupOrder?pool[0]??presets.index:presets.index);
    void prepare(index,false,phase??undefined,setupOrder!==null);},
  announce,failed:index=>{failed.add(index);failureRevision++;},failures:()=>failed,now:()=>performance.now(),
  // The session composites into its surface only while no composite waits for its flash probe (pipelined presentation).
  presentReady:()=>!queuedFrame,
  present:(surface,now)=>{const w=surface.width,h=surface.height,size=()=>{if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;flash.reset();}};
    if(canvas.style&&canvas.style.imageRendering!=='auto')canvas.style.imageRendering='auto';
    const presentFrom=perf.enabled?performance.now():0;
    let source:CanvasImageSource=surface;
    const card=titleCardOpacity(tracks.track,captureLive?position-(tracks.playback?.trackStart??position):position,transitionMode,captureLive&&cardSetting==='auto'?'on':cardSetting,false,hostCardFrame().bpm,hostCardFrame().beatsPerBar);
    if(card>0||lyricOverlay.enabled){if(cardSurface.width!==surface.width||cardSurface.height!==surface.height){cardSurface.width=surface.width;cardSurface.height=surface.height;}cardContext.drawImage(surface,0,0);drawTitleInterstitial(cardContext,tracks.track,card,surface.width,surface.height,hostCardFrame());drawHostLyrics(cardContext,surface.width,surface.height);source=cardSurface;}
    const done=(at:number)=>{const summary=multiView.summary;if(label.textContent!==summary)label.textContent=summary;fps.present.mark(at);protectionStatus();};
    // Pipelined: the probe starts now and presentQueuedFrame draws the composite on a later animation frame (canvas sized then).
    if(flash.queue(source,now)){queuedFrame={slot:null,bitmap:null,closeAfter:false,prepare:size,show:shown=>{context.imageSmoothingEnabled=true;context.drawImage(shown,0,0,canvas.width,canvas.height);},done};
      if(perf.enabled)perf.record('host.probe',performance.now()-presentFrom);return;}
    size();
    flash.present(context,source,now/1000,()=>{context.imageSmoothingEnabled=true;context.drawImage(source,0,0,canvas.width,canvas.height);});
    if(perf.enabled)perf.record('host.present',performance.now()-presentFrom);
    done(now);}});
multiView.mount(canvas.parentElement??document.body,typeof document.getElementById==='function'?document.getElementById('player-multiview-slot'):null);
canvas.addEventListener?.('click',event=>{if(!multiView.enabled)return;const box=canvas.getBoundingClientRect();multiView.pick((event.clientX-box.left)*canvas.width/box.width,(event.clientY-box.top)*canvas.height/box.height);updateLabel();});
void fetchLocalCategories(undefined,catalog).then(map=>{if(closed)return;taxa=map;management.refresh();});
function describeHostResolved(r:ResolvedRender):string{return describeResolved(r,nervDisplayLabel('nerv',NERV_PUBLIC_LABEL));}
function applyDisplay(next: DisplayPrefs) {
  const before = sizer.prefs;
  sizer.setPrefs(next);
  const now = sizer.prefs;
  if (now.timingOverlay === 1) document.body.classList.add('timing-always'); else document.body.classList.remove('timing-always');
  dirty = true;
  if (before.quality !== now.quality || before.avsResolution !== now.avsResolution || before.pixelArt !== now.pixelArt) announce(`Display: ${describeHostResolved(active?resolveOf(active):sizer.resolve('avs'))}`);
}
function announce(text: string) {
  status.textContent = text; document.body.classList.add('announce'); clearTimeout(announceTimer);
  announceTimer = window.setTimeout(() => document.body.classList.remove('announce'), 3500);
}
/** Retire a slot. `recycle`: a slot that finished normally (an outgoing plate) may park its worker as the warm spare. */
function dispose(slot: Slot | null, recycle = false) {
  if (!slot) return; slot.dead = true; clearTimeout(slot.timeout);
  if (!(recycle && park(slot))) retireWorker(slot.worker);
  if (queuedFrame?.slot === slot) dropQueuedFrame();
  slot.bitmap?.close(); slot.bitmap = null;
}
function cancelPrepared() { ticket++; loading = false; pendingIndex=null;pendingClock=false;pendingPhase=null;pendingFiltered=false; dispose(prepared); prepared = null; autoPending = false; }
/** The scene clock of a slot at the current position: what render() sends, and what prepare() sends with a NERV load (phase 2). */
function sceneTimes(slot: Slot) {
  const phase=clockPhase(position,true);
  // The outgoing plate of a host-owned clocked fade keeps the previous scene's own clock (frozen at the boundary unless Keep old runs it on).
  if((slot===outgoing&&transition&&transitionClock!==null||slot===fadeSource)&&phase&&phase.ordinal>0&&phase.previousIndex===slot.index){
    const at=keepOld?position:phase.start,localTime=keepOld?position-phase.previousStart:phase.previousFrozen;
    return {phase,clocked:null,future:false,bpm:phase.bpm,localTime,previous:undefined,fade:null,at,fadeBeats:4,boundary:0 as 0|1|2|3,transitionSeed:sceneTiming.seed,previousRow:undefined,fading:false,hostFade:false,mode:transitionMode,style:null,
      span:{start:phase.previousStart,end:phase.start,progress:Math.min(1,localTime/Math.max(1e-9,phase.start-phase.previousStart))}};
  }
  const clocked=slot===prepared&&pendingClock&&pendingPhase&&phase&&pendingPhase.ordinal>phase.ordinal?clockPhase(pendingPhase.start,true):phase?.index===slot.index?phase:null;
  const future=!!clocked&&clocked.start>position;
  const bpm=clocked?clocked.bpm:director.tempo.locked?director.tempo.bpm:120;
  const localTime=clocked?clocked.localTime:Math.max(0,position-slot.start);
  const previous=clocked&&clocked.ordinal>0?catalog[clocked.previousIndex]?.scene:undefined;
  const fade=clocked?.fade??null, at=future?clocked!.start:position;
  const fadeBeats=fade?Math.min(64,Math.max(.25,fade.beats>0?fade.beats:fade.seconds*bpm/60)):4, boundary=clocked?boundaryLevel(clocked.startBeat/clocked.beatsPerBar):0;
  const transitionSeed=clocked?(sceneTiming.seed^Math.imul(clocked.ordinal+1,0x9e3779b1)^parseInt(catalog[clocked.previousIndex]!.sha256.slice(0,8),16)^Math.imul(parseInt(catalog[clocked.index]!.sha256.slice(0,8),16),0x85ebca6b))>>>0:sceneTiming.seed;
  const previousRow=clocked&&clocked.ordinal>0?catalog[clocked.previousIndex]:undefined;
  // One owner per clocked fade (src/transition-owner.ts): the incoming worker when it can render the previous plate, else the host compositor.
  const fadeOn=!!(previousRow&&autoFade&&transitionMode!==TRANSITION_CUT&&fade&&fade.seconds>0);
  const owner=previousRow?clockFadeOwner(previousRow,catalog[slot.index],slot.renderer === 'show'):'host';
  const fading=fadeOn&&owner==='worker', hostFade=fadeOn&&owner==='host';
  // Transitions v3: with a song map a structure selector resolves per boundary (a break dissolves, Smart random follows the role);
  // otherwise the stored style travels as it is and the composing side resolves it.
  const map=clocked&&STRUCTURE_SELECTORS.has(transitionMode)?structureMap():null;
  const styled=map&&clocked?structureStyle(map,transitionMode,transitionSeed,clocked.start,{beatsTotal:fadeBeats,boundary,nervPair:isSceneKind(previousRow)&&isSceneKind(catalog[slot.index]),reducedMotion}):null;
  const mode=styled&&styled.reason!=='none'?styled.mode:transitionMode;
  // Transitions v3: a show-owned transition (same show) or the channel-change static (two shows) replaces the style of the boundary.
  const style=clocked?sceneTransitionFor(previousRow,catalog[slot.index],transitionMode):null;
  return {phase,clocked,future,bpm,localTime,previous,fade,at,fadeBeats,boundary,transitionSeed,previousRow,fading,hostFade,mode,style,span:null as {start:number;end:number;progress:number}|null};
}
/** The NervPlaybackFrame of a slot's render request. */
function nervFrame({clocked,at,localTime,bpm,transitionSeed,previousRow,fade,fadeBeats,boundary,fading,span,mode,style}:ReturnType<typeof sceneTimes>){
  return {time:at,localTime,reducedMotion,...(dropBoundary(structureMap(),clocked?.start??span?.start??at-localTime)?{enterFull:true}:{}),progress:clocked?.progress??span?.progress??((localTime*bpm/240)%8)/8,bpm,seed:sceneTiming.seed,lyricRead:lyricOverlay.enabled&&!!tracks.track.syncedLyrics?.some(l=>(captureLive?tracks.playbackAt(at):at)>=l.start&&(captureLive?tracks.playbackAt(at):at)<l.end),transitionMode:mode,transitionSeed,
      ...(clocked&&sceneClock?{grid:sceneClock.clockGrid,sceneStart:clocked.start,sceneEnd:clocked.end}:span&&sceneClock?{grid:sceneClock.clockGrid,sceneStart:span.start,sceneEnd:span.end}:{}),
      ...(fading&&fade?{...previousPlateFields(previousRow),previousTime:keepOld?at:clocked!.start,previousLocalTime:keepOld?at-clocked!.previousStart:clocked!.previousFrozen,
        previousSceneStart:clocked!.previousStart,previousSceneEnd:clocked!.start,blend:Math.min(1,fade.progress),fadeSeconds:fade.seconds,
        transitionBeats:fadeBeats,transitionBoundary:boundary,transitionAccent:1,transitionReduced:reducedMotion,...(style?{transitionStyle:style}:{})}:{})};
}
function render(slot: Slot) {
  if (slot.dead || slot.busy || !slot.ready) return;
  const times=sceneTimes(slot);
  const {phase,clocked,future,bpm,localTime,fade,at,fadeBeats,boundary,transitionSeed,previousRow,fading}=times;
  if(slot===active&&phase&&phase.index!==slot.index)return;

  const { width, height } = resolveOf(slot).render;
  const isNerv=catalog[slot.index]!.kind==='nerv'||catalog[slot.index]!.kind==='show';
  slot.busy=true;const data=pcm.slice().buffer;
  const audio=isSceneKind(catalog[slot.index])&&!playing?slot.lastAudio:slot.audio.consume();slot.lastAudio=audio;
  const request: AvsWorkerRequest = { type: 'render', generation: slot.generation, sequence: ++sequence, pcm: data, audio, width, height,
    ...(isNerv&&perf.enabled?{perf:perfRequest()}:{}),
    ...(isNerv?{nerv:nervFrame(times)}:{}),
  };
  slot.renderRevision=clockRevision;slot.renderedPosition=position;slot.sentAt=performance.now();slot.sized=`${width}x${height}`;
  if (perf.enabled) { perf.add('host.render.messages'); perf.add('host.render.bytes', data.byteLength + 4 * 576 + 256); }
  slot.worker.postMessage(request, [data]);
  // A NERV preset's first frame on the show engine compiles shaders and builds its plate in the worker; inside the MPC
  // WebView that can exceed the steady-state budget, and a timeout here marks the preset failed so navigation skips it.
  slot.timeout = window.setTimeout(() => fail(slot, 'Preset render timed out'), isNerv && slot.bitmap === null ? 20000 : 5000);
}
function fail(slot: Slot, reason: string, code?: string) {
  if (slot.dead) return;
  slot.ready = false;
  if (!environmentalFailure(reason, code)) { failed.add(slot.index);failureRevision++; }
  retryAfter = performance.now() + 1000; dispose(slot);
  eligibleCount=selectionPool().length;
  if (slot === prepared) { prepared = null; loading = false; pendingIndex=null;pendingClock=false;pendingPhase=null; presets.cancel(); }
  if (slot === outgoing) { outgoing = null; transition = null; }
  if (slot === fadeSource) fadeSource = null;
  if (slot === active) {
    active = outgoing; outgoing = null; transition = null;
    if (active) presets.select(active.index);
  }
  dirty = true;
  announce(`${catalog[slot.index]!.name}: ${reason}; ${active ? 'keeping current preset' : 'choose another preset'}`);
  if (!active && !management.open) bridge?.postMessage('error');
}
/** The live compositor transition. Seed, context and the frozen band levels are fixed here, so every frame is a pure function of media time. */
function startTransition(automatic: boolean) {
  transitionClock = null;
  const scene = (s: Slot | null) => isSceneKind(catalog[s!.index]), sha8 = (s: Slot | null) => parseInt(catalog[s!.index]!.sha256.slice(0, 8), 16) >>> 0;
  const bpm = director.tempo.locked ? director.tempo.bpm : 120, nervPair = scene(outgoing) && scene(active), level = transitionLevel(latestAudio);
  transitionBands = bands16(latestAudio); transitionAccent = nervPair ? 1 : 0;
  const seed = hash32(sceneTiming.seed, sha8(outgoing), sha8(active), Math.round(position * 1000));
  const context = { beatsTotal: Math.min(64, Math.max(.25, transitionDuration * bpm / 60)), boundary: automatic ? boundaryLevel(null, director.bars) : 0, nervPair, reducedMotion, energy: Math.min(3, Math.round(level * 4)) as 0 | 1 | 2 | 3 } as const;
  const map = STRUCTURE_SELECTORS.has(transitionMode) ? structureMap() : null, styled = map ? structureStyle(map, transitionMode, seed, position, context) : null;
  const style = sceneTransitionFor(catalog[outgoing!.index], catalog[active!.index], transitionMode);
  if (style) { transition = new SceneTransition(style, { seed, smooth: style === 'crt' || style === 'static' }); return; }
  transition = new AvsTransition(styled && styled.reason !== 'none' ? styled.mode : transitionMode, {
    seed, context,
    smooth: kindOfSlot(outgoing!) !== 'avs' || kindOfSlot(active!) !== 'avs' });
}
/** Whether a host-owned clocked fade should be running at `phase`: the clock is inside the fade window of this very boundary. */
function hostFadeAt(phase: ClockFrame | null, incoming: Slot | null): boolean {
  if (!phase || !incoming || phase.index !== incoming.index || phase.ordinal < 1 || !phase.fade || phase.fade.ordinal !== phase.ordinal || !(phase.fade.progress < 1)) return false;
  return sceneTimes(incoming).hostFade;
}
/** A host-owned clocked fade (transitions v3): seed, style and length come from the scene clock like a worker-owned fade's, its progress is
 *  `(position - fade.start) / fade.seconds` on the absolute clock, and no live input picks anything, so a seek replays it exactly. */
function startClockTransition(phase: ClockFrame) {
  const times = sceneTimes(active!), fade = phase.fade!, scene = (s: Slot | null) => isSceneKind(catalog[s!.index]), nervPair = scene(outgoing) && scene(active);
  transitionClock = phase.ordinal; transitionBands = undefined; transitionAccent = nervPair ? 1 : 0;
  transitionStart = fade.start; transitionDuration = fade.seconds;
  const smooth = kindOfSlot(outgoing!) !== 'avs' || kindOfSlot(active!) !== 'avs', style = sceneTransitionFor(catalog[outgoing!.index], catalog[active!.index], transitionMode);
  transition = style ? new SceneTransition(style, { seed: times.transitionSeed, smooth: style === 'crt' || style === 'static' })
    : new AvsTransition(times.mode, { seed: times.transitionSeed, context: { beatsTotal: times.fadeBeats, boundary: times.boundary, nervPair, reducedMotion }, smooth });
}
function envNow(): TransitionEnv {
  const clocked = transitionClock !== null ? clockPhase(position, true) : null;
  if (clocked) return { bpm: clocked.bpm, beatPhase: clocked.beatPhase, barPhase: clocked.barPhase, beatsTotal: Math.min(64, Math.max(.25, clocked.fade?.beats || transitionDuration * clocked.bpm / 60)),
    seconds: transitionDuration, level: transitionLevel(latestAudio), accent: transitionAccent, reducedMotion };
  const tempo = director.tempo, locked = tempo.locked, bpm = locked ? tempo.bpm : 120, fract = (v: number) => v - Math.floor(v);
  return { bpm, beatPhase: locked ? fract(tempo.phase) : 0, barPhase: locked ? fract((tempo.beatIndex + tempo.phase) / director.beatsPerBar) : 0, beatsTotal: transitionDuration * bpm / 60, seconds: transitionDuration,
    level: transitionLevel(latestAudio), ...(transitionBands ? { bands: transitionBands } : {}), accent: transitionAccent, reducedMotion };
}
function commit() {
  if (!prepared?.bitmap) return;
  if(pendingClock){const phase=clockPhase();if(!phase||phase.ordinal!==pendingPhase?.ordinal||phase.index!==prepared.index)return;}
  const fade = autoPending ? autoFade : manualFade && playing, automatic = autoPending;
  dispose(outgoing, true); outgoing = active; active = prepared; prepared = null; loading = false; pendingIndex=null;pendingClock=false;pendingPhase=null;
  packStatus.expect(active.expectedPack);
  if(active.expectedPack && (showPacks.state as {id?:string}).id !== active.expectedPack) void showPacks.reload(active.expectedPack);
  failed.delete(active.index);failureRevision++;eligibleCount=selectionPool().length;
  presets.select(active.index); autoPending = false; director.rearm();
  transition = null;
  transitionStart = position;
  // Live fades resolve like clocked ones: a seeded pick, then a length from the locked tempo (Seconds when there is none), limited to the phrase.
  const fades = !!outgoing && fade && transitionMode !== TRANSITION_CUT && clockPhase()?.index !== active.index;
  // A clocked boundary whose fade the host owns keeps the outgoing preset when it is the previous scene's (a seek reloads it otherwise).
  const clockedFade = clockPhase(position, true);
  if (!fades && outgoing && outgoing.index === clockedFade?.previousIndex && hostFadeAt(clockedFade, active)) { startClockTransition(clockedFade!); updateLabel(); management.noteCommit?.(active.index,playing); management.refresh(); dirty = true; announce(`Preset ready: ${catalog[active.index]!.name}`); bridge?.postMessage('ready'); return; }
  if (fades) {
    const locked = director.tempo.locked, phrase = director.bars > 0 && locked ? director.bars * director.beatsPerBar * 60 / director.tempo.bpm : undefined;
    const liveSeed = setupOrder ? sceneTiming.seed : liveFadeSeed, liveIndex = liveFadeCount++;
    const adaptivePick = fadeSpec.timing === 6 ? adaptiveTiming(structureMap(), position, fadeSpec.randomSet ?? 31, liveSeed, liveIndex) : null;
    const plan = planFade(fadeSpec, adaptivePick ?? pickFade(fadeSpec, liveIndex, liveSeed),
      { bpm: locked ? director.tempo.bpm : null, beatsPerBar: director.beatsPerBar, ...(phrase !== undefined ? { capSeconds: phrase } : {}) });
    // Transitions v3: with a song map a structure selector follows the song here too (a drop downbeat cuts, a build fades longer)
    const map = STRUCTURE_SELECTORS.has(transitionMode) ? structureMap() : null;
    const length = map ? structureLength(map, transitionMode, position, plan.seconds, plan.beats) : { seconds: plan.seconds, beats: plan.beats };
    transitionDuration = Math.min(length.seconds > 0 ? channelLength(catalog[outgoing!.index], catalog[active.index], transitionMode, length.seconds, length.beats).seconds : 0, phrase ?? Infinity);
  }
  if (!fades || !(transitionDuration > 0)) { dispose(outgoing, true); outgoing = null; transition = null; } else startTransition(automatic);
  updateLabel();
  management.noteCommit?.(active.index,playing);management.refresh();
  announceLivePreset(catalog[active.index]);
  dirty = true; announce(`Preset ready: ${catalog[active.index]!.name}`);
  bridge?.postMessage('ready');
}
async function prepare(index: number, automatic: boolean, clockTarget?:ScenePhase, filtered=false, role: 'next' | 'fade' = 'next') {
  const fadeRole = role === 'fade';
  // transitions v3: a fade source (the previous scene of a host-owned clocked fade, after a seek) loads beside the current plate
  dispose(fadeSource); fadeSource = null; fadePending = fadeRole ? index : null;
  if (!fadeRole) { cancelPrepared(); dispose(outgoing, true); outgoing = null; transition = null; fadeTicket++; }
  const current = fadeRole ? ++fadeTicket : ticket;
  if (!fadeRole) { loading = true; pendingIndex=index;pendingPhase=clockTarget??null;pendingClock=!!clockTarget; autoPending = automatic; dirty = true; pendingFiltered=filtered; announce(`Loading preset: ${catalog[index]!.name}...`); }
  try {
    const preset = catalog[index]!;
    let fetchTimer = 0;
    const [bytes, bitmaps] = await Promise.race([
      Promise.all([fetchLocalAvsPreset(preset), isSceneKind(preset)?Promise.resolve([]):loadPresetBitmaps(preset.sha256)]),
      new Promise<never>((_, reject) => { fetchTimer = window.setTimeout(() => reject(new Error('Preset fetch timed out')), 15000); }),
    ]).finally(() => clearTimeout(fetchTimer));
    if (current !== (fadeRole ? fadeTicket : ticket)) return;
    // the pack-status hint is advisory: bytes it cannot parse never stop the load (the worker reports real parse errors)
    let expectedPack: string | undefined;
    try { expectedPack = preset.kind === 'show' ? parseShowPreset(bytes.slice().buffer as ArrayBuffer).pack : undefined; } catch { expectedPack = undefined; }

    // a show preset that names a pack gets it: switch the loaded pack (a sprite show's pack, for one) when it differs

    // A marked preset is first sized as a remaster, so its load and first render need no resize; the worker's report corrects a wrong hint.
    const hinted = !isSceneKind(preset) && hasRemasteredMarker(bytes);
    const size = resolveSlot(index, hinted).render;
    const workerUrl = sceneWorkerLocation(preset.kind, import.meta.url, size), reused = takeSpare(workerUrl.href), worker = reused ?? new Worker(workerUrl, { type: 'module' });
    if (!reused && isShowWorkerLocation(workerUrl)) showPacks.attach(worker); // a parked worker already holds the pack
    if (!reused && isShowWorkerLocation(workerUrl)) tracks.attach(worker); // and stays attached to the track store
    const slot: Slot = { expectedPack,sentAt: 0, sized: '', audio: new AudioHold(), worker, generation: ++generation, index, busy: false, ready: false, bitmap: null, timeout: 0, dead: false, start:position,renderRevision:clockRevision,renderedPosition:NaN,lastAudio:latestAudio,
      href: workerUrl.href, renderer: '', engineScale: Number(workerUrl.searchParams.get('scale') ?? 1), resident: hinted };
    slot.audio.push(latestAudio);
    if (fadeRole) { fadeSource = slot; fadePending = null; } else prepared = slot;
    // A show worker given the first frame's clock builds the plate and renders one frame off screen before 'ready' (phase 2
    // `preload`): the first visible frame then costs a steady-state frame, and the build moves into this budget.
    const preload = hostOpt.preload && isShowWorkerLocation(workerUrl);
    slot.timeout = window.setTimeout(() => fail(slot, 'Preset initialization timed out'), preload ? 35000 : 15000);
    worker.onerror = event => fail(slot, event.message);
    worker.onmessage = (event: MessageEvent<AvsWorkerResponse>) => {
      const message = event.data;
      if (slot.dead) { if (message.type === 'frame') message.bitmap.close(); return; }
      // a reused worker may still deliver a reply of the slot it served before
      if (message.generation !== undefined && message.generation !== slot.generation) { if (message.type === 'frame') message.bitmap.close(); return; }
      if (message.type === 'ready') { slot.renderer = String((message as { renderer?: unknown }).renderer ?? ''); if (!isSceneKind(preset)) slot.resident = slot.renderer === 'avs-resident'; clearTimeout(slot.timeout); slot.ready = true; if (!active) bridge?.postMessage('ready'); render(slot); }
      if (message.type === 'error') fail(slot, message.message || 'Preset failed', message.code);
      if (message.type === 'frame') {
        if(slot.renderRevision!==clockRevision&&isSceneKind(preset)){clearTimeout(slot.timeout);slot.busy=false;message.bitmap.close();render(slot);return;}
        clearTimeout(slot.timeout); slot.busy = false; releaseBitmap(slot); slot.bitmap = message.bitmap; dirty = true;
        // The frame says which engine drew it: a remaster the worker later dropped to the classic engine (a component edit, a device error) is classic again.
        if (!isSceneKind(preset)) slot.resident = planIsResident((message as { gpuEffectPlan?: unknown }).gpuEffectPlan);
        const engineScale = (message as { engineScale?: unknown }).engineScale; if (typeof engineScale === 'number') slot.engineScale = engineScale;
        if (perf.enabled) {
          perf.add('host.frame.messages');
          if (slot === active && slot.sentAt > 0) {
            perf.record('host.rtt', performance.now() - slot.sentAt);
            try { if (message.perf) perf.recordWorker(validateWorkerPerf(message.perf), epochNow()); else perf.record('frame.total', message.renderMs); } catch { /* a malformed report is dropped */ }
          }
        }
        if (slot === active) { if (slot.sentAt > 0) pacer.record(performance.now() - slot.sentAt); fps.render.mark(performance.now()); queueArrival(slot, performance.now()); }
        if (slot === active && playing && slot.sentAt > 0 && sizer.recordFrame(kindOfSlot(slot), performance.now() - slot.sentAt, slot.renderer === 'show' ? showEngineWork : undefined)) announce('Render quality: ' + describeHostResolved(resolveOf(slot)));
        if (slot === prepared){if(pendingClock)syncSceneClock();else if(!autoPending)commit();}
        else if (slot === fadeSource) adoptFadeSource();
      }
    };
    const request: AvsWorkerRequest = { type: 'load', generation: slot.generation, preset: bytes.buffer as ArrayBuffer, bitmaps, width: size.width, height: size.height, gpuLane: 'exact',
      ...(preload ? { nerv: nervFrame(sceneTimes(slot)) } : {}) };
    worker.postMessage(request, [request.preset]);
  } catch (error) {
    if (current !== (fadeRole ? fadeTicket : ticket)) return;
    if (fadeRole) { fadePending = null; if(!environmentalFailure(String(error))){failed.add(index); failureRevision++;} return; }
    loading = false; pendingIndex=null;pendingClock=false;pendingPhase=null; presets.cancel(); retryAfter = performance.now() + 1000; if(!environmentalFailure(String(error))){failed.add(index);failureRevision++;} announce(`Preset unavailable: ${String(error)}`);
    eligibleCount=selectionPool().length;
    if (!active && !management.open) bridge?.postMessage('error');
  }
}
/** The fade source rendered its first frame: if the clock is still inside that host-owned fade, it becomes the outgoing plate. */
function adoptFadeSource() {
  const source = fadeSource, phase = clockPhase(position, true);
  if (!source) return;
  if (!phase || source.index !== phase.previousIndex || !hostFadeAt(phase, active) || (outgoing && transition && transitionClock === phase.ordinal)) { dispose(source, true); fadeSource = null; return; }
  dispose(outgoing, true); outgoing = source; fadeSource = null; startClockTransition(phase); dirty = true;
}
function candidate(): number | null {
  return stepSetup(selectionPool(),presets.index,1,presets.shuffle);
}
bridge?.addEventListener('message', event => {
  if (closed) return;
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (message.type === 'audio') {
    if(captureLive!==(message.live===true)||message.epoch!==epoch)rollingLive.reset();
    captureLive=message.live===true;
    const audioStart = perf.enabled ? performance.now() : 0;
    if (perf.enabled) { const n = Array.isArray(message.frames) ? message.frames.length : 0; perf.add('host.audio.messages'); perf.add('host.audio.frames', n); perf.add('host.audio.floats', (n + (isPcm(message.pcm) ? 1 : 0)) * 1152); }
    if(message.epoch!==epoch)trackDuration=null;
    if(message.duration!==undefined)trackDuration=typeof message.duration==='number'&&Number.isFinite(message.duration)&&message.duration>0&&message.duration<=AUDIO_DURATION_MAX?message.duration:null;
    playing = message.playing === true;management.notePlaying?.(playing);
    if (!playing) songMap?.pauseLive();
    hostVisible = message.visible !== false;
    if (isPcm(message.pcm)) {
      pcm = pcmOf(message.pcm);
      lastAudio = performance.now();
    }
    if (Number.isFinite(message.position)) {
      const seek = epoch !== -1 && (epoch !== message.epoch || message.position < position || message.position - position > .75);
      epoch = message.epoch;
      if (message.position !== position) fps.clock.mark(performance.now());
      position = message.position;
      if (seek) { const resumeIndex = pendingIndex; dispose(fadeSource); fadeSource = null; fadePending = null; fadeTicket++; songMap?.pauseLive(); epoch = message.epoch; clockRevision++;latestAudio=silence();if(active)active.lastAudio=silence();director.reset(); normalizer.reset(); analyser.reset();active?.audio.reset(); outgoing?.audio.reset();multiView.seek(); cancelPrepared(); presets.cancel(); dirty = true; if (transitionClock === null || !transition) { dispose(outgoing); outgoing = null; transition = null; } // Nothing on screen yet (start-up, or just after Play folder): reload what was loading, and never reach outside the folder or
      // setup that is playing. `presets.index` is the library's first preset until something has been shown.
      if (!active&&!clockPhase()&&!multiView.enabled) { const pool = setupOrder ? selectionPool(false) : null;
        void prepare(pool ? (resumeIndex !== null && pool.includes(resumeIndex) ? resumeIndex : pool[0] ?? presets.index) : resumeIndex ?? presets.index, false, undefined, setupOrder !== null); } }
      const frames = Array.isArray(message.frames) ? message.frames.slice(0, 64).filter((frame: {time?: number; pcm?: unknown}) => Number.isFinite(frame?.time) && frame.time! <= position && isPcm(frame.pcm)).map((frame: {time: number; pcm: ArrayLike<unknown>; sampleRate?: number; samples?: number}) => ({ time: frame.time, sampleRate: frame.sampleRate, samples: frame.samples, pcm: pcmOf(frame.pcm) })) : undefined;
      if (message.discontinuity === true) { latestAudio=silence();normalizer.reset(); analyser.reset();active?.audio.reset(); outgoing?.audio.reset(); prepared?.audio.reset();multiView.seek(); }
      const normalized = playing ? frames?.flatMap((frame: SourcePcm) => normalizer.push(frame)) : [];
      normalized?.forEach((frame: SourcePcm, i: number) => {
        if(captureLive)rollingLive.push(frame.time,frame.pcm,i===0&&message.discontinuity===true);
        else songMap?.feedLive(frame.time, frame.pcm.subarray(0, 576), frame.pcm.subarray(576), 44100, i === 0 && message.discontinuity === true);
      });
      for (const frame of normalized ?? (playing ? [{ time:position, pcm }] : [])) {
        const audio = analyser.analyse({left:frame.pcm.subarray(0,576),right:frame.pcm.subarray(576)});
        latestAudio=audio;
        active?.audio.push(audio); outgoing?.audio.push(audio); prepared?.audio.push(audio);multiView.feed(audio);
      }
      const action = director.update(position, playing, pcm, normalized, message.discontinuity === true, 0, captureLive?.75:.25);
      if (!sceneTiming.enabled&&!management.open && active && !outgoing && action.prepare && !loading && !prepared) { const index = candidate(); if (index !== null) void prepare(index, true); }
      if (!sceneTiming.enabled&&!management.open && autoPending && action.switch && prepared?.bitmap) commit();
      syncSceneClock();
    }
    if (perf.enabled) perf.record('host.audio.msg', performance.now() - audioStart);
    bridge.postMessage('ack');
  } else if(message.type==='track') {
    // Native track identity (docs/SONG-MAP.md): a 64-hex content id names the cache entry; without it the live map is not persisted.
    if (typeof message.id === 'string') void songMap?.openTrack({ id: message.id, source: null });
    // The richer message (title, artist, album, year, track, cover data URL...; any subset) feeds the track store.
    tracks.setBridge(message);
  } else if(message.type==='panel') {management.show(message.panel===1||message.panel===2?message.panel:0);
  } else if(message.type==='rate') {rateCurrent(message.delta===1?1:-1);
  } else if(message.type==='not-working') {markCurrent();
  } else if(message.type==='not-working-saved') {
    const request=marks.shift(),entry=message.entry;
    if(request&&entry?.sha256===catalog[request.index]?.sha256&&typeof entry.notWorking==='boolean'){
      catalog=catalog.map((p,i)=>i===request.index?{...p,notWorking:entry.notWorking}:p);
      eligibilityChanged();updateLabel();
      announce(`${catalog[request.index]!.name} · ${entry.notWorking?'marked not working; excluded from automatic selection':'restored to selection'}`);
    }
    if(marks.length)sendLibrary({op:'set-not-working',hash:catalog[marks[0]!.index]!.sha256,notWorking:marks[0]!.value});
  } else if(message.type==='rating-saved') {
    const request=ratings.shift(),entry=message.entry;
    if(request&&entry?.sha256===catalog[request.index]?.sha256&&typeof entry.canonical_path==='string'&&Number.isInteger(entry.rating)&&entry.rating>=1&&entry.rating<=5){
      const old=catalog[request.index]!;
      catalog=catalog.map((p,i)=>i===request.index?{...old,rating:entry.rating,fileName:entry.canonical_path.split('/').at(-1),url:localAssetUrl(entry.canonical_path,'presets',document.baseURI)}:p);
      eligibilityChanged();updateLabel();
      announce(`${old.name} · ${'★'.repeat(entry.rating)} · filename and Date modified saved`);management.refresh();
    }
    if(ratings.length)sendLibrary({op:'rate',hash:catalog[ratings[0]!.index]!.sha256,rating:ratings[0]!.value});
  } else if(message.type==='setups-loaded') {management.receive(message.type,message.setups);multiView.receiveSets(message.setups);
  } else if(message.type==='setups-saved') {
    // A save acknowledgement, not setup data: native and browser hosts send no setups. The manager's acknowledged list (the saved,
    // edited or deleted contents) refreshes Multiview; an acknowledgement that does echo its setups is used as sent.
    management.receive(message.type,message.setups);
    const acknowledged=Array.isArray(message.setups)?message.setups:management.acknowledgedSetups();
    if(acknowledged)multiView.receiveSets(acknowledged);
  } else if(message.type==='state-loaded'||message.type==='state-saved') {management.receive(message.type,{name:message.name,data:message.data});
  } else if(message.type==='play-folder') {management.playLastFolder();
  } else if(message.type==='library-error'&&(message.operation==='load-state'||message.operation==='save-state')) {management.receive(message.type,{name:message.name,message:message.message},message.operation);
  } else if(message.type==='library-error') {if(message.operation==='rate')ratings.length=0;if(message.operation==='set-not-working')marks.length=0;if(message.operation==='configure')pendingEchoes.length=0;announce(`Library: ${message.message}`);management.receive(message.type,message.message,message.operation);
  } else if (message.type === 'next' || message.type === 'previous') {
    if(multiView.step(message.type==='next'?1:-1))return;
    const phase=clockPhase(), queued=phase?sceneCues.find(c=>c.ordinal===phase.ordinal+1):undefined;
    const clockNavigation=!!(phase&&isSceneKind(catalog[phase.index])&&setupOrder);
    const index=clockNavigation?stepSetup(selectionPool(),queued?.index??phase!.index,message.type==='next'?1:-1,message.type==='next'&&presets.shuffle)
      :message.type==='next'?(setupOrder?candidate():presets.next(selectionPool(presets.shuffle)))
      :setupOrder?stepSetup(eligiblePresets(catalog,setupOrder,false,0),presets.index,-1,false):presets.previous();
    if(index!==null)manualSelection(index,message.type==='next');
    else announce('No other eligible presets. Lower the shuffle rating or restore a preset in Preset Manager.');
  } else if (message.type === 'shuffle') {
    ownerChange({shuffle:message.enabled===true}); if (autoPending) cancelPrepared();
    eligibilityChanged();
    announce(`Preset shuffle ${presets.shuffle ? 'on' : 'off'}`);
  } else if (message.type === 'settings') {
    if(publishingLive)return;
    // The library's echo of a corrective owner `configure` (sent while an overlay was active): the page shows the live settings again.
    if(consumeEcho(message)){publishLive();const shown=parseDisplayPrefs(message,sizer.prefs);if(shown!==sizer.prefs)applyDisplay(shown);return;}
    const before=liveSettings();
    if (typeof message.shuffle === 'boolean' && presets.shuffle !== message.shuffle) { presets.shuffle = message.shuffle; if (autoPending) cancelPrepared(); }
    manualFade = message.manualFade !== false; autoFade = message.autoFade !== false;
    if(message.enabled===true&&!director.enabled)sequenceSuspended=false;
    director.configure(message.enabled === true, Number(message.bars));
    transitionMode = Number.isInteger(message.transition) && message.transition >= 0 && message.transition < TRANSITION_COUNT ? message.transition : 1;
    fadeSpec = parseFadeFields(message);
    queueQuantize = Number.isInteger(message.queueQuantize) && message.queueQuantize >= 0 && message.queueQuantize < QUEUE_QUANTIZE_COUNT ? message.queueQuantize : 0;
    keepOld = message.keepOld !== false;
    if(Number.isInteger(message.minimumRating)&&message.minimumRating>=0&&message.minimumRating<=5)minimumRating=message.minimumRating;
    reconcileOwner(configureSettings(managementSettings()),before);
    multiView.setAuto(director.enabled);
    eligibilityChanged();
    // The start-up set is unrated: a saved shuffle rating that excludes all of it returns to the library instead of an empty pool.
    if(startupFolder&&(playSource.kind!=='folder'||playSource.key!==STARTUP_FOLDER_KEY))startupFolder=false;
    else if(startupFolder&&!selectionPool().length){startupFolder=false;stopFolder();}
    if (!director.enabled && autoPending) cancelPrepared();
    announce(`Auto ${director.enabled ? (director.bars ? `${director.bars} bars` : 'adaptive 2–12 bars') : 'off'} · ${transitionDisplayNames()[transitionMode] ?? `Style ${transitionMode}`}`);
    const display = parseDisplayPrefs(message, sizer.prefs);
    if (display !== sizer.prefs) applyDisplay(display);
  }
});
function frame(now: number) {
  if (!perf.enabled) { frameBody(now); return; }
  if (lastRaf > 0) perf.record('host.raf.interval', now - lastRaf);
  lastRaf = now;
  const busyFrom = performance.now();
  frameBody(now);
  perf.record('host.raf.busy', performance.now() - busyFrom);
}
/** The perf segment of the timing line, recomputed twice a second. */
function perfSegment(now: number): string | null {
  if (!perf.enabled) return null;
  if (now - perfLineAt >= 500) { perfLineAt = now; perfLineText = perf.line(); }
  return perfLineText;
}
function drawHostLyrics(ctx:CanvasRenderingContext2D,w:number,h:number):void {
  const update=songMap?.state.update,own=active?catalog[active.index]:undefined;
  lyricOverlay.draw(ctx,tracks.track,update?.map??null,update?.binary??null,{time:captureLive?tracks.playbackAt(position):position,seed:sceneTiming.seed,limitFlashing:flash.mode!=='off',reducedMotion,show:own?.show,band:own?.kind==='nerv'||own?.show==='nerv'?'lower':undefined,sprite:own?.kind==='show'&&own.show==='pixel-stage',vocal:transitionLevel(latestAudio),kick:latestAudio.beat?1:0},w,h);
}
function frameBody(now: number) {
  if (closed) return;
  fps.display.mark(now); sizer.setDisplayHz(displayRate.tick(now));
  // A frame queued on an earlier animation frame is drawn first, once its flash probe is read; the newest frame is then composed and queued.
  presentQueuedFrame(now);
  if (!flash.available) { status.textContent = 'Visualizer paused: flash protection unavailable'; document.body.classList.add('protection-error'); }
  if(multiView.frame(now)){
    const fpsText=fpsLabel.segment(now,{present:fps.present.read(now),display:fps.display.read(now),render:fps.render.read(now),clock:fps.clock.read(now)},sizer.prefs.showFps,playing&&hostVisible&&!document.hidden);
    // Composite submission FPS and pane frame age are separate channels: a smooth composite can still show stale pane frames.
    const age=multiView.frameAge,ageText=sizer.prefs.showFps&&playing&&age!==null?` · panes ${Math.round(age)} ms old`:'';
    const perfText=perfSegment(now);
    const line=`Multiview · ${multiView.bpm.toFixed(1)} BPM${fpsText?` · ${fpsText}`:''}${ageText}${perfText?` · ${perfText}`:''}`;
    if(timing.textContent!==line)timing.textContent=line;
    requestAnimationFrame(frame);return;
  }
  const bars = director.remainingBars;
  const phase=clockPhase();
  const queued=phase?sceneCues.find(c=>c.ordinal===phase.ordinal+1):undefined;
  const fresh = playing && now - lastAudio < 500;
  const visible = hostVisible && !document.hidden;
  const r = active?resolveOf(active):sizer.resolve('avs');
  // The pacer forgets what it learned when the preset, the render size or the page visibility changes.
  if (paceSlot !== active || paceKey !== r.key || (visible && !paceVisible)) { pacer.reset(); paceSlot = active; paceKey = r.key; }
  paceVisible = visible; pacer.locked = sizer.prefs.framePacing === 0;
  const paceGo = pacer.allow(now, displayRate.hz), paceLock = sizer.prefs.showFps === 2 && playing && visible ? pacer.lock(displayRate.hz) : null;
  const fpsBase = fpsLabel.segment(now, { present: fps.present.read(now), display: fps.display.read(now), render: fps.render.read(now), clock: fps.clock.read(now) }, sizer.prefs.showFps, playing && visible);
  const fpsText = paceLock ? `${fpsBase ? `${fpsBase} · ` : ''}locked ${paceLock.shown} of ${paceLock.of}` : fpsBase;
  const line = timingLabel({ autoEnabled: director.enabled, eligibleCount, clock: !!phase, sceneBpm: phase ? phase.bpm : sceneTiming.bpm, clockBarsLeft: phase ? phase.barsRemaining : 0,
    playing, queuedName: queued ? catalog[queued.index]!.name : null, clockEnabled: sceneTiming.enabled, sequenceSuspended, tempoLocked: director.tempo.locked, energy: director.energy,
    tempoBpm: director.tempo.bpm, remainingBars: bars, ready: !!prepared?.bitmap, loading, fps: fpsText, ...(sizer.prefs.showFps === 2 ? { resolution: describeHostResolved(r) } : {}), barBeat: phase && sceneClock ? sceneClock.barBeat(position) : null });
  const perfText = perfSegment(now), shown = perfText ? `${line} · ${perfText}` : line;
  if (shown !== timingText) timing.textContent = timingText = shown;
  const resized = canvas.width !== r.canvas.width || canvas.height !== r.canvas.height || presentedKey !== r.key;
  const own = active ? catalog[active.index] : undefined, card = singleCardOpacity();
  // While a frame waits for its probe nothing is composed: its source (the bitmap, the transition or card surface) must stay as probed.
  if (!queuedFrame && visible && active?.bitmap && (dirty || resized || ((transition || card > 0 || lastCard > 0 || lyricOverlay.enabled) && position !== lastPresentedPosition))) {
    // No transition: sample the worker bitmap directly. A transition composites into a surface sized by the larger plate.
    let source: CanvasImageSource = active.bitmap, sw = active.bitmap.width, sh = active.bitmap.height;
    if (transition && outgoing?.bitmap) {
      const surface = transitionSurface({ render: { width: outgoing.bitmap.width, height: outgoing.bitmap.height }, kind: kindOfSlot(outgoing) }, { render: { width: sw, height: sh }, kind: kindOfSlot(active) }).size;
      if (composite.width !== surface.width || composite.height !== surface.height) { composite.width = surface.width; composite.height = surface.height; }
      const t = Math.max(0, (position - transitionStart) / transitionDuration);
      const transitionFrom = perf.enabled ? performance.now() : 0;
      transition.draw(cc, outgoing.bitmap, active.bitmap, t, surface.width, surface.height, envNow());
      if (perf.enabled) perf.record('host.transition', performance.now() - transitionFrom);
      if (t >= 1) { dispose(outgoing, true); outgoing = null; transition = null; }
      source = composite; sw = surface.width; sh = surface.height;
    }
    // Type (the title card, lyrics) is drawn at the display canvas's own size. The plate is first placed exactly as the presenter
    // would place it; drawing type on the plate's smaller render surface would enlarge the letters with the picture.
    let presentAs = r;
    if (card > 0 || lyricOverlay.enabled) {
      const cw = r.canvas.width, ch = r.canvas.height;
      if (cardSurface.width !== cw || cardSurface.height !== ch) { cardSurface.width = cw; cardSurface.height = ch; }
      cardContext.globalAlpha = 1; presenter.draw(cardContext, source, { width: sw, height: sh }, r);
      cardContext.imageSmoothingEnabled = true; cardContext.imageSmoothingQuality = 'high';
      drawTitleInterstitial(cardContext, tracks.track, card, cw, ch,hostCardFrame(own?.show));
      drawHostLyrics(cardContext,cw,ch);
      source = cardSurface; sw = cw; sh = ch;
      presentAs = { ...r, box: { x: 0, y: 0, width: cw, height: ch }, smoothing: 'nearest', prescale: 1 };
    }
    lastCard = card;
    dirty = false; lastPresentedPosition = position;
    const size = { width: sw, height: sh }, key = r.key, presentFrom = perf.enabled ? performance.now() : 0;
    const done = (at: number) => { presentedKey = key; fps.present.mark(at); protectionStatus(); };
    if (flash.queue(source, now)) {
      // Pipelined: drawn by presentQueuedFrame once the probe is read (the canvas is sized then, so a resize never blanks it early).
      queuedFrame = { slot: source === active.bitmap ? active : null, bitmap: source === active.bitmap ? active.bitmap : null, closeAfter: false,
        prepare: () => { if (sizeCanvas(canvas, r)) flash.reset(); }, show: shown => presenter.draw(context, shown, size, presentAs), done };
      if (perf.enabled) perf.record('host.probe', performance.now() - presentFrom);
    } else {
      if (sizeCanvas(canvas, r)) flash.reset();
      flash.present(context, source, now / 1000, () => presenter.draw(context, source, size, presentAs));
      if (perf.enabled) perf.record('host.present', performance.now() - presentFrom);
      done(now);
    }
  }
  if (fresh && director.enabled && !active && !loading && !prepared && now >= retryAfter&&!phase) { const index = candidate(); if (index !== null) void prepare(index, false); }
  if (fresh && visible) {
    // A new clock revision (a seek) or a new render size renders at once, as before; only the steady stream of frames is paced.
    const sizeStale = !!active && sizeDriven(active) && active.sized !== `${r.render.width}x${r.render.height}`, urgent = !!active && (sizeStale || (isSceneKind(catalog[active.index]) && active.renderRevision !== clockRevision));
    if (paceGo || urgent) { const idle = !!active && !active.busy, idleOld = !!outgoing && keepOld && !outgoing.busy; if (active) render(active); if (outgoing && keepOld) render(outgoing); if ((idle && active!.busy) || (idleOld && outgoing!.busy)) pacer.sent(); }
  }
  // Paused seeks still update deterministic geometry without advancing an animation clock.
  else if(visible&&active&&((isSceneKind(catalog[active.index])&&(active.renderedPosition!==position||active.renderRevision!==clockRevision))||(sizeDriven(active)&&active.sized!==((s)=>`${s.width}x${s.height}`)(resolveOf(active).render)))){
    // Only a clock advancing while playing is paced; a paused redraw, a seek (new clock revision) and a resize render at once.
    const urgent=(isSceneKind(catalog[active.index])&&(!playing||active.renderRevision!==clockRevision))||active.sized!==((s)=>`${s.width}x${s.height}`)(resolveOf(active).render),idle=!active.busy;
    if(urgent||paceGo){render(active);if(idle&&active.busy)pacer.sent();}
  }
  // Paused seeks inside a host-owned clocked fade also move a running outgoing plate (Keep old) to its own clock.
  if(!(fresh&&visible)&&visible&&outgoing&&transition&&transitionClock!==null&&keepOld&&isSceneKind(catalog[outgoing.index])&&outgoing.renderedPosition!==position)render(outgoing);
  requestAnimationFrame(frame);
}
document.addEventListener('dblclick', () => {if(!management.open&&!multiView.controlsOpen)bridge?.postMessage('fullscreen');});
document.addEventListener('keydown', event => {
  // Stage timing toggle: Ctrl+Alt+P cycles off -> CPU timestamps -> GL-synchronised (distorts pipelining) -> off; Ctrl+Alt+Shift+P downloads the trace.
  if(event.ctrlKey&&event.altKey&&event.code==='KeyP'){event.preventDefault();if(event.repeat)return;
    if(event.shiftKey){perfTraceDownload();return;}
    const next=(perf.level===0?1:perf.level===1?2:0) as 0|1|2;perfSet(next);announce(next===0?'Stage timing off':next===1?'Stage timing on (CPU timestamps)':'Stage timing on (GL-synchronised: distorts pipelining)');return;}
  if(event.ctrlKey&&!event.altKey&&!event.shiftKey&&event.code==='F9'){event.preventDefault();if(!event.repeat)multiView.showControls();return;}
  if(multiView.controlsOpen)return;
  if(event.ctrlKey&&!event.altKey&&!event.shiftKey){const command=({F6:'show-manager',F7:'show-setups',F8:'play-folder'} as Record<string,string>)[event.code];if(command){event.preventDefault();if(!event.repeat)bridge?.postMessage(command);return;}}
  if(!event.ctrlKey&&!event.altKey&&!event.shiftKey&&(event.code==='F6'||event.code==='F7')){event.preventDefault();if(!event.repeat)bridge?.postMessage(event.code==='F7'?'rate-up':'rate-down');return;}
  if(!event.ctrlKey&&!event.altKey&&!event.shiftKey&&event.code==='F8'){event.preventDefault();if(!event.repeat)bridge?.postMessage('mark-not-working');return;}
  if(management.open){if(event.code==='Escape'){event.preventDefault();management.show(0);bridge?.postMessage('panel-close');}return;}
  if (event.code === 'F10' && event.shiftKey || event.code === 'ContextMenu') { event.preventDefault(); bridge?.postMessage('options'); return; }
  // Space activates a focused control (the embedded Multiview launcher, a checkbox, a field); only elsewhere is it play/pause.
  if (event.code === 'Space' && !event.repeat && !isInteractiveTarget(event.target)) { event.preventDefault(); bridge?.postMessage('play-pause'); }
});
window.addEventListener('aaavs-title-style',()=>{dirty=true;});
window.addEventListener('pagehide', () => { closed = true;dropQueuedFrame();dispose(fadeSource);songMap?.close();stopDeviceWatch?.();management.dispose?.();multiView.close(); clearTimeout(announceTimer); cancelPrepared(); dispose(active); dispose(outgoing); dropSpare(); });
bridge?.postMessage('host-ready');
// The Player starts on the REMASTERED set when the collection has one; otherwise on the whole library, as before.
const startupPlan=startupFolderPlan(catalog);
startupFolder=!!startupPlan&&playFolder(startupPlan).ok;
if(!startupFolder){
  const initial=eligiblePresets(catalog,wholeOrder,false,0)[0];
  if(initial!==undefined)void prepare(initial,false);
  else announce('No working presets available. Open Preset Manager to restore a preset.');
}
requestAnimationFrame(frame);
