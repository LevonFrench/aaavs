import type * as THREE from 'three';
import { Scene, type Frame, type SceneClass } from '../../show/scene.ts';
import { Layer2D, clearRT } from '../../show/gl.ts';
import { VJ_PLATES, VJ_VARIANTS } from './show-def.ts';
import { paintVj } from './paint.ts';

function plate(id: string): SceneClass {
  const variant = VJ_VARIANTS[id]!;
  return class extends Scene {
    layer = new Layer2D();
    render(f: Frame, out: THREE.WebGLRenderTarget) {
      const { renderer, audio, start, end } = this.ctx, section = audio.sectionAt(f.t);
      clearRT(renderer, out);
      this.layer.clear();
      paintVj(this.layer.ctx, variant, { au: audio, t: f.t, start, end, role: section.role, sectionP: section.p, sectionAge: f.t - section.start });
      this.ctx.comp.draw(renderer, this.layer.upload(), out);
      const age = f.t - section.start, drop = section.role === 'drop' && age >= 0 && age < .25 ? Math.pow(1 - age / .25, 2) : 0;
      return { bloom: .7, bloomThreshold: .35, bloomKnee: .5, bloomRadius: .8, halation: .05, vignette: .25, grain: .02, ca: .3, hud: 0, exposure: 1, flash: drop * .05 };
    }
  };
}
export const VJ_SCENE_CLASSES: Readonly<Record<string, SceneClass>> = Object.fromEntries(VJ_PLATES.map(id => [id, plate(id)]));
