// Ported from bizarro/evangelion app/src/engine/hud.ts (MIT, Copyright (c) 2026 Giacomo Magnanini, Luis Bizarro; see THIRD-PARTY-NERV.txt).
// Global overlay: the crop-mark frame (off unless a scene asks for it) and plate captions from
// timeline entries.
import { Layer2D, W, H } from './gl.ts';
import { rgba } from './palette.ts';
import { F, font } from './type.ts';
import { clamp, ease, lerp, prog, smoothstep } from './util.ts';
import { OPT } from './opt.ts';

export interface Caption { start: number; end: number; fig: string; text: string }

export interface HudState {
  /** Overrides from the active scene (via post.hud etc.). */
  opacity: number;
  /** 0..1 the crop-mark frame: 1 in place, 0 flown out past the edges (see PostParams.frame). */
  frame: number;
  /** 0..1: the plate is light (bone paper) — draw captions/crop marks in ink. */
  paper: number;
}

export class Hud {
  layer = new Layer2D();
  private ink = false;
  /** AAAVS (performance): the key of what the layer holds since its last upload (null: nothing uploaded yet). */
  private shown: string | null = null;
  constructor(public captions: Caption[]) {}

  draw(t: number, st: HudState) {
    const L = this.layer;
    // AAAVS: every input of the drawing is in the key, so a frame with the key of the last upload would draw the same pixels: skip
    // the clear, the drawing and the texture upload (on ANGLE Direct3D 11 each upload of a full-size 2D canvas costs about 25 ms at
    // 1080p; the NERV presets never show captions or crop marks, so their HUD is always empty). `?opt=-hud` turns this off.
    if (OPT.hud) {
      const key = this.key(t, st);
      if (key === this.shown) return L.texture;
      this.shown = key;
    }
    L.clear();
    const c = L.ctx;
    if (st.opacity <= 0.001) return L.upload();
    c.globalAlpha = st.opacity;
    this.ink = st.paper > 0.5;
    if (st.frame > 0.001) this.cropMarks(c, st.frame);
    this.caption(c, t);
    return L.upload();
  }

  /** What draw() would show: 'empty' when nothing is drawn (the cleared layer), else every value the drawing reads. */
  private key(t: number, st: HudState) {
    if (st.opacity <= 0.001) return 'empty';
    const marks = st.frame > 0.001, cap = this.captionState(t);
    if (!marks && !cap) return 'empty';
    return `${st.opacity}|${st.paper > 0.5}|${marks ? st.frame : '-'}|${cap ? `${this.captions.indexOf(cap.cap)}:${cap.a}:${cap.n}` : '-'}`;
  }

  /** The caption shown at t, its opacity and the number of letters revealed (null when none is visible). */
  private captionState(t: number) {
    const cap = this.captions.find((k) => t >= k.start && t < k.end);
    if (!cap) return null;
    const a = Math.min(smoothstep(cap.start, cap.start + 0.5, t), 1 - smoothstep(cap.end - 0.6, cap.end, t));
    if (a <= 0) return null;
    return { cap, a, n: Math.floor(cap.text.length * prog(t, cap.start, cap.start + 0.8)) };
  }

  /** Corner marks; as `k` drops they fly out along the diagonals and past the edges. */
  private cropMarks(c: CanvasRenderingContext2D, k: number) {
    const e = ease.inOutCubic(clamp(k));
    c.save();
    c.globalAlpha *= clamp(k * 3);
    c.strokeStyle = this.ink ? rgba('ink', 0.45) : rgba('bone', 0.34);
    c.lineWidth = 1.25;
    const m = lerp(-40, 36, e), l = 22;
    c.beginPath();
    for (const [x, y, sx, sy] of [[m, m, 1, 1], [W - m, m, -1, 1], [m, H - m, 1, -1], [W - m, H - m, -1, -1]] as const) {
      c.moveTo(x + sx * l, y + 0.5 * sy); c.lineTo(x, y + 0.5 * sy); c.lineTo(x, y + sy * l);
    }
    c.stroke();
    c.restore();
  }

  private caption(c: CanvasRenderingContext2D, t: number) {
    const state = this.captionState(t);
    if (!state) return;
    const { cap, a, n } = state;
    c.save();
    c.globalAlpha *= a;
    const x = W - 64, y = H - 66;
    c.textAlign = 'right';
    c.textBaseline = 'alphabetic';
    c.font = font(F.serif(400, true), 26);
    c.fillStyle = this.ink ? rgba('ink', 0.9) : rgba('bone', 0.85);
    // a soft halo keeps the caption legible over busy plates
    c.shadowColor = rgba('ink', 0.85);
    c.shadowBlur = this.ink ? 0 : 10; // no halo on paper: it reads as a pale patch
    // reveal letters left-to-right quickly
    const shown = cap.text.slice(0, n);
    const full = c.measureText(cap.text).width;
    c.textAlign = 'left';
    c.fillText(shown, x - full, y);
    c.font = font(F.mono(500), 13);
    c.letterSpacing = '3px';
    c.fillStyle = this.ink ? rgba('blood', 1) : rgba('signal', 1);
    c.fillText(cap.fig, x - full, y - 34);
    c.restore();
  }
}
