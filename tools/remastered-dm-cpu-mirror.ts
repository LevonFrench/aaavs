// CPU mirror of the sampling stage both Dynamic Movement lane shaders share
// (exact map and grid): packed map entry in, pixel out. Used by the CPU parity
// check against classic and by the hardware parity check against the shaders.
import { AVS_BLEND_TABLE } from '../src/avs/framebuffer.ts';
import { AVS_DM_MAP_NAN_ALPHA } from '../src/avs/effects/dynamic-movement-gpu.ts';

export interface DynamicMovementSamplerMode { readonly bilinear: boolean; readonly blend: boolean; readonly noMove: boolean }

/**
 * `current` is the frame the component receives. `saved` is the saved global
 * buffer the component samples, or null when it samples the current frame
 * (in no-move mode null means the black mask).
 */
export function emulateDynamicMovementSampler(current: Uint32Array, saved: Uint32Array | null, width: number,
  packed: Uint32Array, mode: DynamicMovementSamplerMode): Uint32Array {
  const output = new Uint32Array(current.length);
  const table = (a: number, b: number) => AVS_BLEND_TABLE[(a << 8) | b]!;
  const blend = (top: number, bottom: number, alpha: number) => {
    const inverse = 255 - alpha;
    const channel = (shift: number) => table((top >>> shift) & 255, alpha) + table((bottom >>> shift) & 255, inverse);
    return (channel(0) | (channel(8) << 8) | (channel(16) << 16)) >>> 0;
  };
  const source = saved ?? current;
  for (let index = 0; index < current.length; index++) {
    const offset = packed[index * 2]!, extra = packed[index * 2 + 1]!;
    const nan = (extra & AVS_DM_MAP_NAN_ALPHA) !== 0, alpha = (extra >>> 16) & 255;
    if (mode.noMove) { output[index] = nan ? 0 : blend(saved ? saved[index]! : 0, current[index]!, alpha); continue; }
    let sampled = source[offset]!;
    if (mode.bilinear) {
      const fx = extra & 255, fy = (extra >>> 8) & 255;
      const weights = [table(255 - fx, 255 - fy), table(fx, 255 - fy), table(255 - fx, fy), table(fx, fy)];
      const pixels = [source[offset]!, source[offset + 1]!, source[offset + width]!, source[offset + width + 1]!];
      const channel = (shift: number) => pixels.reduce((sum, pixel, sample) => sum + table((pixel >>> shift) & 255, weights[sample]!), 0) & 255;
      sampled = channel(0) | (channel(8) << 8) | (channel(16) << 16);
    }
    output[index] = mode.blend ? (nan ? 0 : blend(sampled, current[index]!, alpha)) : sampled;
  }
  return output;
}
