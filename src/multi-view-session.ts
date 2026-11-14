import { dropBoundary } from './transition-structure.ts';
import { NERV_PUBLIC_LABEL } from './mpc-folder-defaults.ts';
import { environmentalFailure } from './renderer-failure.ts';
/** Opt-in shared Player integration. Both native MPC and browser Player supply the SAME host callbacks. */
import type { LocalAvsPreset } from './avs/local-collection.ts';
import type { AvsAudioFrame } from './avs/types.ts';
import { parseSetups, type PresetSetup } from './mpc-setups.ts';
import type { DisplayPrefs } from './mpc-display.ts';
import { RenderSizer } from './render-sizer.ts';
import { describeResolved, resolveRender } from './render-resolution.ts';
import { hash32, transitionLevel } from './mpc-transition.ts';
import { MultiViewClock, MultiViewLaneState, multiViewSetsFromSetups, type MultiViewSet } from './multi-view-clock.ts';
import { MultiViewCompositor } from './multi-view-compositor.ts';
import { multiViewHitTest, multiViewPixelRects, parseMultiViewPlan, type MultiViewPlan, type MultiViewRect } from './multi-view-model.ts';
import { readMultiViewFolders, readMultiViewPlan, renderMultiViewControls, saveMultiViewFolders, saveMultiViewPlan, type MultiViewControlsHandle, type MultiViewFolderSource } from './multi-view-controls.ts';
import { MultiViewRuntime } from './multi-view-runtime.ts';
import { createMultiViewWorker } from './multi-view-worker.ts';
import { MultiViewDirector, dynamicPoolPlan, type MultiViewShot } from './multi-view-director.ts';
import { MultiViewBudget } from './multi-view-budget.ts';
import type { SongMapClock } from './song-map/clock.ts';
export interface MultiViewSessionHost {
  catalog(): readonly LocalAvsPreset[];
  presets(preset: LocalAvsPreset): Promise<Uint8Array>;
  bitmaps(hash: string): Promise<readonly { name: string; bytes: ArrayBuffer }[]>;
  worker(url: string): Worker;
  /** Optional renderer choice per scene kind and pane size (see MultiViewWorkerHost.sceneWorker). */
  sceneWorker?(kind: string | undefined, size: { width: number; height: number }): Worker;
  view(): { width: number; height: number; dpr: number };
  display(): DisplayPrefs;
  audio(): AvsAudioFrame;
  pcm(): Float32Array;
  position(): number;
  duration(): number | null;
  playing(): boolean;
  visible(): boolean;
  reducedMotion(): boolean;
  /** Only mode changes. Stop single-view workers on true and restore the single-view selection on false. */
  mode(enabled: boolean): void;
  announce(text: string): void;
  failed(index: number): void;
  failures(): ReadonlySet<number>;
  /** Present a final composite through the EXISTING FlashGate. Returns no acceptance claim. */
  present(source: HTMLCanvasElement, nowMs: number): void;
  /** False while the host still holds the previous composite for its flash probe (pipelined presentation): the surface must not be
   *  redrawn or resized until it is shown, so the session skips that frame's composite and keeps it dirty. Absent: always ready. */
  presentReady?(): boolean;
  /** Optional sources from the user's manual folders; built-in catalog folders and saved setups are included already. */
  folders?(): readonly MultiViewSet[];
  storage?(): Pick<Storage, 'getItem' | 'setItem'> | undefined;
  requestSets?(): void;
  /** Monotonic milliseconds for pane frame measurements; defaults to performance.now(). */
  now?(): number;
  /** Only a complete, immutable map. Null while scanning or on the live fallback. */
  songMap?(): SongMapClock | null;
}
const hashText = (text: string) => { let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619); return hash32(h).toString(16); };
const legacyNervSetId = 'catalog:d646df01'; // Preserve the ID already stored in MultiView plans.
/** Catalog folders can be selected before any personal setup file has loaded. */
export function multiViewCatalogSets(catalog: readonly LocalAvsPreset[]): MultiViewSet[] {
  const groups = new Map<string, { name: string; order: number[] }>();
  catalog.forEach((preset, index) => {
    const name = preset.folder ?? (preset.kind === 'nerv' ? `${NERV_PUBLIC_LABEL} scenes` : null);
    if (!name) return;
    const id = preset.kind === 'nerv' ? legacyNervSetId : `catalog:${hashText(name)}`;
    const group = groups.get(id) ?? { name, order: [] };
    group.order.push(index); groups.set(id, group);
  });
  return [...groups].map(([id, group]) => ({ id, name: group.name, order: group.order }));
}
/** Fields the lane clock compiles. Presentation (transition, fit, fade, borders, layout) is NOT here: it updates without recompiling. */
function directorSignature(plan: MultiViewPlan) {
  return JSON.stringify({ count: plan.count, dynamic: plan.dynamic, source: plan.source, timing: plan.timing, minimumRating: plan.minimumRating, avoidDuplicates: plan.avoidDuplicates,
    layout: plan.dynamic.enabled && plan.dynamic.holdLayout ? plan.layout : undefined, gutter: plan.dynamic.enabled ? plan.gutter : undefined,
    panes: plan.panes.map(({ source, auto, shuffle, bars, phaseBars }) => ({ source, auto, shuffle, bars, phaseBars })) });
}
/** A pane's lane identity. Cue history and holds are only meaningful for the lane they were recorded on; any change here resets that pane. */
function laneIdentity(plan: MultiViewPlan, pane: number): string | null {
  if (pane >= (plan.dynamic.enabled ? plan.dynamic.maxTiles : plan.count)) return null;
  const p = plan.panes[pane]!;
  return JSON.stringify({ source: p.source ?? plan.source, bars: p.bars, phaseBars: p.phaseBars, shuffle: p.shuffle, beatsPerBar: plan.timing.beatsPerBar ?? 4 });
}
const presentationSignature = (plan: MultiViewPlan) => JSON.stringify({ fade: plan.fade, transitions: plan.panes.map(p => p.transition) });
/** Every set id the stored plan names, hidden panes included (their sources return when the panel count grows again). */
const referencedSets = (plan: MultiViewPlan) => new Set([plan.source, ...plan.panes.map(p => p.source)].flatMap(s => s?.kind === 'set' ? [s.id] : []));
export class MultiViewSession {
  private plan: MultiViewPlan;
  private runtime: MultiViewRuntime | null = null;
  private clock: MultiViewClock | null = null;
  private director: MultiViewDirector | null = null;
  private shot: MultiViewShot | null = null;
  private readonly budget = new MultiViewBudget();
  private tileLimit = 4;
  private activePlan(): MultiViewPlan {
    if (!this.shot || !this.plan.dynamic.enabled) return this.plan;
    return { ...this.plan, count: Math.min(this.shot.count, this.tileLimit), layout: this.shot.layout,
      gutter: this.shot.gutter, layoutMotion: this.shot.motion,
      border: { ...this.plan.border, style: this.shot.role === 'build' ? 'chase' : 'pulse' } };
  }
  private timeline() { return this.director ? { plan: this.plan, at: (t: number) => this.director!.at(t).slice(0, this.tileLimit) } : this.clock!; }
  /** Cue history, clipped-boundary choices and per-pane holds: owned here, outliving every clock compilation. */
  private readonly lanes = new MultiViewLaneState();
  private savedSets: PresetSetup[] = [];
  /** Played folders by hashed id; persisted with the plan so a restored "Play folder" source can be resupplied after reload. */
  private folderSources: MultiViewFolderSource[];
  private readonly surface = document.createElement('canvas');
  private readonly context = this.surface.getContext('2d', { alpha: false })!;
  private readonly compositor = new MultiViewCompositor((w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; });
  private sizers: RenderSizer[] = [];
  private boxes: readonly MultiViewRect[] = [];
  private dirty = true;
  private now = 0;
  private selected = 0;
  private previousLayout: MultiViewPlan['layout'] | undefined;
  private previousCount = 0;
  private layoutStart = 0;
  private layoutEnd = 0;
  private lastPosition = NaN;
  private panel: HTMLElement | null = null;
  private controls: MultiViewControlsHandle | null = null;
  private button: HTMLButtonElement | null = null;
  private closed = false;
  private requestedSets = false;
  private masterAuto = true;
  private heldPosition = 0;
  constructor(private readonly host: MultiViewSessionHost) { this.plan = readMultiViewPlan(this.storage()); this.folderSources = readMultiViewFolders(this.storage()); }
  get enabled() { return !!this.runtime; }
  get currentPane() { return this.selected; }
  get currentIndex() { return this.runtime?.currentIndex(this.selected) ?? null; }
  get controlsOpen() { return !!this.panel && !this.panel.hidden; }
  get summary() { return `Multiview${this.director ? ` · Dynamic ${this.plan.dynamic.intensity} · ${this.shot?.role ?? 'groove'} / ${this.shot?.pattern ?? 'hold'}` : ''} · ${this.activePlan().count} panels · selected ${this.selected + 1}: ${this.currentIndex === null ? 'loading' : this.host.catalog()[this.currentIndex]?.name ?? 'unavailable'}`; }
  get bpm() { return this.director?.map?.bpmAt(this.host.position()) ?? this.clock?.at(this.host.position())[0]?.phase.bpm ?? this.plan.timing.bpm; }
  /** Age in ms of the oldest displayed pane frame; reported apart from the composite submission FPS. Null before any pane frame. */
  get frameAge() { return this.runtime?.frameAge() ?? null; }
  private selectionTime() { return this.masterAuto ? this.host.position() : this.heldPosition; }
  private clockNow() { const now = this.host.now?.(); return typeof now === 'number' && Number.isFinite(now) ? now : typeof performance !== 'undefined' ? performance.now() : this.now; }
  setAuto(enabled: boolean) {
    if (enabled === this.masterAuto) return;
    this.masterAuto = enabled; if (!enabled) this.heldPosition = this.host.position();
    if (this.runtime) this.host.announce(enabled ? 'Multiview Auto resumed' : 'Multiview Auto paused · panel animation continues');
    this.dirty = true; this.controls?.refresh();
  }
  private storage() { try { return this.host.storage?.(); } catch { return undefined; } }
  private folderSets(): MultiViewSet[] {
    const byHash = new Map(this.host.catalog().map((preset, i) => [preset.sha256, i]));
    return this.folderSources.map(f => ({ id: f.id, name: f.name, order: f.hashes.flatMap(h => byHash.has(h) ? [byHash.get(h)!] : []) }));
  }
  private sets() { return [...multiViewSetsFromSetups(this.savedSets, this.host.catalog()), ...multiViewCatalogSets(this.host.catalog()), ...this.folderSets(), ...(this.host.folders?.() ?? [])]; }
  /** Loaded or acknowledged setup contents (a validated array). A save acknowledgement carries no setups: the host supplies the acknowledged list. */
  receiveSets(value: unknown) {
    try { this.savedSets = parseSetups(value); if (this.runtime) this.rebuild(); if (this.panel && !this.panel.hidden) this.controls?.refresh(); }
    catch (error) { this.host.announce(`Multiview sets unavailable: ${String(error)}`); }
  }
  /** Recompile the lane clock. Cue history and holds live in `lanes`, so nothing queued or replayable is lost. */
  private rebuild() {
    this.clock = new MultiViewClock(this.plan.dynamic.enabled ? dynamicPoolPlan(this.plan) : this.plan, this.host.catalog(), this.sets(), this.host.failures(), this.lanes);
    this.director = this.plan.dynamic.enabled ? new MultiViewDirector(this.clock, this.host.songMap?.() ?? null, this.plan) : null;
    this.shot = this.director?.layoutAt(this.selectionTime()) ?? null;
    if (this.runtime) this.runtime.configure(this.timeline());
    this.dirty = true;
  }
  refreshSources() { if (this.runtime) this.rebuild(); }
  useSet(setup: PresetSetup | null): boolean {
    if (!this.runtime) return false;
    if (setup) { this.savedSets = [...this.savedSets.filter(s => s.id !== setup.id), setup]; this.apply({ ...this.plan, source: { kind: 'set', id: setup.id }, panes: this.plan.panes.map(p => ({ ...p, source: null })) }); }
    else this.apply({ ...this.plan, source: { kind: 'all-presets' }, panes: this.plan.panes.map(p => ({ ...p, source: null })) });
    return true;
  }
  useFolder(set: MultiViewSet): boolean {
    if (!this.runtime) return false;
    const catalog = this.host.catalog(), id = `folder:${hashText(set.id)}`;
    const descriptor: MultiViewFolderSource = { id, name: set.name, hashes: [...new Set(set.order.flatMap(i => catalog[i] ? [catalog[i]!.sha256] : []))] };
    this.folderSources = [...this.folderSources.filter(s => s.id !== id), descriptor];
    this.apply({ ...this.plan, source: { kind: 'set', id }, panes: this.plan.panes.map(p => ({ ...p, source: null })) });
    // Persist the descriptor with the plan: a reload resupplies the folder source instead of restoring a missing set.
    saveMultiViewFolders(this.folderSources, this.storage()); return true;
  }
  private size(index: number, pane: number) {
    const preset = this.host.catalog()[index], kind = (preset?.kind === 'nerv' || preset?.kind === 'show') ? 'nerv' : 'avs';
    const prefs = this.host.display();
    let sizer = this.sizers[pane];
    if (!sizer) { sizer = new RenderSizer({ cssSize: () => { const plan = this.activePlan(), view = this.host.view(), box = multiViewPixelRects(plan.layout, plan.count, this.surface.width, this.surface.height, plan.gutter)[pane]; return { width: box ? box.width / Math.max(1, view.dpr) : 64, height: box ? box.height / Math.max(1, view.dpr) : 64 }; }, dpr: () => this.host.view().dpr, now: () => this.now }, prefs); this.sizers[pane] = sizer; }
    sizer.setPrefs(prefs); const resolved = sizer.resolve(kind);
    const scale = this.director && prefs.quality === 'auto' ? this.budget.resolutionScale : 1;
    return scale === 1 ? resolved : { ...resolved, render: { width: Math.max(32, Math.round(resolved.render.width * scale)), height: Math.max(18, Math.round(resolved.render.height * scale)) }, key: `${resolved.key}:mv${scale}` };
  }
  /** Accepted pane frame cost feeds that pane's adaptive quality governor, exactly as the single-view host feeds its own. */
  private measured(index: number, pane: number, frameMs: number) {
    if (this.director && this.host.display().quality === 'auto' && this.budget.record(frameMs, this.clockNow(), this.plan.dynamic.maxTiles)) {
      this.dirty = true;
      this.host.announce(`Dynamic budget: up to ${this.budget.tiles} tiles · ${Math.round(this.budget.resolutionScale * 100)}% resolution`);
    }
    const preset = this.host.catalog()[index], sizer = this.sizers[pane]; if (!preset || !sizer) return;
    const kind = (preset.kind === 'nerv' || preset.kind === 'show') ? 'nerv' : 'avs';
    if (sizer.recordFrame(kind, frameMs)) { this.dirty = true; this.host.announce(`Panel ${pane + 1} render quality: ${describeResolved(this.size(index, pane))}`); }
  }
  private resize() {
    const view = this.host.view(), prefs = this.host.display();
    const output = resolveRender({ kind: 'nerv', cssWidth: view.width, cssHeight: view.height, dpr: view.dpr, tier: prefs.quality });
    const { width, height } = output.canvas;
    if (this.surface.width !== width || this.surface.height !== height) { this.surface.width = width; this.surface.height = height; this.dirty = true; }
  }
  enable(enabled: boolean) {
    if (this.closed || enabled === this.enabled) return;
    if (!enabled) { this.runtime?.close(); this.runtime = null; this.clock = null; this.director = null; this.shot = null; this.compositor.clear(); this.sizers = []; this.host.mode(false); this.host.announce('Single preset view'); this.controls?.refresh(); return; }
    // A new multiview session starts a new cue history (explicit reset); refreshes inside the session never do.
    this.lanes.reset();
    this.budget.reset(this.plan.dynamic.maxTiles); this.tileLimit = this.plan.dynamic.maxTiles;
    this.host.mode(true); if (!this.masterAuto) this.heldPosition = this.host.position(); this.resize(); this.rebuild();
    this.runtime = new MultiViewRuntime(this.timeline(), {
      parkHidden: typeof location!=='undefined'&&new URLSearchParams(location.search).get('mvPark')==='1',
      create: (index, pane, signal) => createMultiViewWorker({ catalog: this.host.catalog(), fetchPreset: p => this.host.presets(p), bitmaps: hash => this.host.bitmaps(hash), size: (index, pane) => this.size(index, pane).render,
        worker: url => this.host.worker(url), initialAudio: () => this.host.audio(),
        ...(this.host.sceneWorker ? { sceneWorker: (kind: string | undefined, size: { width: number; height: number }) => this.host.sceneWorker!(kind, size) } : {}),
        frame: (input, index, audio) => {
          const phase = input.lane.phase, clock = input.lane.clock, fx = input.lane.dynamic?.effect;
          const rawTime = input.time, t = fx && this.director ? Math.max(0, this.director.timeOfBeat(this.director.beatAt(rawTime) - fx.delayBeats)) : rawTime;
          const p = this.host.catalog()[index]!, bpm = this.director?.map?.bpmAt(t) ?? clock.grid.bpmAt(t), seed = fx?.seed ?? hash32(this.plan.timing.seed ^ Math.imul(input.lane.pane + 1, 0x9e3779b1)), localTime = Math.max(0, t - phase.start), beat = Math.max(0, this.director?.beatAt(t) ?? clock.grid.beatAt(t));
          // A local grid anchored at this exact map beat preserves variable-tempo phase without serialising a whole song map per frame.
          const grid = this.director ? { bpm: Math.round(bpm * 1e6) / 1e6, offset: Math.round((t - beat * 60 / bpm) * 1e9) / 1e9, beatsPerBar: this.director.beatsPerBar } : clock.clockGrid;
          return { pcm: this.host.pcm().slice().buffer as ArrayBuffer, audio,
            ...((p.kind === 'nerv' || p.kind === 'show') ? { nerv: { time: t, localTime, progress: Math.min(1, localTime / phase.duration), bpm, seed, grid, reducedMotion: this.host.reducedMotion(), ...(dropBoundary(this.host.songMap?.()?.map??null,phase.start)?{enterFull:true}:{}), sceneStart: phase.start, sceneEnd: phase.end } } : {}) };
        } }, index, pane, signal),
      changed: () => { this.dirty = true; },
      failed: (index, pane, message) => { if(!environmentalFailure(message)) this.host.failed(index); this.host.announce(`Panel ${pane + 1}: ${message}`); if(!environmentalFailure(message)) this.rebuild(); },
      smooth: index => { const p = this.host.catalog()[index]; return p?.kind === 'nerv'; },
      renderKey: (index, pane) => this.size(index, pane).key,
      now: () => this.clockNow(),
      measured: (index, pane, frameMs) => this.measured(index, pane, frameMs),
    });
    this.host.announce(`Multiview · ${this.plan.count} panels · independent Auto`);
    this.controls?.refresh();
  }
  apply(value: MultiViewPlan) {
    const old = this.plan;
    if (!old.dynamic.holdLayout && value.dynamic.holdLayout && this.shot) value = { ...value, layout: this.shot.layout, count: this.activePlan().count };
    const plan = parseMultiViewPlan(value); this.plan = plan; this.selected = Math.min(this.selected, (plan.dynamic.enabled ? plan.dynamic.maxTiles : plan.count) - 1);
    if (old.dynamic.maxTiles !== plan.dynamic.maxTiles || old.dynamic.enabled !== plan.dynamic.enabled) { this.budget.reset(plan.dynamic.maxTiles); this.tileLimit = plan.dynamic.maxTiles; }
    saveMultiViewPlan(plan, this.storage());
    // Keep only the played folders the plan still names, so the stored descriptors stay bounded and match the restored sources.
    const named = referencedSets(plan), folders = this.folderSources.filter(f => named.has(f.id));
    if (folders.length !== this.folderSources.length) { this.folderSources = folders; saveMultiViewFolders(folders, this.storage()); }
    // Explicit, per-pane resets: only a changed lane identity clears that pane's cues and hold.
    for (let i = 0; i < plan.panes.length; i++) {
      if (laneIdentity(old, i) !== laneIdentity(plan, i)) this.lanes.reset(i);
      const was = old.panes[i]?.auto ?? true, now = plan.panes[i]!.auto;
      // Turning a pane's Auto off holds what it shows now (the global Auto precedent); turning it on resumes the song clock.
      if (was && !now) this.lanes.hold(i, this.selectionTime(), old.dynamic.enabled ? this.runtime?.currentIndex(i) ?? undefined : undefined); else if (!was && now) this.lanes.release(i);
    }
    if (old.layout !== plan.layout || old.count !== plan.count) {
      this.previousLayout = old.layout; this.previousCount = old.count; this.layoutStart = this.host.position();
      const grid = this.clock?.at(this.layoutStart)[0]?.clock.grid;
      this.layoutEnd = grid ? grid.timeAt(grid.beatAt(this.layoutStart) + plan.layoutBeats) : this.layoutStart + plan.layoutBeats * 60 / plan.timing.bpm;
      if (!this.host.playing()) this.layoutEnd = this.layoutStart;
    }
    if (this.runtime && directorSignature(old) !== directorSignature(plan)) this.rebuild();
    // Transitions and fade lengths are presentation policy: the runtime adopts them without discarding cues, selections or panes.
    if (this.runtime && presentationSignature(old) !== presentationSignature(plan)) this.runtime.present(plan);
    if (this.runtime && old.count !== plan.count) this.host.announce(`Multiview · ${plan.count} panels · independent Auto`);
    this.dirty = true;
  }
  feed(audio: AvsAudioFrame) { this.runtime?.feed(audio); }
  seek() { this.runtime?.seek(); this.dirty = true; this.previousLayout = undefined; }
  /** A selection outside the source becomes a held pane; inside its Auto pool it queues at the next boundary. */
  selectPreset(index: number): boolean {
    if (!this.runtime || !this.host.catalog()[index]) return false;
    if (!this.director && this.masterAuto && this.plan.panes[this.selected]?.auto && this.clock?.queue(this.selected, index, this.host.position())) { this.host.announce(`Queued for panel ${this.selected + 1}`); return true; }
    const panes = this.plan.panes.map((p, i) => i === this.selected ? { ...p, source: { kind: 'presets' as const, hashes: [this.host.catalog()[index]!.sha256] }, auto: false } : p);
    this.apply({ ...this.plan, panes }); this.host.announce(`Holding selected preset in panel ${this.selected + 1}`); this.controls?.refresh(); return true;
  }
  step(direction: 1 | -1): boolean {
    if (!this.runtime) return false;
    const frame = (this.director ?? this.clock)?.at(this.selectionTime())[this.selected];
    if (!frame?.order.length) { this.host.announce('Selected panel has no eligible presets'); return true; }
    const at = frame.order.indexOf(this.director ? this.runtime.currentIndex(this.selected) ?? frame.phase.index : frame.phase.index), index = frame.order[(at + direction + frame.order.length) % frame.order.length]!;
    this.selectPreset(index); return true;
  }
  selectPane(pane: number) { if (Number.isInteger(pane) && pane >= 0 && pane < this.activePlan().count) { this.selected = pane; this.controls?.select(pane); this.host.announce(`Panel ${pane + 1} selected`); } }
  pick(x: number, y: number) { const pane = multiViewHitTest(this.boxes, x, y, this.activePlan().layout); if (pane !== null) this.selectPane(pane); }
  /** Returns true when this session owns presentation. The single-view frame loop should then skip its worker/present branches. */
  invalidatePresentation():void {this.dirty=true;}
  frame(nowMs: number): boolean {
    if (!this.runtime || this.closed) return false;
    // The host may still be about to show the last composite (pipelined flash probe): leave the surface exactly as it is until then.
    const ready = this.host.presentReady?.() !== false;
    this.now = nowMs; if (ready) this.resize(); const time = this.host.position(), visible = this.host.visible(), playing = this.host.playing();
    if (this.director) {
      const selectTime = this.masterAuto ? time : this.heldPosition, before = this.shot;
      let shot = this.director.layoutAt(selectTime);
      const boundary = !before || shot.bar !== before.bar || !playing;
      if (boundary && (this.host.songMap?.() ?? null) !== this.director.map) { this.rebuild(); shot = this.director!.layoutAt(selectTime); }
      if (boundary) this.tileLimit = this.host.display().quality === 'auto' ? this.budget.tiles : this.plan.dynamic.maxTiles;
      this.shot = shot;
      const next = this.activePlan();
      const previous = this.director.layoutAt(this.director.timeOfBar(Math.max(0, shot.bar - 1)) + 1e-8);
      this.previousLayout = previous.layout; this.previousCount = Math.min(previous.count, this.tileLimit); this.layoutStart = shot.start;
      this.layoutEnd = shot.motion === 'cut' ? shot.start : Math.min(shot.end, this.director.timeOfBeat(this.director.beatAt(shot.start) + (shot.role === 'breakdown' ? 2 : .5)));
      this.selected = Math.min(this.selected, next.count - 1);
    }
    this.runtime.tick(time, nowMs, playing, visible, this.masterAuto ? time : this.heldPosition, this.masterAuto, !ready);
    const moving = time !== this.lastPosition; if (ready) this.lastPosition = time;
    if (ready && visible && (this.dirty || moving)) {
      const phase = (this.director ?? this.clock!).at(time)[0]?.phase, plan = this.activePlan();
      const layoutProgress = this.layoutEnd > this.layoutStart ? Math.max(0, Math.min(1, (time - this.layoutStart) / (this.layoutEnd - this.layoutStart))) : 1;
      const images = this.runtime.images(time), splitFace = this.director ? images.find(image => image.current)?.current : null;
      // A newly split tile carries the available face until its first frame arrives.
      // Selection and worker scheduling still belong to the director/runtime.
      this.boxes = this.compositor.draw(this.context, { ...plan, width: this.surface.width, height: this.surface.height, images: images.map((image, i) => ({ ...image,
        ...(!image.current && splitFace ? { current: splitFace, outgoing: null, progress: 1 } : {}), transition: this.director ? image.transition : plan.panes[i]!.transition,
        env: { bpm: phase?.bpm ?? this.plan.timing.bpm, beatPhase: phase?.beatPhase ?? 0, barPhase: phase?.barPhase ?? 0, level: transitionLevel(this.host.audio()), reducedMotion: this.host.reducedMotion() } })),
        beat: phase ? phase.beat + phase.beatPhase : 0, level: transitionLevel(this.host.audio()), reducedMotion: this.host.reducedMotion(), previousLayout: this.previousLayout, previousCount: this.previousCount, layoutProgress, layoutMotion: plan.layoutMotion });
      this.host.present(this.surface, nowMs); this.dirty = false; if (layoutProgress >= 1) this.previousLayout = undefined;
    }
    return true;
  }
  /** No HTML edits needed: existing host can mount a small launcher on its artwork/stage element. */
  /** `dock`: a host toolbar slot (the standalone Player's transport bar) that takes the launcher styled as its own buttons; the panel still opens over `parent`. */
  mount(parent: HTMLElement, dock?: HTMLElement | null) {
    if (this.button || this.closed) return;
    const button = document.createElement('button'); if (!button.style || typeof button.setAttribute !== 'function') return;
    button.type = 'button'; button.textContent = 'Multiview'; button.setAttribute('aria-label', 'Multiview layouts and panel sources'); button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-expanded', 'false');
    button.onclick = () => this.showControls(parent);
    if (dock) dock.append(button);
    else { button.style.cssText = 'position:absolute;top:10px;left:12px;z-index:4;color:var(--aa-text,#edf2f7);background:var(--aa-panel,#181e25);border:1px solid var(--aa-border,#435162);padding:5px 9px;cursor:pointer;font:13px Segoe UI,sans-serif;'; parent.append(button); }
    this.button = button;
  }
  /** Opens the controls, or refreshes them in place when open: a refresh keeps keyboard focus on the equivalent control. */
  showControls(parent?: HTMLElement) {
    if (this.closed) return;
    if (!this.requestedSets) { this.requestedSets = true; this.host.requestSets?.(); }
    if (this.panel && this.controls) {
      const reopening = this.panel.hidden; this.panel.hidden = false; this.button?.setAttribute('aria-expanded', 'true'); this.controls.refresh();
      if (reopening) this.panel.focus(); return;
    }
    if (!this.panel) {
      const panel = document.createElement('section'); panel.className = 'aaavs-multiview-controls'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Multiview'); panel.tabIndex = -1;
      panel.style.cssText = 'position:absolute;inset:0;z-index:7;overflow:auto;background:var(--aa-panel,#181e25);color:var(--aa-text,#edf2f7);padding:20px;font:14px Segoe UI,sans-serif;';
      (parent ?? this.button?.parentElement ?? document.body).append(panel); this.panel = panel;
    }
    this.panel.hidden = false; this.button?.setAttribute('aria-expanded', 'true');
    const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Close multiview controls · Esc'; close.onclick = () => { this.panel!.hidden = true; this.button?.setAttribute('aria-expanded', 'false'); this.button?.focus(); };
    const content = document.createElement('div'); this.panel.replaceChildren(close, content);
    this.panel.onkeydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); close.click(); }
      else if (event.key === 'Tab' && this.panel?.querySelectorAll) {
        const items = [...this.panel.querySelectorAll<HTMLElement>('button,input,select,[tabindex="0"]')].filter(e => !(e as HTMLInputElement).disabled);
        const first = items[0], last = items.at(-1);
        if (first && (document.activeElement === this.panel || event.shiftKey && document.activeElement === first || !event.shiftKey && document.activeElement === last)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
      }
    };
    this.controls = renderMultiViewControls(content, { plan: () => this.plan, apply: p => this.apply(p), sets: () => this.sets().map(s => ({ id: s.id, name: s.name })), enabled: () => this.enabled, enable: enabled => this.enable(enabled),
      selectPane: pane => this.selectPane(pane), selected: () => this.selected, autoPaused: () => !this.masterAuto });
    this.panel.focus();
  }
  close() { if (this.closed) return; this.closed = true; this.runtime?.close(); this.runtime = null; this.compositor.clear(); this.controls?.(); this.controls = null; this.panel?.remove(); this.button?.remove(); }
}
