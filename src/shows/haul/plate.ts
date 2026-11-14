// Long Haul: the plate base. One render order for every plate, so the whole show reads as one console:
//   ground (drafting grid + the plate's own shader) â†’ vector lines (LineBatch, additive phosphor) â†’ panels (Canvas2D)
//   â†’ chrome (header, systems tiles, log, phase chip) â†’ the pre-drop collapse â†’ CRT pass â†’ post (bloom, the drop impact).
// A plate that opens on a drop is "hot": everything is on from its first frame (the drop never lands on an empty plate).
import type * as THREE from 'three';
import { startsHot } from './grammar.ts';
import { Scene, type Frame, type PostOverrides } from '../../show/scene.ts';
import { type FSPass, Layer2D } from '../../show/gl.ts';
import { LineBatch } from '../../show/lines.ts';
import { hash } from '../../show/util.ts';
import { makeScanPass } from '../nerv/_eva.ts';
import { Cam, chrome, collapseOverlay, haulPost, loadHaulFonts, makeGround, songState, thump, type ChromeInfo, type SongState } from './kit.ts';

export interface Draw { f: Frame; s: SongState; lb: LineBatch; c: CanvasRenderingContext2D; th: number; on: (group: number) => number }

export abstract class HaulPlate extends Scene {
  L = new Layer2D();
  lb = new LineBatch(26000);
  scan = makeScanPass(.2);
  ground!: FSPass;
  cam = new Cam();
  hot = false;
  abstract info(): ChromeInfo;
  /** GLSL defining `vec3 plate(vec2 p)` and its uniforms, or undefined for the bare grid. */
  groundGlsl(): string | undefined { return undefined; }
  groundUniforms(): Record<string, THREE.IUniform> { return {}; }
  post(_d: Draw): Parameters<typeof haulPost>[2] { return {}; }
  setup(): void {}
  /** Per-frame ground uniforms. */
  groundFrame(_d: Draw, _u: Record<string, THREE.IUniform>): void {}
  abstract draw(d: Draw): void;
  /** Drawn over the chrome (a plate's own power-down, for example). */
  overlay(_d: Draw): void {}

  override async init() {
    await loadHaulFonts();
    this.ground = makeGround(this.groundGlsl(), this.groundUniforms());
    const { audio: au, start } = this.ctx, s = songState(au, start + 1e-3);
    this.hot = startsHot(this.ctx.params.enterFull, s, songState(au, start + s.beat * .5).impact);
    this.setup();
  }

  /** Staggered power-on over the first beat (groups flicker on in order); instant when the plate opens hot. */
  private reveal(f: Frame, g: number) {
    if (this.hot) return 1;
    const p = (f.lt - g * .07) / .26;
    if (p >= 1) return 1;
    if (p <= 0) return 0;
    return hash(Math.floor(f.t * 60), g, 7) < p ? 1 : .18;
  }

  render(f: Frame, out: THREE.WebGLRenderTarget): PostOverrides {
    const { renderer, audio: au, comp } = this.ctx;
    const s = songState(au, f.t), th = thump(f, au);
    const lb = this.lb, L = this.L;
    lb.clear(); L.clear();
    const d: Draw = { f, s, lb, c: L.ctx, th, on: (g) => this.reveal(f, g) };
    const u = this.ground.u;
    u.t!.value = f.t; u.uThump!.value = th; u.uOn!.value = d.on(0);
    this.groundFrame(d, u);
    this.ground.render(renderer, out);
    L.ctx.textBaseline = 'alphabetic';
    this.draw(d);
    lb.render(renderer, out);
    chrome(L.ctx, f, au, s, this.info(), d.on(1));
    collapseOverlay(L.ctx, s);
    this.overlay(d);
    comp.draw(renderer, L.upload(), out);
    this.scan.u.t!.value = f.t;
    this.scan.render(renderer, out);
    return haulPost(f, s, this.post(d));
  }
}
