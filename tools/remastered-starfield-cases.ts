import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';
export const sizes = [[31, 19], [64, 37], [17, 11]] as const;
export function component(additive: boolean, average: boolean, color = 0xffffff, enabled = true, speed = 6, duration = 15, maximumStars = 2000000): AvsComponent {
  const payload = new Uint8Array(36), view = new DataView(payload.buffer);
  [enabled ? 1 : 0, color, additive ? 1 : 0, average ? 1 : 0, 0, maximumStars, 1, 0, duration].forEach((v, i) => view.setInt32(i * 4, v, true));
  view.setFloat32(16, speed, true); view.setFloat32(28, speed === 0 ? 0 : 34, true);
  return { effectId: 27, apeId: null, payload, path: 'starfield-synthetic', fileOffset: 0, children: [], list: null, listCode: null };
}
export const fixtures = [
  component(false, false), component(true, false), component(false, true), component(true, true),
  component(false, true, 0x3971bd), component(true, false, 0), component(false, false, 0xffffff, false),
  component(false, true, 0x1735bf, true, 0), component(true, false, 0x739daf, true, 6, 0),
  component(false, false, 0xffffff, true, 6, -1), component(false, true, 0xffffff, true, -4, 1),
  component(false, false, 0xffffff, true, 6, 15, 0), component(false, false, 0xffffff, true, 6, 15, 350),
  component(false, true, 0xffffff, true, 6, 15, -2),
];
const blank = new Uint8Array(576);
export const line = { blendMode: 8, adjustableAlpha: 97, lineWidth: 7 };
export const audio = (frame: number): AvsAudioFrame => ({ waveform: [blank, blank], spectrum: [blank, blank], beat: frame % 7 === 0, beatLevel: 0 });
export const background = (count: number, frame: number): Uint32Array => Uint32Array.from({ length: count }, (_, i) => (Math.imul(i, 9781751) + Math.imul(frame + 1, 7929731)) >>> 0);
