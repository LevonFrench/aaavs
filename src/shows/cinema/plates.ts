import type * as THREE from 'three';
import { Scene, type Frame, type SceneClass } from '../../show/scene.ts';
import { Layer2D, clearRT } from '../../show/gl.ts';
import { CINEMA_PLATES, type CinemaPlate } from './show-def.ts';
import { paintCinema, type CinemaState } from './paint.ts';

/** Per-plate post: screen graphics glow, a little grain and chromatic fringe; the worn console gets more of both. */
const POST: Record<CinemaPlate, { bloom: number; grain: number; ca: number; halation: number }> = {
  scanner: { bloom: .55, grain: .03, ca: .2, halation: .12 },
  sweep: { bloom: .4, grain: .03, ca: .25, halation: .06 },
  dial: { bloom: .45, grain: .025, ca: .2, halation: .05 },
  surveil: { bloom: .15, grain: .07, ca: .35, halation: .02 },
  spinner: { bloom: .35, grain: .08, ca: .6, halation: .08 },
};

function plate(id: CinemaPlate): SceneClass {
  return class extends Scene {
    layer = new Layer2D();
    render(f: Frame, out: THREE.WebGLRenderTarget) {
      const { renderer, audio, start, end } = this.ctx, section = audio.sectionAt(f.t);
      const s: CinemaState = { au: audio, t: f.t, beat: f.beat, bar: f.bar, beatPhase: f.beatPhase, barPhase: f.barPhase,
        p: f.p, start, end, bars: Math.max(0, audio.barAt(f.t) - audio.barAt(start)), a: f.a, role: section.role, sectionAge: f.t - section.start };
      clearRT(renderer, out);
      this.layer.clear();
      paintCinema(this.layer.ctx, id, s);
      this.ctx.comp.draw(renderer, this.layer.upload(), out);
      const drop = section.role === 'drop' && s.sectionAge >= 0 && s.sectionAge < .3 ? Math.pow(1 - s.sectionAge / .3, 2) : 0;
      return { ...POST[id], bloomThreshold: .55, vignette: .3, hud: 0, exposure: 1, flash: drop * .06 };
    }
    override dispose() { /* Layer2D textures are released with the scene's renderer */ }
  };
}
export const CINEMA_SCENE_CLASSES: Readonly<Record<string, SceneClass>> = Object.fromEntries(CINEMA_PLATES.map(id => [id, plate(id)]));
