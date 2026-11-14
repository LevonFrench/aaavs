import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { blendLine } from '../src/avs/effects/core.ts';
import { registerAvsLowCountBuiltins } from '../src/avs/effects/low-count-builtins.ts';
import { RemasteredSimpleState } from '../src/avs/remastered-simple.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import type { AvsComponent, AvsAudioFrame } from '../src/avs/types.ts';

let checks = 0, spanPixels = 0;
function fixture(effect: number, colors = [0xff0034, 0x00baff, 0]): AvsComponent {
  const payload = new Uint8Array(8 + colors.length * 4);
  const data = new DataView(payload.buffer);
  data.setInt32(0, effect, true); data.setInt32(4, colors.length, true);
  colors.forEach((color, i) => data.setInt32(8 + i * 4, color, true));
  return { effectId: 0, apeId: null, payload, fileOffset: 0, path: 'simple-test', children: [], list: null, listCode: null };
}
function audio(frame: number): AvsAudioFrame {
  const waveform = [new Uint8Array(576), new Uint8Array(576)] as const;
  const spectrum = [new Uint8Array(576), new Uint8Array(576)] as const;
  for (let c = 0; c < 2; c++) for (let i = 0; i < 576; i++) {
    waveform[c][i] = Math.trunc(Math.sin(i * .071 + frame * .3 + c) * 120) & 255;
    spectrum[c][i] = (i * 37 + frame * 17 + c * 13) & 255;
  }
  return { waveform, spectrum, beat: frame % 3 === 0, beatLevel: 1024 };
}
const cases: AvsComponent[] = [];
for (const mode of [0, 1, 2, 3, 64, 66]) for (const channel of [0, 1, 2]) for (const vertical of [0, 1, 2]) {
  cases.push(fixture(mode | (channel << 2) | (vertical << 4)));
}
const real = parseAvsPreset(readFileSync('.local/remastered-four-star/gpu-baseline/presets/91560da9c68c200559652d3777229663e8fdbaa41c23ef69b37b11445b4abca0.avs'));
function simple(nodes: readonly AvsComponent[]): AvsComponent[] {
  return nodes.flatMap(c => [...(c.effectId === 0 ? [c] : []), ...simple(c.children)]);
}
const actual = simple(real.components);
assert.ok(actual.length > 0, 'four-star fixture contains Simple'); checks++;
cases.push(...actual);
for (const c of cases) for (const blendMode of [0, 1]) {
  const classic = registerAvsLowCountBuiltins(new AvsEffectRegistry()).handler(c)!;
  let resident = new RemasteredSimpleState(c, 31, 19);
  for (let frame = 0; frame < 9; frame++) {
    const [width, height] = frame < 3 ? [31, 19] : frame < 6 ? [73, 37] : [13, 7];
    resident.resize(width, height);
    const reference = new AvsFramebuffer(width, height);
    const reconstructed = new Uint32Array(width * height);
    for (let i = 0; i < reconstructed.length; i++) {
      const pixel = (Math.imul(i + 17, 9781751) + Math.imul(frame, 7929731)) & 0xffffff;
      reconstructed[i] = pixel; reference.pixels[i] = pixel;
    }
    const sound = audio(frame), line = { blendMode, lineWidth: frame % 5 + 1, adjustableAlpha: frame * 17 };
    classic({ component: c, input: reference, output: reference, audio: sound, beat: sound.beat,
      preinit: false, buffers: new AvsBufferBank(), line });
    resident.update(sound, line);
    const pairs = resident.writes.pairs(), indices = new Set<number>();
    if (resident.columns) {
      // A solid scope arrives as one span per column: the first row and one past the last, as the span shader reads it.
      assert.equal(resident.writes.count, 0, 'a span frame has no write list');
      for (let x = 0; x < width; x++) {
        const span = resident.spans[x]!;
        for (let y = span & 0xffff; y < span >>> 16; y++) { reconstructed[x + y * width] = blendLine(resident.spanColor, reconstructed[x + y * width]!, blendMode, 0); spanPixels++; }
      }
    } else for (let i = 0; i < pairs.length; i += 2) {
      indices.add(pairs[i]!);
      reconstructed[pairs[i]!] = blendLine(pairs[i + 1]!, reconstructed[pairs[i]!]!, blendMode, 0);
    }
    assert.equal(indices.size, resident.writes.count);
    assert.deepEqual(reconstructed, reference.pixels, `effect ${new DataView(c.payload.buffer, c.payload.byteOffset).getInt32(0, true)} mode ${blendMode} ${width}x${height} frame ${frame}`);
    checks += 2;
  }
  assert.throws(() => resident.update(audio(10), { blendMode: 2, lineWidth: 1, adjustableAlpha: 128 }), /replace/);
  checks++;
}
assert.ok(spanPixels > 0, "solid scopes arrive as column spans");
console.log(`REMASTERED Simple: ${checks} CPU parity and rejection checks passed (${spanPixels} pixels replayed from column spans)`);
