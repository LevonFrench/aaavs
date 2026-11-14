/** GPU crossfades for the show worker's preset dialect (transitions v3, docs/design/TRANSITIONS-V3.md section 6).
 *
 * A clocked fade composed by the show engine used to read both plates back into two Canvas2D surfaces and draw the transition there
 * (src/nerv-legacy-render.ts drawNervTransition). For the classic styles that are plain arithmetic per pixel (Cross dissolve, the four
 * pushes, the four wipes, Cut) this module mixes the two plates on the GPU instead: the previous plate is rendered into the engine's final
 * target and copied to a texture of its own, the current plate is rendered into the final target, and one full-screen pass writes the
 * mix to the canvas. No readback, no 2D copies. Every other style (the fx styles, the show-owned transitions, letterboxed output) keeps
 * the Canvas2D path, which stays the fallback (`?opt=-gpuxfade`).
 *
 * Deterministic: the geometry is `gpuTransitionGeometry`, a pure function of (style, progress, size) with the Canvas2D path's exact
 * integer offsets (floor of the eased progress times the size) and its linear dissolve; pixels match the Canvas2D path within 8-bit
 * blending rounding, which a GPU makes the same way on every frame. */
import * as THREE from 'three';
import { FSPass } from './gl.ts';
import { TRANSITION_CUT, transitionProgress } from '../mpc-transition.ts';

/** Styles the GPU path draws (resolved, concrete indices). */
export const GPU_TRANSITION_MODES: ReadonlySet<number> = new Set([1, 2, 3, 4, 5, 10, 11, 12, 13, TRANSITION_CUT]);
export const gpuTransitionSupported = (mode: number): boolean => GPU_TRANSITION_MODES.has(mode);

export interface GpuTransitionGeometry {
  /** 0 old only, 1 next only, 2 dissolve, 3 push, 4 wipe. */
  readonly kind: 0 | 1 | 2 | 3 | 4;
  /** Dissolve weight of `next` (linear progress, as the Canvas2D globalAlpha). */
  readonly alpha: number;
  /** Push: whole-pixel offset of the old plate (the next plate sits one frame behind it). */
  readonly dx: number; readonly dy: number;
  /** Wipe: the pixel rectangle that shows `next` (x0 <= x < x1, y0 <= y < y1; top-left origin). */
  readonly rect: readonly [number, number, number, number];
}

/** The geometry of a classic style at `progress` on a w x h frame, exactly as AvsTransition.draw lays it out. */
export function gpuTransitionGeometry(mode: number, progress: number, w: number, h: number): GpuTransitionGeometry {
  const none = { alpha: 0, dx: 0, dy: 0, rect: [0, 0, 0, 0] as const };
  const t = progress >= 1 ? 1 : progress > 0 ? progress : 0;
  if (t >= 1 || mode === TRANSITION_CUT) return { kind: 1, ...none };
  if (t <= 0) return { kind: 0, ...none };
  const s = transitionProgress(t), x = Math.floor(s * w), y = Math.floor(s * h);
  switch (mode) {
    case 1: return { kind: 2, ...none, alpha: t };
    case 2: return { kind: 3, ...none, dx: x };
    case 3: return { kind: 3, ...none, dx: -x };
    case 4: return { kind: 3, ...none, dy: y };
    case 5: return { kind: 3, ...none, dy: -y };
    case 10: return { kind: 4, ...none, rect: [0, 0, x, h] };
    case 11: return { kind: 4, ...none, rect: [w - x, 0, w, h] };
    case 12: return { kind: 4, ...none, rect: [0, 0, w, y] };
    case 13: return { kind: 4, ...none, rect: [0, h - y, w, h] };
    default: throw new Error(`style ${mode} has no GPU path`);
  }
}

// Canvas pixel coordinates (top-left origin): the fragment's pixel `c`, a plate sampled at pixel q through `at(tex, q)`.
const FRAG = /* glsl */ `
uniform sampler2D old; uniform sampler2D nxt; uniform int kind; uniform float alpha; uniform vec2 off; uniform vec4 rect; uniform vec2 size;
vec4 at(sampler2D tex, vec2 q) { return texelFetch(tex, ivec2(int(q.x), int(size.y - 1.0 - q.y)), 0); }
void main() {
  vec2 c = vec2(floor(gl_FragCoord.x), size.y - 1.0 - floor(gl_FragCoord.y));
  if (kind == 0) { fragColor = at(old, c); return; }
  if (kind == 1) { fragColor = at(nxt, c); return; }
  if (kind == 2) { fragColor = mix(at(old, c), at(nxt, c), alpha); return; }
  if (kind == 3) {
    // the old plate moved by off; the next plate one frame further back along the motion
    vec2 q = c - off;
    if (q.x >= 0.0 && q.x < size.x && q.y >= 0.0 && q.y < size.y) { fragColor = at(old, q); return; }
    vec2 back = off.x != 0.0 ? vec2(sign(off.x) * size.x, 0.0) : vec2(0.0, sign(off.y) * size.y);
    fragColor = at(nxt, q + back); return;
  }
  bool inside = c.x >= rect.x && c.x < rect.z && c.y >= rect.y && c.y < rect.w;
  fragColor = inside ? at(nxt, c) : at(old, c);
}`;

/** The GPU compositor of one show worker: a copy of the previous plate and the mix pass. Lazily allocated, released with `release()`. */
export class GpuTransition {
  private keep: THREE.WebGLRenderTarget | null = null;
  private copy: FSPass | null = null;
  private mix: FSPass | null = null;

  /** Copy `frame` (the engine's final target, holding the previous plate) into the transition's own texture. */
  hold(renderer: THREE.WebGLRenderer, frame: THREE.Texture, w: number, h: number): void {
    if (!this.keep || this.keep.width !== w || this.keep.height !== h) {
      this.keep?.dispose();
      this.keep = new THREE.WebGLRenderTarget(w, h, { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    }
    this.copy ??= new FSPass(`uniform sampler2D src; void main(){ fragColor = texelFetch(src, ivec2(gl_FragCoord.xy), 0); }`, { src: { value: null } });
    this.copy.u.src!.value = frame;
    this.copy.render(renderer, this.keep);
  }

  /** Draw the held previous plate and `next` (the engine's final target, holding the current plate) to the canvas. */
  draw(renderer: THREE.WebGLRenderer, next: THREE.Texture, mode: number, progress: number, w: number, h: number): void {
    if (!this.keep) throw new Error('GpuTransition.draw before hold');
    const g = gpuTransitionGeometry(mode, progress, w, h);
    this.mix ??= new FSPass(FRAG, { old: { value: null }, nxt: { value: null }, kind: { value: 0 }, alpha: { value: 0 }, off: { value: new THREE.Vector2() }, rect: { value: new THREE.Vector4() }, size: { value: new THREE.Vector2() } });
    const u = this.mix.u;
    u.old!.value = this.keep.texture; u.nxt!.value = next; u.kind!.value = g.kind; u.alpha!.value = g.alpha;
    (u.off!.value as THREE.Vector2).set(g.dx, g.dy); (u.rect!.value as THREE.Vector4).set(g.rect[0], g.rect[1], g.rect[2], g.rect[3]); (u.size!.value as THREE.Vector2).set(w, h);
    this.mix.render(renderer, null);
  }

  release(): void {
    this.keep?.dispose(); this.keep = null;
    for (const p of [this.copy, this.mix]) p?.mat.dispose();
    this.copy = this.mix = null;
  }
}
