// Night Desk: the plate base. One render order for every plate, so the whole show reads as one desk:
//   ground (tube black + the plate's own shader) -> vector lines (LineBatch, additive phosphor) -> panels (Canvas2D)
//   -> the entry wipe -> chrome (one header line, one footer line) -> the pre-drop collapse -> CRT pass -> post.
// A plate that opens on a drop is "hot": its first frame is whole (the drop never lands on a wiping plate).
import type * as THREE from 'three';
import type { AudioData } from '../../show/audio.ts';
import { Scene, type Frame, type PostOverrides } from '../../show/scene.ts';
import { type FSPass, Layer2D } from '../../show/gl.ts';
import { LineBatch } from '../../show/lines.ts';
import { clamp } from '../../show/util.ts';
import { makeScanPass } from '../nerv/_eva.ts';
import { Cam, chrome, collapseOverlay, deskPost, lin, loadDeskFonts, makeGround, songState, startsHot, thump, wipeCover, type ChromeInfo, type SongState } from './kit.ts';

export interface Draw {
  f: Frame; s: SongState; lb: LineBatch; c: CanvasRenderingContext2D; au: AudioData; t: number;
  /** The refresh on the kick, 0..1. */
  th: number;
  /** The window on the song's own grid: its length in bars, bars elapsed, 0..1 progress that reaches 1 as the last beat starts. */
  bars: number; el: number; prog: number;
  beatsLeft: number; barsLeft: number;
  /** True on the window's last bar, and on its last beat. */
  last: boolean; zero: boolean;
  /** Beats per bar, the beat within the bar (0-based), the phase of the bar and of the beat. */
  bpb: number; bib: number; barPh: number; bph: number;
  /** Whole beats since the window started. */
  nb: number;
}

export abstract class DeskPlate extends Scene {
  L = new Layer2D();
  lb = new LineBatch(30000);
  scan = makeScanPass(.24);
  ground!: FSPass;
  cam = new Cam();
  hot = false;
  abstract info(): ChromeInfo;
  /** GLSL defining `vec3 plate(vec2 p)` and its uniforms, or undefined for the bare tube. */
  groundGlsl(): string | undefined { return undefined; }
  groundUniforms(): Record<string, THREE.IUniform> { return {}; }
  post(_d: Draw): Parameters<typeof deskPost>[2] { return {}; }
  setup(): void {}
  /** Per-frame ground uniforms. */
  groundFrame(_d: Draw, _u: Record<string, THREE.IUniform>): void {}
  abstract draw(d: Draw): void;
  /** Drawn over the chrome (a plate's own sign-off, for example). */
  overlay(_d: Draw): void {}

  override async init() {
    await loadDeskFonts();
    this.ground = makeGround(this.groundGlsl(), this.groundUniforms());
    const { audio: au, start } = this.ctx, s = songState(au, start + 1e-3);
    this.hot = startsHot(this.ctx.params.enterFull, s, songState(au, start + s.beat * .5).impact);
    this.setup();
  }

  render(f: Frame, out: THREE.WebGLRenderTarget): PostOverrides {
    const { renderer, audio: au, comp, start, end } = this.ctx;
    const s = songState(au, f.t), lb = this.lb, L = this.L, info = this.info();
    lb.clear(); L.clear();
    const b0 = au.songBarAt(start), b1 = au.songBarAt(end), bars = Math.max(1, b1 - b0), sb = au.songBarAt(f.t), bpb = au.beatsPerBar || 4;
    const barPh = sb - Math.floor(sb), beatsLeft = Math.max(0, au.beatAt(end) - f.beat), barsLeft = Math.max(0, b1 - sb);
    const d: Draw = {
      f, s, lb, c: L.ctx, au, t: f.t, th: thump(f, au), bars, el: sb - b0, prog: clamp((sb - b0) / Math.max(.5, bars - 1 / bpb)),
      beatsLeft, barsLeft, last: barsLeft <= 1 + 1e-6, zero: beatsLeft <= 1 + 1e-6,
      bpb, bib: Math.min(bpb - 1, Math.floor(barPh * bpb + 1e-6)), barPh, bph: f.beatPhase,
      nb: Math.max(0, Math.floor(f.beat + 1e-6) - Math.floor(au.beatAt(start) + 1e-3)),
    };
    const u = this.ground.u, tube = lin(info.tube);
    u.t!.value = f.t; u.uThump!.value = d.th; u.uOn!.value = 1; (u.uTube!.value as THREE.Vector3).set(tube[0], tube[1], tube[2]);
    this.groundFrame(d, u);
    this.ground.render(renderer, out);
    L.ctx.textBaseline = 'alphabetic';
    this.draw(d);
    lb.render(renderer, out);
    if (!this.hot) wipeCover(L.ctx, f.lt / s.beat, info.tube);
    chrome(L.ctx, f, au, s, info);
    collapseOverlay(L.ctx, s);
    this.overlay(d);
    comp.draw(renderer, L.upload(), out);
    this.scan.u.t!.value = f.t;
    this.scan.render(renderer, out);
    return deskPost(f, s, this.post(d));
  }
}
