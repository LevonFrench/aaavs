import assert from 'node:assert/strict';
import { AvsEffectRegistry, AvsExecutor } from '../src/avs/executor.ts';
import { registerAvsBasicTransforms } from '../src/avs/effects/basic-transforms.ts';
import { AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { RemasteredColorFadeState, assessRemasteredColorFade, renderRemasteredColorFadeCpu } from '../src/avs/remastered-color-fade.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

let frames = 0;
const offsets = [
  [8, -8, -8, -12, 18, 40],
  [-2147483648, 2147483647, -2147483648, 2147483647, -2147483648, 2147483647],
  [2147483647, -2147483648, 2147483647, -2147483648, 2147483647, -2147483648],
  [0, 0, 0, -1, -2, -3],
];
for (let enabled = 0; enabled < 8; enabled++) {
  for (const values of offsets) check(enabled, values);
}
// Classic editor controls can mutate a payload while retaining the component path.
// Known grey results protect this contract independently of the shared scheduler.
{
  const component = makeComponent(1, [0, 0, 8, 0, 0, 7]);
  const preset: AvsPresetAst = { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false,
    components: [component], byteLength: component.payload.length };
  const classic = new AvsExecutor(preset, registerAvsBasicTransforms(new AvsEffectRegistry()));
  const view = new DataView(component.payload.buffer);
  for (const [enabled, third, beat, expected] of [[1, 8, false, 0x484848], [1, 50, false, 0x727272], [4, 50, true, 0x474747], [0, 50, false, 0x80404040]] as const) {
    view.setInt32(0, enabled, true); view.setInt32(12, third, true);
    const fb = new AvsFramebuffer(2, 2, new Uint32Array(4).fill(0x80404040));
    classic.render(fb, audio(beat));
    assert.equal(fb.pixels[0], expected, 'same-path live controls update Color Fade');
    frames++;
  }
}
console.log(`avs-remastered-color-fade-check: PASS (${frames} classic frames; all enabled bits, signed extremes, beats, resize, alpha, live controls)`);

function check(enabled: number, values: number[]): void {
  const component = makeComponent(enabled, values);
  assert.equal(assessRemasteredColorFade(component).eligible, true);
  const preset: AvsPresetAst = { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false,
    components: [component], byteLength: component.payload.length };
  const classic = new AvsExecutor(preset, registerAvsBasicTransforms(new AvsEffectRegistry()));
  const state = new RemasteredColorFadeState(component);
  for (let frame = 0; frame < 19; frame++) {
    const [width, height] = frame < 6 ? [17, 11] : frame < 12 ? [31, 7] : [5, 29];
    const source = pixels(width! * height!, frame * 811 + enabled * 65537 + values[0]!);
    const beat = frame % 3 === 0 || frame % 7 === 2;
    const expected = new AvsFramebuffer(width!, height!, source.slice());
    classic.render(expected, audio(beat));
    const position = state.update(beat);
    const actual = renderRemasteredColorFadeCpu(source, enabled, position);
    assert.deepEqual(actual, expected.pixels, `enabled=${enabled} offsets=${values} frame=${frame}`);
    frames++;
  }
}

function makeComponent(enabled: number, values: number[]): AvsComponent {
  const payload = new Uint8Array(28); const view = new DataView(payload.buffer);
  [enabled, ...values].forEach((value, index) => view.setInt32(index * 4, value, true));
  return { effectId: 11, apeId: null, payload, path: 'color-fade-parity', fileOffset: 0, children: [], list: null, listCode: null };
}
function audio(beat: boolean): AvsAudioFrame {
  const empty = new Uint8Array(576);
  return { waveform: [empty, empty], spectrum: [empty, empty], beat, beatLevel: 0 };
}
function pixels(count: number, seed: number): Uint32Array {
  const result = new Uint32Array(count); let value = seed >>> 0;
  for (let i = 0; i < count; i++) {
    value ^= value << 13; value ^= value >>> 17; value ^= value << 5;
    result[i] = i < 5 ? [0, 0xffffffff, 0x00ff0000, 0xff00ff00, 0x800000ff][i]! : value >>> 0;
  }
  return result;
}
