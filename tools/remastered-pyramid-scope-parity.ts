import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { blendLine } from '../src/avs/effects/core.ts';
import { registerAvsSuperScope } from '../src/avs/effects/superscope.ts';
import { RemasteredSuperScopeState } from '../src/avs/remastered-superscope.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const file = '.local/remastered-four-star/gpu-baseline/presets/6be2d78e90b7497b63c7f1fcbc2e895c35713ec6b8c7aac46cc2e09fbfbccbb4.avs';
function find(nodes: readonly AvsComponent[]): AvsComponent | undefined {
  for (const node of nodes) { if (node.effectId === 36 && node.path === '4.2') return node; const child = find(node.children); if (child) return child; }
}
const component = find(parseAvsPreset(readFileSync(file)).components);
assert.ok(component, 'Pyramid SuperScope 4.2 exists');
const width = 1920, height = 1080;
const reference = new AvsFramebuffer(width, height);
const reconstructed = new Uint32Array(width * height);
const classicGlobal = new AvsEelGlobalState();
const classic = registerAvsSuperScope(new AvsEffectRegistry(classicGlobal)).handler(component)!;
const sparseGlobal = new AvsEelGlobalState();
const sparse = new RemasteredSuperScopeState(component, width, height, sparseGlobal);
let assertions = 0, pixelsCompared = 0, totalWrites = 0;
let seed = 0x12345678;
for (let frame = 0; frame < 12; frame++) {
  const waveform = [new Uint8Array(576), new Uint8Array(576)] as const;
  const spectrum = [new Uint8Array(576), new Uint8Array(576)] as const;
  for (let channel = 0; channel < 2; channel++) for (let i = 0; i < 576; i++) {
    waveform[channel][i] = Math.trunc(Math.sin(i * .071 + frame * .13 + channel) * 110) & 255;
    spectrum[channel][i] = (i * 37 + frame * 17 + channel * 13) & 255;
  }
  const audio: AvsAudioFrame = { waveform, spectrum, beat: frame % 3 === 0, beatLevel: 1024 };
  for (let i = 0; i < reconstructed.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    reconstructed[i] = seed;
  }
  reference.pixels.set(reconstructed);
  const line = { blendMode: 1, lineWidth: 1, adjustableAlpha: 128 };
  classic({ component, input: reference, output: reference, audio, line, beat: audio.beat,
    preinit: false, buffers: new AvsBufferBank() });
  sparse.update(audio, line);
  const pairs = sparse.writes.pairs();
  for (let i = 0; i < pairs.length; i += 2) {
    const index = pairs[i]!;
    reconstructed[index] = blendLine(pairs[i + 1]!, reconstructed[index]!, 1, 0);
  }
  assert.deepEqual(reconstructed, reference.pixels, `Pyramid frame ${frame} exact pixels`); assertions++;
  assert.deepEqual(sparseGlobal.registers, classicGlobal.registers, `Pyramid frame ${frame} EEL registers`); assertions++;
  pixelsCompared += reconstructed.length;
  totalWrites += sparse.writes.count;
}
console.log(`remastered-pyramid-scope-parity: PASS (${assertions} assertions, ${pixelsCompared} pixels, ${totalWrites} unique writes across 12 frames at 1920x1080)`);
