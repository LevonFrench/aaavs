/** Curated OFL library. Importing this module never fetches or registers a font.
 * Caches are local to this JS realm: document.fonts on a page, self.fonts in a worker.
 */
import manifest from '../../show-assets/fonts/library/fonts.json';
import { fetchAsset, fontSet } from './canvas.ts';

export interface FontAxis { readonly tag: string; readonly min: number; readonly max: number }
export interface LibraryFont {
  readonly id: string; readonly family: string; readonly files: readonly string[];
  readonly axes: readonly FontAxis[]; readonly mood: readonly string[];
  readonly why: string; readonly license: string; readonly source: string;
}
export const FONT_LIBRARY: readonly LibraryFont[] = Object.freeze(manifest.map(f => Object.freeze({
  ...f, files: Object.freeze(f.files), mood: Object.freeze(f.mood),
  axes: Object.freeze(f.axes.map(a => Object.freeze(a))),
})));
export const FONT_MOODS: readonly string[] = Object.freeze([...new Set(FONT_LIBRARY.flatMap(f => f.mood))]);
/** The existing bundled F.archivo(100, 700); loadEngineFonts supplies it as usual. */
export const FONT_FALLBACK = 'Archivo-1000-700';
const byId = new Map(FONT_LIBRARY.map(f => [f.id, f]));
const byMood = new Map(FONT_MOODS.map(m => [m, FONT_LIBRARY.filter(f => f.mood.includes(m))]));
export function libraryFont(id: string): LibraryFont {
  const f = byId.get(id);
  if (!f) throw new Error(`unknown library font: ${id}`);
  return f;
}
/** Returns a manifest ID, independent of loading state. Numeric seeds use their uint32 bits. */
export function fontFor(mood: string, seed: number): string {
  const candidates = byMood.get(mood);
  if (!candidates?.length) throw new Error(`unknown font mood: ${mood}`);
  if (!Number.isFinite(seed)) throw new Error('font seed must be finite');
  let h = seed >>> 0;
  // A fixed integer mixer; never consume the director's random stream.
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
  h = (h ^ (h >>> 15)) >>> 0;
  return candidates[h % candidates.length]!.id;
}
/** Pure axis values. Drive sweeps the declared ranges (including negative ranges).
 * t is absolute media time, validated here; no integration or hidden clock. With a constant
 * drive the shape holds steady at every time. A beat envelope passed as drive animates it.
 */
export function variationFor(id: string, t: number, drive: number): Readonly<Record<string, number>> {
  const f = libraryFont(id);
  if (!Number.isFinite(t) || !Number.isFinite(drive)) throw new Error('font time and drive must be finite');
  const d = Math.max(0, Math.min(1, drive));
  return Object.fromEntries(f.axes.map(a => {
    // Handjet's ELSH=0 is an empty element; begin with its first visible shape.
    const lo = id === 'handjet' && a.tag === 'ELSH' ? Math.max(1, a.min) : a.min;
    return [a.tag, lo + (a.max - lo) * d];
  }));
}
export function variationSettings(values: Readonly<Record<string, number>>): string {
  return Object.entries(values).map(([tag, v]) => `"${tag}" ${v}`).join(', ') || 'normal';
}
const WEIGHTS: Record<string, number> = { Thin: 100, ExtraLight: 200, Light: 300, Regular: 400,
  Medium: 500, SemiBold: 600, Bold: 700, ExtraBold: 800, Black: 900, Book: 400 };
function descriptors(f: LibraryFont, file: string): FontFaceDescriptors {
  const w = f.axes.find(a => a.tag === 'wght');
  const named = /-(\w+?)(?:Italic)?\.[^.]+$/.exec(file)?.[1] ?? 'Regular';
  return { weight: w ? `${w.min} ${w.max}` : String(WEIGHTS[named] ?? 400),
    style: /italic|IMFeENit/i.test(file) ? 'italic' : 'normal' };
}
/** In tested Chromium, changing a loaded FontFace descriptor left Canvas pixels unchanged.
 * Construction-time variation settings do change the glyphs. Use at most 33 deterministic instances per variable
 * family; bytes are fetched once, and instances are only constructed when requested.
 * variationFor stays continuous for CSS users; Canvas rounds drive to the nearest 1/32.
 */
export const FONT_DRIVE_STEPS = 32;
type State = { status: 'loading' | 'loaded' | 'error'; promise: Promise<void>; family: string; error?: unknown };
const states = new Map<string, State>();
const files = new Map<string, Promise<ArrayBuffer>>();
function instance(id: string, t: number, drive: number) {
  const f = libraryFont(id);
  if (!Number.isFinite(t) || !Number.isFinite(drive)) throw new Error('font time and drive must be finite');
  const step = f.axes.length ? Math.round(Math.max(0, Math.min(1, drive)) * FONT_DRIVE_STEPS) : 0;
  return { f, key: `${id}:${step}`, family: `ShowLibrary-${id}${f.axes.length ? `-v${step}` : ''}`, step };
}
function bytes(path: string): Promise<ArrayBuffer> {
  let p = files.get(path);
  if (!p) { p = fetchAsset(path).then(r => r.arrayBuffer()); files.set(path, p); }
  return p;
}
/** Optional preparation outside a frame. Concurrent callers share the instance promise.
 * All instances share one byte promise per file in this realm. Failures remain cached.
 */
export function loadFont(id: string, t = 0, drive = 0.5): Promise<void> {
  const { f, key, family, step } = instance(id, t, drive), cached = states.get(key);
  if (cached) return cached.promise;
  const settings = variationSettings(variationFor(id, t, step / FONT_DRIVE_STEPS));
  const state: State = { status: 'loading', promise: Promise.resolve(), family };
  states.set(key, state);
  state.promise = Promise.resolve().then(async () => {
    const set = fontSet();
    const faces = await Promise.all(f.files.map(async file => {
      const buffer = await bytes(`fonts/library/${id}/${encodeURIComponent(file)}`);
      // variationSettings is implemented by FontFace in Chromium, but missing from TS DOM types.
      const desc = { ...descriptors(f, file), variationSettings: settings };
      const face = new FontFace(family, buffer, desc);
      await face.load();
      return face;
    }));
    for (const face of faces) set.add(face);
    state.status = 'loaded';
  }).catch(error => { state.status = 'error'; state.error = error; throw error; });
  // Explicit callers still receive rejection; background frame requests never reject unhandled.
  void state.promise.catch(() => {});
  return state.promise;
}
/** Prepare all quantized axis instances before a worker becomes ready. File bytes remain shared per family. */
export async function prepareFontVariations(ids:readonly string[]=FONT_LIBRARY.map(f=>f.id)):Promise<void>{
  // A missing family settles to the stable fallback before the first frame, never halfway through one.
  for(const id of new Set(ids)){const f=libraryFont(id);await Promise.allSettled(Array.from({length:f.axes.length?FONT_DRIVE_STEPS+1:1},(_,step)=>loadFont(id,0,step/FONT_DRIVE_STEPS)));}
}
export function fontStatus(id: string, t = 0, drive = 0.5): 'idle' | 'loading' | 'loaded' | 'error' {
  return states.get(instance(id, t, drive).key)?.status ?? 'idle';
}
/** Synchronous frame API. An unprepared family/drive starts a lazy load and immediately returns
 * Archivo; later frames swap in the loaded instance. No fetch/FontFace work on a prepared frame.
 * Call loadFont(id, t, drive) outside the render loop when exact readiness is needed.
 */
export function fontFamily(id: string, t = 0, drive = 0.5): string {
  const { key } = instance(id, t, drive), state = states.get(key);
  if (!state) { void loadFont(id, t, drive); return FONT_FALLBACK; }
  return state.status === 'loaded' ? state.family : FONT_FALLBACK;
}
