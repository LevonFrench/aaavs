// Shared fixture for host-level transition checks (transitions v3): the real src/mpc-host.ts bundled with the real transition layer
// (AvsTransition wrapped by a spy that records constructor options and every draw), fake DOM, canvases and timers, and fake workers that
// answer every load ('ready') and render ('frame') on their own, so the scene clock runs through boundaries by itself. No browser or GPU.
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const hostText = readFileSync(resolve('src/mpc-host.ts'), 'utf8');
const spy = `
export class AvsTransition extends RealAvsTransition {
  constructor(mode: number, options?: any) { super(mode, options); const entry = { mode, options, instance: this, draws: [] as any[] }; ((globalThis as any).transitionLog ||= []).push(entry); (this as any).__entry = entry; }
  draw(ctx: any, old: any, next: any, progress: number, w: number, h: number, env?: any) { (this as any).__entry.draws.push({ progress, old: old?.tag, next: next?.tag }); super.draw(ctx, old, next, progress, w, h, env); }
}`;
const sceneSpy = `
export class SceneTransition extends RealSceneTransition {
  constructor(id: any, options?: any) { super(id, options); const entry = { mode: (this as any).mode, scene: id, options, instance: this, draws: [] as any[] }; ((globalThis as any).transitionLog ||= []).push(entry); (this as any).__entry = entry; }
  draw(ctx: any, old: any, next: any, progress: number, w: number, h: number, env?: any) { (this as any).__entry.draws.push({ progress, old: old?.tag, next: next?.tag }); super.draw(ctx, old, next, progress, w, h, env); }
}`;
const hostBuild = await build({stdin: {contents: hostText, resolveDir: resolve('src'), sourcefile: 'mpc-host.ts', loader: 'ts'}, bundle: true, format: 'esm', write: false, logLevel: 'error',
  define: {'import.meta.url': '"https://aaavs.invalid/dist/mpc-host.js"'}, plugins: [{name: 'fixture', setup(b) {
    b.onResolve({filter: /(local-collection|mpc-management|mpc-bitmap-dependencies)\.ts$/}, args => ({path: args.path, namespace: 'fixture'}));
    b.onLoad({filter: /.*/, namespace: 'fixture'}, args => ({contents: args.path.includes('local-collection')
      ? `export async function fetchLocalTitles(){return null;} export async function fetchLocalAvsCatalog(){return globalThis.catalog;} export async function fetchLocalAvsPreset(p){return new Uint8Array(4);}
         export const isSceneKind=p=>p?.kind==='nerv'||p?.kind==='show'; export async function fetchLocalAvsSources(){return new Map();} export function parseLocalAvsSources(){return new Map();}`
      : args.path.includes('management')
        ? `export class PresetManagement{open=false;constructor(a){globalThis.actions=a;return new Proxy(this,{get:(t,k)=>k in t?t[k]:typeof k==='symbol'?undefined:()=>undefined});}}`
        : `export async function loadPresetBitmaps(){return [];}`}));
    b.onLoad({filter: /mpc-transition\.ts$/}, args => ({contents: readFileSync(args.path, 'utf8').replace(/export class AvsTransition\b/, 'class RealAvsTransition') + spy, loader: 'ts', resolveDir: resolve('src')}));
    // the title-card interstitial (src/title-interstitial.ts): every draw is logged in globalThis.titleLog
    b.onLoad({filter: /title-interstitial\.ts$/}, args => ({contents: readFileSync(args.path, 'utf8').replace(/export function drawTitleInterstitial\(/, 'function realDrawTitleInterstitial(')
      + `\nexport function drawTitleInterstitial(...a: Parameters<typeof realDrawTitleInterstitial>) { ((globalThis as any).titleLog ||= []).push({ opacity: a[2], w: a[3], h: a[4], title: a[1].title, artist: a[1].artist }); return realDrawTitleInterstitial(...a); }`, loader: 'ts', resolveDir: resolve('src')}));
    b.onLoad({filter:/lyric-overlay\.ts$/},args=>({contents:readFileSync(args.path,'utf8').replace(/export function drawLyricOverlay\(/,'function realDrawLyricOverlay(')
      + `\nexport function drawLyricOverlay(...a:Parameters<typeof realDrawLyricOverlay>){if(a[2])((globalThis as any).lyricLog ||= []).push({layout:a[2],text:a[1].lines[a[2].line].text});return realDrawLyricOverlay(...a);}`,loader:'ts',resolveDir:resolve('src/show')}));
    // show-owned transitions (src/scene-transitions.ts) are logged like the styles, with `scene: id`
    b.onLoad({filter: /scene-transitions\.ts$/}, args => ({contents: readFileSync(args.path, 'utf8').replace(/export class SceneTransition\b/, 'class RealSceneTransition') + sceneSpy, loader: 'ts', resolveDir: resolve('src')}));
  }}]});
const hostCode = hostBuild.outputFiles[0].text;

export function makeContext(canvas) {
  const state = {imageSmoothingEnabled: true, imageSmoothingQuality: 'low', globalAlpha: 1, fillStyle: '#000', strokeStyle: '#000', globalCompositeOperation: 'source-over', lineWidth: 1};
  return new Proxy({canvas}, {get(t, k) {
    if (k in t) return t[k]; if (typeof k === 'symbol') return undefined; if (k in state) return state[k];
    if (k === 'getImageData') return (x, y, w, h) => ({data: new Uint8ClampedArray(w * h * 4)});
    if (k === 'createPattern') return () => ({}); if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({addColorStop() {}});
    if (k === 'measureText') return s => ({width: String(s).length * 6});
    return () => {};
  }, set(t, k, v) { state[k] = v; return true; }});
}
export const makeCanvas = (width = 640, height = 360) => ({width, height, clientWidth: width, clientHeight: height, style: {}, getContext() { return makeContext(this); }});
const sha = (i) => (0xabc000 + i).toString(16).padStart(64, '0');
export const CATALOG = [
  {kind: 'avs', name: 'avs 0'}, {kind: 'avs', name: 'avs 1'}, {kind: 'avs', name: 'avs 2'},
  {kind: 'show', show: 'pixel-stage', plate: 'select', name: 'stage select'}, {kind: 'show', show: 'pixel-stage', plate: 'duel', name: 'stage duel'}, {kind: 'show', show: 'pixel-stage', plate: 'march', name: 'stage march'},
  {kind: 'nerv', scene: 'magi', name: 'NERV magi'}, {kind: 'nerv', scene: 'radar', name: 'NERV radar'},
].map((row, i) => ({...row, sha256: sha(i), autoEligible: true}));
export const index = name => CATALOG.findIndex(r => r.name === name);

let instance = 0;
export async function boot(order, settings = {}, options = {}) {
  const env = {workers: [], log: [], now: 0, listener: null, raf: null, actions: null};
  globalThis.catalog = CATALOG; globalThis.transitionLog = env.log; env.titles = globalThis.titleLog = []; env.lyrics=globalThis.lyricLog=[];
  globalThis.fetch = async () => { throw new Error('offline fixture'); };
  globalThis.OffscreenCanvas = class { constructor(w, h) { Object.assign(this, makeCanvas(w, h)); } };
  delete globalThis.ResizeObserver; delete globalThis.matchMedia;
  // options.nervLegacy: the device chose the Canvas2D NERV renderer (src/scene-host.ts nervEngine)
  if (options.nervLegacy) globalThis.location = {search: '?nerv=legacy', href: 'https://aaavs.invalid/mpc.html?nerv=legacy'}; else delete globalThis.location;
  const nodes = new Map([['#visualizer', makeCanvas()]]);
  globalThis.document = {hidden: false, baseURI: 'https://aaavs.invalid/mpc.html', body: {append() {}, classList: {add() {}, remove() {}, toggle() {}, contains() { return false; }}},
    createElement() { return makeCanvas(300, 150); }, querySelector(id) { if (!nodes.has(id)) nodes.set(id, {textContent: ''}); return nodes.get(id); }, addEventListener() {}};
  globalThis.window = {chrome: {webview: {postMessage() {}, addEventListener(_, fn) { env.listener = fn; }}}, setTimeout() { return 1; }, addEventListener() {},
    // a song-map session (src/song-map/session.ts) the host adopts instead of building its own: options.songMap = a SongMapJSON (complete)
    ...(options.songMap ? {aaavsSongMap: fakeSongMap(options.songMap)} : {})};
  globalThis.clearTimeout = () => {};
  Object.defineProperty(globalThis, 'performance', {value: {now: () => env.now}, configurable: true});
  globalThis.requestAnimationFrame = fn => { env.raf = fn; }; globalThis.devicePixelRatio = 1;
  let tags = 0;
  globalThis.Worker = class {
    constructor(url) { this.url = String(url); this.requests = []; this.dead = false; this.index = null; env.workers.push(this); }
    postMessage(m) {
      this.requests.push(m);
      if (this.dead) return;
      if (m.type === 'load') queueMicrotask(() => !this.dead && this.onmessage?.({data: {type: 'ready', generation: m.generation, renderer: this.url.includes('nerv-render.worker') ? 'canvas2d' : 'show'}}));
      if (m.type === 'render') { const tag = `w${env.workers.indexOf(this)}#${++tags}`; queueMicrotask(() => !this.dead && this.onmessage?.({data: {type: 'frame', generation: m.generation, sequence: m.sequence, bitmap: {width: 640, height: 360, tag, close() {}}, width: 640, height: 360}})); }
    }
    terminate() { this.dead = true; }
  };
  await import(`data:text/javascript;base64,${Buffer.from(`${hostCode}\n// instance ${++instance}`).toString('base64')}`);
  env.actions = globalThis.actions;
  env.flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  env.msg = data => env.listener({data});
  env.tick = async (n = 1) => { for (let i = 0; i < n; i++) { env.now += 16; env.raf(env.now); await env.flush(); } };
  env.audio = async (position, playing = true) => { env.msg({type: 'audio', playing, position, epoch: 1, pcm: Array(1152).fill(0)}); await env.flush(); await env.tick(2); };
  /** Play from `from` to `to` in 0.05 s steps (no seek is detected). */
  env.play = async (from, to) => { for (let t = from; t <= to + 1e-9; t += .05) await env.audio(+t.toFixed(3), true); };
  env.live = () => env.workers.filter(w => !w.dead);
  env.renders = () => env.workers.flatMap(w => w.requests.filter(r => r.type === 'render').map(r => ({w, r})));
  await env.flush();
  if (options.noSetup) { await env.flush(); await env.audio(0, true); return env; }
  env.actions.activate({id: 'owner-check', name: 'owner check', presets: order.map(n => CATALOG[index(n)].sha256),
    settings: {enabled: true, bars: 0, shuffle: false, minimumRating: 0, transition: 1, beats: 2, durationMs: 1000, keepOld: false, manualFade: true, autoFade: true, ...settings},
    timing: {enabled: true, bpm: 120, offsetSeconds: 0, barsPerScene: 2, seed: 77, ...options.timing}});
  await env.flush(); await env.audio(0, true);
  return env;
}

/** A complete song-map session holding `map` (the host only reads state and calls these). */
export function fakeSongMap(map) {
  const state = {generation: 1, trackId: 'fixture', status: 'complete', origin: 'cache', revision: 7, update: {revision: 7, map, complete: true}, clock: null, cache: 'hit', message: ''};
  return {state, clock: null, authoritative: true, openTrack: async () => {}, feedLive() {}, pauseLive() {}, close() {}, hold() { return 1; }, release() {}, reset() { return 1; }, seek() {}};
}
