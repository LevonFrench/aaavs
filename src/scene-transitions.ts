/** Show-owned scene transitions for the Player: a CRT power cycle (NERV shows), a pixel-art iris and a game-screen scroll (sprite shows) and a
 * channel-change static (between two different shows). Original Canvas2D compositions, no third-party asset or code.
 *
 * Contract (docs/design/TRANSITIONS-V2.md 2.1 and 4): every frame is a pure function of (id, seed, progress, w, h, env.seconds/beatsTotal/bpm), so a seek
 * replays it; the only state is the cached static scratch, which is itself a pure function of (seed, pattern index, grid). progress <= 0 or NaN draws
 * exactly `old` and progress >= 1 exactly `next` (one full-frame drawImage each). Identity transforms only. S3: the static pattern changes at most
 * 4 times per second; S4: the CRT line is the only bright decoration and stays under 1% of the frame; S5: one dark excursion per pixel. */
import { normalizeEnv } from './mpc-transition.ts';
import type { TransitionEnv } from './mpc-transition.ts';
import { hash32, seededRandom, subSeed } from './mpc-transition-fx.ts';
import type { FxCanvas } from './mpc-transition-fx.ts';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export type SceneTransitionId = 'crt' | 'iris' | 'scroll' | 'static';
export const SCENE_TRANSITION_IDS: readonly SceneTransitionId[] = Object.freeze(['crt', 'iris', 'scroll', 'static'] as const);
export const isSceneTransitionId = (x: unknown): x is SceneTransitionId => typeof x === 'string' && (SCENE_TRANSITION_IDS as readonly string[]).includes(x);

/** Nominal classic style index per id, for logs and announcements only: CRT Off 22, Octagon Iris 19, R/L Push 2, Cross dissolve 1. */
const MODE: Record<SceneTransitionId, number> = { crt: 22, iris: 19, scroll: 2, static: 1 };
const INK = '#050605', CRT_LINE = '#dfeaf5', TAU = Math.PI * 2;
/** Static grey levels: 70..150 in steps of 5, so luminance swings between neighbouring cells stay small. */
const GREY = Array.from({ length: 17 }, (_, i) => { const g = 70 + i * 5; return `rgb(${g},${g},${g})`; });

const ease = (t: number): number => (1 - Math.cos(Math.min(1, Math.max(0, t)) * Math.PI)) / 2;
const smooth01 = (a: number, b: number, x: number): number => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
const farthest = (cx: number, cy: number, w: number, h: number): number => Math.max(Math.hypot(cx, cy), Math.hypot(w - cx, cy), Math.hypot(cx, h - cy), Math.hypot(w - cx, h - cy));
function dims(source: CanvasImageSource, w: number, h: number): [number, number] {
  const s = source as { width?: unknown; height?: unknown };
  return [typeof s.width === 'number' && s.width > 0 ? s.width : w, typeof s.height === 'number' && s.height > 0 ? s.height : h];
}

interface G { ctx: Ctx; old: CanvasImageSource; next: CanvasImageSource; t: number; w: number; h: number; u: number; step: number; seed: number; smooth: boolean }

const put = (g: G, source: CanvasImageSource, x = 0, y = 0, w = g.w, h = g.h): void => g.ctx.drawImage(source, x, y, w, h);
/** Frame-space slice (x, y, sw, sh) of `source` drawn at (dx, dy); sources of another size are scaled into frame space. */
function slice(g: G, source: CanvasImageSource, x: number, y: number, sw: number, sh: number, dx: number, dy: number): void {
  if (sw <= 0 || sh <= 0) return;
  const [pw, ph] = dims(source, g.w, g.h), fx = pw / g.w, fy = ph / g.h;
  g.ctx.drawImage(source, x * fx, y * fy, sw * fx, sh * fy, dx, dy, sw, sh);
}

// ---- crt -----------------------------------------------------------------------------------------------------------------------------------------

/** Power-down then power-up through ink. c is the collapse: 0 full picture, 1 gone (t = 0.5). Vertical collapse to a 2u line, then the line shrinks to a dot;
 * the second half is the exact mirror, drawn with `next`. The bright line only exists while the picture is at most 6u tall (S4, under 1% of the frame). */
function crt(g: G): void {
  const { ctx, w, h, u, t } = g, first = t < .5, c = first ? 2 * t : 2 * (1 - t), lh = Math.min(2 * u, h), source = first ? g.old : g.next;
  let ww = w, hh = h;
  if (c < .6) hh = Math.min(h, Math.max(lh, Math.round(h * (1 - Math.pow(c / .6, 3)))));
  else { const q = (c - .6) / .4; hh = lh; ww = Math.round(w * (1 - q * q)); }
  if (hh < h || ww < w) { ctx.fillStyle = INK; ctx.fillRect(0, 0, w, h); }
  if (ww < 1) return;
  const x = Math.round((w - ww) / 2), y = Math.round((h - hh) / 2);
  if (hh === h && ww === w) { put(g, source); return; }
  ctx.imageSmoothingEnabled = true; put(g, source, x, y, ww, hh); ctx.imageSmoothingEnabled = g.smooth;
  if (hh <= 6 * u) { ctx.globalAlpha = .85; ctx.fillStyle = CRT_LINE; ctx.fillRect(x, Math.round((h - lh) / 2), ww, lh); ctx.globalAlpha = 1; }
}

// ---- iris ----------------------------------------------------------------------------------------------------------------------------------------

/** Circle closes on old (ink outside) during [0, 0.5) and opens on next during [0.5, 1); radius snapped to whole `step` pixels, centre seeded within +-10%. */
function iris(g: G): void {
  const { ctx, w, h, t, step } = g, r = seededRandom(subSeed(g.seed, 0x100 + 19));
  const cx = Math.round(w / 2 + (r() * 2 - 1) * .1 * w), cy = Math.round(h / 2 + (r() * 2 - 1) * .1 * h), far = farthest(cx, cy, w, h);
  const rMax = Math.ceil((far + 1) / step) * step, first = t < .5, k = first ? 1 - ease(2 * t) : ease(2 * t - 1), R = Math.round(rMax * k / step) * step, source = first ? g.old : g.next;
  if (R >= far) { put(g, source); return; }
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
  if (R <= 0) return;
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, TAU); ctx.clip(); put(g, source); ctx.restore();
}

// ---- scroll --------------------------------------------------------------------------------------------------------------------------------------

/** Game-screen scroll: old leaves while next enters from the opposite edge, offset eased and snapped to whole `step` pixels (so the pictures always abut). */
function scroll(g: G): void {
  const { w, h, t, step } = g, dir = Math.floor(seededRandom(subSeed(g.seed, 0x100 + 2))() * 4), horizontal = dir < 2, sign = dir % 2 === 0 ? -1 : 1, extent = horizontal ? w : h;
  const off = Math.min(extent, Math.round(ease(t) * extent / step) * step);
  const at = (o: number): [number, number] => horizontal ? [o, 0] : [0, o];   // sign: -1 moves toward the origin (left/up)
  if (off < extent) put(g, g.old, ...at(sign * off), w, h);
  if (off > 0) put(g, g.next, ...at(sign * off - sign * extent), w, h);
}

// ---- static --------------------------------------------------------------------------------------------------------------------------------------

const STATIC_ALPHA = .85, TEAR_END = .3, TUNE_END = .7;

/** Channel change: tearing old under rising static, a full static frame with a drifting dark tuning bar, then next under fading static. */
function staticCut(g: G, noise: (index: number, cols: number, rows: number) => CanvasImageSource, env: Partial<TransitionEnv> | undefined): void {
  const { ctx, w, h, t } = g, e = normalizeEnv(env), seconds = e.seconds ?? e.beatsTotal * 60 / e.bpm, index = Math.max(0, Math.floor(t * seconds * 4));
  const cols = Math.min(64, w), rows = Math.min(36, h);
  const overlay = (alpha: number): void => {
    if (alpha < .004) return;
    ctx.globalAlpha = alpha; ctx.imageSmoothingEnabled = false; put(g, noise(index, cols, rows)); ctx.imageSmoothingEnabled = g.smooth; ctx.globalAlpha = 1;
  };
  if (t < TEAR_END) {
    const a = t / TEAR_END, r = seededRandom(subSeed(g.seed, 0x100 + 1)), n = 3 + Math.floor(r() * 4), amax = Math.max(1, Math.round(w * .12));
    put(g, g.old);
    for (let i = 0; i < n; i++) {
      const sh = Math.max(1, Math.round(h * (.03 + r() * .1))), y = Math.floor(r() * (h - sh + 1)), sign = r() < .5 ? -1 : 1, vary = .5 + .5 * hash32(i, index, g.seed) / 4294967296;
      const off = Math.min(w - 1, Math.round(a * a * amax * vary)) * sign, m = Math.abs(off);
      if (m === 0) continue;
      if (off > 0) { slice(g, g.old, 0, y, w - m, sh, m, y); slice(g, g.old, w - m, y, m, sh, 0, y); }
      else { slice(g, g.old, m, y, w - m, sh, 0, y); slice(g, g.old, 0, y, m, sh, w - m, y); }
    }
    overlay(STATIC_ALPHA * a);
  } else if (t < TUNE_END) {
    const alpha = STATIC_ALPHA + (1 - STATIC_ALPHA) * (smooth01(TEAR_END, .4, t) - smooth01(.6, TUNE_END, t)), bar = Math.max(1, Math.round(h * .08)), p = (t - TEAR_END) / (TUNE_END - TEAR_END);
    put(g, t < .5 ? g.old : g.next); overlay(alpha);
    ctx.globalAlpha = .75; ctx.fillStyle = INK; ctx.fillRect(0, Math.round(-bar + p * (h + bar)), w, bar); ctx.globalAlpha = 1;
  } else { put(g, g.next); overlay(STATIC_ALPHA * (1 - (t - TUNE_END) / (1 - TUNE_END))); }
}

// ---- class ---------------------------------------------------------------------------------------------------------------------------------------

export class SceneTransition {
  readonly id: SceneTransitionId;
  /** A nominal classic style index for logs and announcements: crt 22, iris 19, scroll 2, static 1. */
  readonly mode: number;
  readonly requested: number;
  private readonly seed: number;
  private readonly smooth: boolean;
  private readonly createCanvas: () => FxCanvas;
  private scratch: FxCanvas | null = null;
  private built = '';

  constructor(id: SceneTransitionId, options: { seed: number; createCanvas?: () => HTMLCanvasElement | OffscreenCanvas; smooth?: boolean }) {
    this.id = id; this.mode = this.requested = MODE[id]; this.seed = options.seed >>> 0; this.smooth = options.smooth === true;
    this.createCanvas = options.createCanvas ?? (() => document.createElement('canvas'));
  }

  /** The static pattern `index` on a cols x rows scratch (one fillRect per cell, at most 64 x 36), rebuilt only when the index or the grid changes. */
  private noise(index: number, cols: number, rows: number): CanvasImageSource {
    const canvas = this.scratch ??= this.createCanvas(), key = `${cols}x${rows}:${index}`;
    if (canvas.width !== cols || canvas.height !== rows) { canvas.width = cols; canvas.height = rows; this.built = ''; }
    if (this.built !== key) {
      const sc = canvas.getContext('2d') as Ctx | null;
      if (!sc) throw Error('Transition canvas unavailable');
      const random = seededRandom(subSeed(this.seed, 0x200 + index));
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) { sc.fillStyle = GREY[Math.floor(random() * GREY.length)]!; sc.fillRect(x, y, 1, 1); }
      this.built = key;
    }
    return canvas;
  }

  /** Draw one frame; each style draws its own base, so the caller must not draw `old` first. */
  draw(ctx: Ctx, old: CanvasImageSource, next: CanvasImageSource, progress: number, w: number, h: number, env?: Partial<TransitionEnv>): void {
    ctx.globalAlpha = 1; ctx.imageSmoothingEnabled = this.smooth;
    if (!(progress > 0)) { ctx.drawImage(old, 0, 0, w, h); return; }
    if (progress >= 1) { ctx.drawImage(next, 0, 0, w, h); return; }
    const g: G = { ctx, old, next, t: progress, w, h, u: Math.max(1, Math.round(h / 360)), step: Math.max(1, Math.round(w / 160)), seed: this.seed, smooth: this.smooth };
    if (this.id === 'crt') crt(g); else if (this.id === 'iris') iris(g); else if (this.id === 'scroll') scroll(g); else staticCut(g, (i, c, r) => this.noise(i, c, r), env);
    ctx.globalAlpha = 1; ctx.imageSmoothingEnabled = this.smooth;
  }
}
