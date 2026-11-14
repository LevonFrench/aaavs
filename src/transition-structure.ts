/** Song-structure-aware transitions (transitions v3, docs/design/TRANSITIONS-V3.md section 2).
 *
 * With a complete song map (src/song-map/, docs/SONG-MAP.md), the selectors Random · all styles (31) and Smart random (32) follow the
 * song instead of the clock alone:
 *  - a boundary on a downbeat inside a drop is a hard cut;
 *  - a boundary inside a build fades for longer the longer the build is (tension), and always finishes by the build's end (the drop);
 *  - a boundary inside a break or breakdown is a Cross dissolve;
 *  - Smart random weighs its styles by the section role at the boundary (intro, groove, break, build, drop, breakdown, outro).
 * Without a song map, for a fixed style and for the classic Random (0), nothing changes: the current behaviour, byte for byte.
 * Pure: the scene clock (lengths), the host (styles) and the checks share it, so a seek replays every decision. */
import { TRANSITION_CUT, TRANSITION_META, normalizeContext, resolveTransitionMode, subSeed, type TransitionContext, type TransitionMeta } from './mpc-transition.ts';
import { seededRandom } from './mpc-transition-fx.ts';
import type { SectionRole } from './song-map/types.ts';

/** What the planner reads from a song map (SongMapJSON fields). */
export interface StructureMap {
  readonly sections: readonly { readonly role: SectionRole; readonly start: number; readonly end: number }[];
  readonly downbeats: readonly number[];
  readonly bpm: number;
  readonly confidence?: {readonly sections:number;readonly downbeat:number;readonly tempo:number};
}
export type StructureReason = 'none' | 'drop-cut' | 'build-tension' | 'break-dissolve' | 'role';
/** Selectors that follow the song. */
export const STRUCTURE_SELECTORS: ReadonlySet<number> = new Set([31, 32]);
/** Longest tension fade, in beats. */
export const TENSION_MAX_BEATS = 16;
/** Style index of a dissolve in breaks. */
export const BREAK_DISSOLVE = 1;
/** Seed salt of the role-weighted pick (TRANSITIONS-V2 3.4 registry: 0 classic, 1 style, 2 smart, 0x44 duration). */
export const SALT_ROLE = 3;

export function confidentStructure(map: StructureMap):boolean {return !!map.confidence && map.confidence.sections>=.55 && map.confidence.downbeat>=.55 && map.confidence.tempo>=.55;}

const roleSection = (map: StructureMap, t: number) => {
  // the section that starts at or before t (a boundary exactly on a section start belongs to the new section)
  let found: StructureMap['sections'][number] | null = null;
  for (const s of map.sections) if (s.start <= t + 1e-6 && t < s.end - 1e-6) found = s;
  return found?.role==='drop'&&!confidentStructure(map)?{...found,role:'groove' as const}:found;
};
/** Whether t lies on a downbeat of the map, within a quarter beat (and 120 ms). */
export function onDownbeat(map: StructureMap, t: number): boolean {
  const tol = Math.min(.12, map.bpm > 0 ? 15 / map.bpm : .12);
  const d = map.downbeats;
  let lo = 0, hi = d.length;
  while (lo < hi) { const m = (lo + hi) >>> 1; if (d[m]! < t) lo = m + 1; else hi = m; }
  return [d[lo - 1], d[lo]].some(x => x !== undefined && Math.abs(x - t) <= tol);
}
export function dropBoundary(map: StructureMap | null | undefined, t: number): boolean {
  return !!map && roleSection(map,t)?.role === 'drop' && onDownbeat(map,t);
}
/** The section role at a boundary (null without a map). */
export function roleAt(map: StructureMap | null | undefined, t: number): SectionRole | null {
  return map ? roleSection(map, t)?.role ?? null : null;
}

export interface StructureLength { readonly seconds: number; readonly beats: number; readonly reason: StructureReason }
/** The fade length at a boundary at time `at` for a planned length (`seconds`, `beats`), or the plan unchanged. 0 seconds is a hard cut.
 *  `requested` is the stored style: only the structure selectors follow the song. */
export function structureLength(map: StructureMap | null | undefined, requested: number, at: number, seconds: number, beats: number): StructureLength {
  if (!map || !STRUCTURE_SELECTORS.has(requested) || !(seconds > 0)) return { seconds, beats, reason: 'none' };
  const section = roleSection(map, at);
  if (!section) return { seconds, beats, reason: 'none' };
  if (section.role === 'drop' && onDownbeat(map, at)) return { seconds: 0, beats: 0, reason: 'drop-cut' };
  if (section.role === 'build' && map.bpm > 0) {
    const spb = 60 / map.bpm, buildBeats = (section.end - section.start) / spb;
    // a quarter of the build, never shorter than the plan, at most 16 beats, and finished by the drop
    const want = Math.min(TENSION_MAX_BEATS, Math.max(beats, Math.round(buildBeats / 4)));
    const room = Math.max(0, section.end - at);
    const s = Math.min(want * spb, room > 0 ? room : seconds);
    if (s > seconds + 1e-9) return { seconds: s, beats: s / spb, reason: 'build-tension' };
  }
  return { seconds, beats, reason: 'none' };
}

/** How much each role likes a style (multiplies Smart random's own weights). */
const ROLE_WEIGHTS: Record<SectionRole, (m: TransitionMeta, i: number) => number> = {
  intro: (m, i) => (i === 23 /* CRT On */ ? 4 : m.family === 'reveal' ? 2 : m.family === 'glitch' ? .3 : 1),
  groove: m => (m.family === 'push' || m.family === 'wipe' || m.family === 'tick' ? 2 : 1),
  break: m => (m.family === 'dissolve' ? 4 : m.family === 'glitch' || m.family === 'tick' ? .2 : 1),
  build: m => (m.family === 'build' ? 4 : m.dramatic ? 2 : m.family === 'dissolve' ? .5 : 1),
  drop: m => (m.family === 'glitch' || m.family === 'tick' ? 3 : m.family === 'dissolve' ? .3 : 1),
  breakdown: m => (m.family === 'dissolve' ? 3 : m.family === 'reveal' ? 1.5 : m.family === 'glitch' ? .2 : 1),
  outro: (m, i) => (i === 22 /* CRT Off */ ? 4 : m.family === 'dissolve' ? 2 : m.family === 'glitch' ? .3 : 1),
};

export interface StructureStyle { readonly mode: number; readonly reason: StructureReason; readonly role: SectionRole | null }
/** The concrete style at a boundary at time `at`. Without a map, or for a style that does not follow the song, this is exactly
 *  `resolveTransitionMode` (the selectors keep resolving as they did). `context` is the selector context (beats, boundary level, pair,
 *  reduced motion). A drop downbeat gives Cut; a break or breakdown gives Cross dissolve; Smart random is weighted by the role. */
export function structureStyle(map: StructureMap | null | undefined, requested: number, seed: number, at: number, context?: Partial<TransitionContext> | null): StructureStyle {
  const plain = (reason: StructureReason = 'none', role: SectionRole | null = null): StructureStyle => ({ mode: resolveTransitionMode(requested, seed, context), reason, role });
  if (!map || !STRUCTURE_SELECTORS.has(requested)) return plain();
  const section = roleSection(map, at);
  if (!section) return plain();
  const role = section.role;
  if (role === 'drop' && onDownbeat(map, at)) return { mode: TRANSITION_CUT, reason: 'drop-cut', role };
  if (role === 'break' || role === 'breakdown') return { mode: BREAK_DISSOLVE, reason: 'break-dissolve', role };
  if (requested !== 32) return plain('none', role);
  // Smart random by role: the selector's own weights times the role's preference, from a salt of its own
  const cx = normalizeContext(context), pool: number[] = [], weights: number[] = [];
  TRANSITION_META.forEach((m, i) => {
    if (m.kind === 'selector' || i === TRANSITION_CUT) return;
    if (cx.beatsTotal < m.minBeats || cx.beatsTotal > m.maxBeats || (cx.reducedMotion && !m.calm)) return;
    const w = (m.kind === 'classic' ? (i === 1 ? 1 : .5) : 1) * (cx.nervPair ? (m.nerv ? 2 : .5) : 1) * (cx.boundary === 0 && m.hit ? 0 : 1) * ROLE_WEIGHTS[role](m, i);
    if (w > 0) { pool.push(i); weights.push(w); }
  });
  if (!pool.length) return plain('none', role);
  const random = seededRandom(subSeed(seed, SALT_ROLE));
  let x = random() * weights.reduce((a, b) => a + b, 0);
  for (let k = 0; k < pool.length; k++) if ((x -= weights[k]!) < 0) return { mode: pool[k]!, reason: 'role', role };
  return { mode: pool[pool.length - 1]!, reason: 'role', role };
}

/** Seed salt of the adaptive timing pick. */
export const SALT_ADAPTIVE = 5;
/** Concrete timings (1 instant, 2 one beat, 3 two beats, 4 one bar, 5 two bars) each section prefers, best first. */
const ADAPTIVE_TIMINGS: Record<SectionRole, readonly (1 | 2 | 3 | 4 | 5)[]> = {
  drop: [1, 2, 3], build: [5, 4, 3], groove: [2, 3, 4], intro: [4, 5, 3], outro: [5, 4], break: [4, 5], breakdown: [5, 4],
};
/**
 * Adaptive timing (the fade timing "Adaptive", stored as 6): with a song map the length follows the section at the boundary instead of a
 * uniform cycle: drops cut or snap in a beat, builds and breakdowns take one or two bars, grooves a beat to a bar. The tempo shifts the
 * choice so the length in seconds stays musical (fast songs one step longer, slow songs one step shorter). The pick is seeded per boundary
 * and weighted towards each section's first preference; only timings allowed by `mask` (bit 0 instant .. bit 4 two bars) are used.
 * Null without a map or section, or when the mask leaves nothing: the caller keeps the plain seeded cycle. Pure, so a seek replays it.
 */
export function adaptiveTiming(map: StructureMap | null | undefined, at: number, mask: number, seed: number, ordinal: number): 1 | 2 | 3 | 4 | 5 | null {
  if (!map) return null;
  const section = roleSection(map, at);
  if (!section) return null;
  const shift = map.bpm >= 150 ? 1 : map.bpm > 0 && map.bpm < 90 ? -1 : 0;
  const allowed = (k: number) => k >= 1 && k <= 5 && ((mask >> (k - 1)) & 1) === 1;
  const prefs = [...new Set(ADAPTIVE_TIMINGS[section.role].map(k => (k === 1 ? 1 : Math.min(5, Math.max(2, k + shift))) as 1 | 2 | 3 | 4 | 5))].filter(allowed);
  if (!prefs.length) return null;
  const random = seededRandom(subSeed((seed ^ Math.imul(ordinal + 1, 0x9e3779b1)) >>> 0, SALT_ADAPTIVE));
  const weights = prefs.map((_, i) => prefs.length - i);
  let x = random() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < prefs.length; i++) if ((x -= weights[i]!) < 0) return prefs[i]!;
  return prefs[prefs.length - 1]!;
}
