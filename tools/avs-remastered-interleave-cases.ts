import { AVS_AUDIO_SAMPLES, AvsEffectRegistry, AvsExecutor, AvsFramebuffer, registerAvsBasicTransforms, type AvsComponent, type AvsPresetAst } from '../src/avs/index.ts';
import { decodeRemasteredInterleave, RemasteredInterleaveState, type RemasteredInterleaveConfig, type RemasteredInterleavePhase } from '../src/avs/remastered-interleave.ts';

export interface InterleaveCase { label: string; width: number; height: number; beat: boolean; config: RemasteredInterleaveConfig; phase: RemasteredInterleavePhase; source: Uint32Array; expected: Uint32Array; sequence: number }

/** Classic executor is the independent oracle, including state retained across resize. */
export function interleaveCases(): InterleaveCase[] {
  const cases: InterleaveCase[] = [];
  const configurations: number[][] = [];
  for (const [x, y] of [[0, 0], [0, 1], [1, 0], [1, 1], [2, 3], [3, 2], [6, 5], [25, 31], [-1, 2], [2, -1], [2147483647, 2147483647]]) {
    for (const [additive, average] of [[0, 0], [1, 0], [0, 1], [1, 1]]) configurations.push([1, x!, y!, 0x7135f9, additive!, average!, 1, 7, 4, 4]);
  }
  configurations.push([0, 2, 3, 0xffffff, 1, 1, 1, 5, 7, 4]);
  for (const duration of [-448, -447, 0, 63, 64]) configurations.push([1, 2, 3, 0x010101, 0, 1, 1, 11, 6, duration]);
  configurations.push([1, 5, 4, 0, 0, 0, 0, 1, 1, 4]);
  for (const [sequence, values] of configurations.entries()) {
    const payload = new Uint8Array(values.length * 4); const view = new DataView(payload.buffer);
    values.forEach((value, i) => view.setInt32(i * 4, value, true));
    const component: AvsComponent = { effectId: 23, apeId: null, payload, fileOffset: 0, path: '1', children: [], list: null, listCode: null };
    const preset: AvsPresetAst = { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components: [component], byteLength: 0 };
    const executor = new AvsExecutor(preset, registerAvsBasicTransforms(new AvsEffectRegistry()));
    const config = decodeRemasteredInterleave(payload), state = new RemasteredInterleaveState(config);
    for (let frame = 0; frame < 15; frame++) {
      const [width, height] = [[1, 1], [3, 5], [8, 7], [17, 13], [2, 2]][frame % 5]!;
      const beat = frame === 1 || frame === 7;
      const source = Uint32Array.from({ length: width! * height! }, (_, i) => ((i * 0x594b21) ^ (frame * 0xff0703) ^ 0x7f00ff) >>> 0);
      const framebuffer = new AvsFramebuffer(width!, height!, source.slice());
      executor.render(framebuffer, { waveform: [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)], spectrum: [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)], beat, beatLevel: 0 });
      cases.push({ label: `${sequence}/${frame} ${width}x${height}`, width: width!, height: height!, beat, config, phase: state.next(beat), source, expected: framebuffer.pixels.slice(), sequence });
    }
  }
  return cases;
}

/** CPU mirror of shader arithmetic, compared with the independent classic executor. */
export function interleaveShaderMirror(test: InterleaveCase): Uint32Array {
  const { width, height, config: c, phase: p, source } = test;
  return source.map((d, i) => {
    const x = i % width, y = Math.floor(i / width);
    const vertical = p.blockY === 0 || (Math.floor((y + Math.floor((height % p.blockY) / 2) + 1) / p.blockY) & 1) !== 0;
    const horizontal = p.blockX > 0 && (Math.floor((x + Math.floor((width % p.blockX) / 2)) / p.blockX) & 1) !== 0;
    if (!p.active || (vertical && !(p.blockX > 0 && !horizontal))) return d;
    if (!c.additive && c.average) return ((c.color >>> 1) & 0x7f7f7f) + ((d >>> 1) & 0x7f7f7f);
    if (!c.additive) return c.color;
    let result = 0;
    for (const shift of [0, 8, 16]) result |= Math.min(255, ((c.color >>> shift) & 255) + ((d >>> shift) & 255)) << shift;
    return result;
  });
}
