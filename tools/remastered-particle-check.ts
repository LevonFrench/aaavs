import { readFileSync } from 'node:fs';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { AvsEffectRegistry, type AvsLineRenderState } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank, blendPixel } from '../src/avs/framebuffer.ts';
import { blendLine } from '../src/avs/effects/core.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { RemasteredMovingParticleState } from '../src/avs/remastered-particle.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

let assertions = 0;
const check = (condition: boolean, label: string) => { assertions++; if (!condition) throw new Error(label); };
const blank = new Uint8Array(576);
const component = (words: number[]): AvsComponent => ({ effectId: 8, apeId: null,
  payload: new Uint8Array(Int32Array.from(words).buffer), path: '1', fileOffset: 0, children: [], list: null, listCode: null });
const line = (blendMode: number, adjustableAlpha = 97): AvsLineRenderState => ({ blendMode, adjustableAlpha, lineWidth: 1 });
const audio = (beat: boolean): AvsAudioFrame => ({ waveform: [blank, blank], spectrum: [blank, blank], beat, beatLevel: 0 });
function descendants(nodes: readonly AvsComponent[]): AvsComponent[] {
  return nodes.flatMap(node => [node, ...descendants(node.children)]);
}
function compare(c: AvsComponent, mode: number, alpha: number, label: string): void {
  const registry = registerAvsBeatParticleEffects(new AvsEffectRegistry());
  const classic = registry.handler(c)!;
  const state = new RemasteredMovingParticleState(c, 41, 29);
  let old = new AvsFramebuffer(41, 29);
  for (let frame = 0; frame < 40; frame++) {
    const width = frame < 20 ? 41 : 67, height = frame < 20 ? 29 : 33;
    if (old.width !== width) { old = new AvsFramebuffer(width, height); state.resize(width, height); }
    const seed = Uint32Array.from({ length: width * height }, (_, i) => ((i * 1097 + frame * 3407) ^ 0x427a91) & 0xffffff);
    old.pixels.set(seed);
    const actual = seed.slice(), a = audio(frame % 7 === 0), l = line(mode, alpha);
    classic({ component: c, input: old, output: old, audio: a, beat: a.beat, preinit: false, line: l, buffers: new AvsBufferBank() });
    state.update(a, l);
    const blend = state.config.blend;
    for (let i = 0; i < state.count; i++) {
      const index = state.pairs[i * 2]!, color = state.pairs[i * 2 + 1]!;
      actual[index] = blend === 0 ? color : blend === 2 ? blendPixel(color, actual[index]!, 'average')
        : blend === 3 ? blendLine(color, actual[index]!, mode, alpha) : blendPixel(color, actual[index]!, 'additive');
    }
    check(actual.every((pixel, i) => pixel === old.pixels[i]), `${label} frame ${frame} ${width}x${height} beat=${a.beat}`);
  }
}

const inspection = JSON.parse(readFileSync('.local/remastered-four-star/inspection.json', 'utf8'));
const names = ['02-Userkaft - Dimensional Gate', '01-Userkaft - Phsycotic', 'justin - new interferences rule', 'Still Motion'];
for (const name of names) {
  const entry = inspection.presets.find((p: { name: string }) => p.name === name);
  check(Boolean(entry), `missing inspection ${name}`);
  const parsed = parseAvsPreset(readFileSync(entry.sourcePath));
  for (const c of descendants(parsed.components).filter(c => c.effectId === 8)) compare(c, 0, 0, `${name}/${c.path}`);
}
for (const blend of [0, 1, 2, 3, 17]) {
  const c = component([3, 0x49bce2, 24, 5, 91, blend]);
  for (const mode of blend === 3 ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 255] : [0]) compare(c, mode, 97, `blend ${blend}/${mode}`);
}
console.log(`remastered-particle-check: PASS (${assertions} assertions; actual four-star payloads, beats, resize, modes)`);
