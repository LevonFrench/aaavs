// Long Haul: the song grammar, pure (no GL): section phase, the last-beat collapse before a drop, the drop impact, the
// kick thump and the shared post. Checked by tools/check-haul.mjs.
import type { AudioData } from '../../show/audio.ts';
import type { Frame, PostOverrides } from '../../show/scene.ts';
import { clamp, hash, pulse } from '../../show/util.ts';

const PHASE: Record<string, string> = { intro: 'PRE-FLIGHT', groove: 'CRUISE', build: 'SPOOL-UP', drop: 'TRANSIT', break: 'QUIET RUN', breakdown: 'QUIET RUN', outro: 'APPROACH' };
export interface SongState {
  role: string; phase: string; sectionStart: number; sectionEnd: number; sectionP: number;
  /** 0..1 over the last beat before a drop (the console collapses to a line); 0 otherwise. */
  collapse: number;
  /** 1 at a drop downbeat, decaying (the impact); 0 elsewhere. */
  impact: number;
  /** True while a drop section plays. */
  transit: boolean;
  /** Bars left in the section (ceil) and the exact fraction. */
  barsLeft: number; barsLeftF: number;
  /** Beat length (s). */
  beat: number;
}
export function songState(au: AudioData, t: number): SongState {
  const s = au.sectionAt(t), next = au.sections[s.i + 1], beat = 60 / Math.max(40, au.bpm);
  const toNext = next ? next.start - t : Infinity;
  const collapse = next && next.role === 'drop' && s.role !== 'drop' && toNext < beat ? clamp(1 - toNext / beat) : 0;
  const impact = s.role === 'drop' && t - s.start < 1.2 ? pulse(t, s.start, .16) : 0;
  const barsLeftF = Math.max(0, au.songBarAt(s.end) - au.songBarAt(t));
  return { role: s.role, phase: PHASE[s.role] ?? 'CRUISE', sectionStart: s.start, sectionEnd: s.end, sectionP: s.p, collapse, impact,
    transit: s.role === 'drop', barsLeft: Math.ceil(barsLeftF - 1e-6), barsLeftF, beat };
}

/** Explicit preset entrances have the same full first frame as a planned drop. */
export function startsHot(enterFull: unknown, state: Pick<SongState, 'transit' | 'collapse'>, nextImpact: number): boolean {
  return enterFull === true || state.transit || state.collapse > 0 || nextImpact > .2;
}

/** The sidechain thump 0..1 on the kick, faded out with the drums. */
export const thump = (f: Frame, au: AudioData) => (1 - au.pump(f.t)) * clamp(f.a.drums * 1.4);

/** Shared post: phosphor bloom, a little grain and fringe; the drop impact flashes, punches in and shakes. */
export function haulPost(f: Frame, s: SongState, o: Partial<{ bloom: number; ca: number; grain: number; halation: number; zoom: number }> = {}): PostOverrides {
  const k = s.impact, kick = f.a.kick;
  const sh = k > .02 ? 14 * k : 0;
  return {
    exposure: 1, bloom: (o.bloom ?? .8) + .35 * k + .1 * kick, bloomThreshold: .62, bloomKnee: .5, bloomRadius: .8,
    halation: o.halation ?? .04, ca: (o.ca ?? .35) + 2.2 * k, grain: o.grain ?? .035, vignette: .38, hud: 0,
    flash: .42 * k, zoom: (o.zoom ?? 1) * (1 + .055 * k + .005 * kick),
    shake: [sh * (hash(Math.floor(f.t * 60), 1) - .5) * 2, sh * (hash(Math.floor(f.t * 60), 2) - .5) * 2],
  };
}

