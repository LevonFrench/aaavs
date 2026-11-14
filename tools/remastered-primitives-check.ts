import { AVS_BLEND_TABLE, AVS_LIST_BLEND_MODES, AvsFramebuffer, blendPixel, AvsCompatibilityRuntime, type AvsComponent, type AvsPresetAst } from '../src/avs/index.ts';
import { buildRemasteredListBlendWgsl, buildRemasteredUniqueToneWgsl, decodeAvsUniqueTone, remasteredBlendTable, remasteredListBlendPixel, remasteredUniqueTonePixel } from '../src/avs/remastered-primitives.ts';

let assertions = 0;
function assert(value: unknown, message: string): asserts value { assertions++; if (!value) throw new Error(message); }
let state = 0x42424242;
function random() { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state; }
const table = remasteredBlendTable();
for (let i = 0; i < 65536; i++) assert(table[i] === AVS_BLEND_TABLE[i], `LUT ${i}`);
// Include high bytes: ignore/replace/selection preserve them, arithmetic clears them.
const edges = [0, 1, 0x010101, 0x7f80ff, 0xffffff, 0xffffffff, 0xff000000];
const pixels = Uint32Array.from([...edges, ...Array.from({ length: 56 }, random)]);
for (const [width, height] of [[7, 9], [9, 7], [1, 63]] as const) {
  const source = new AvsFramebuffer(width, height, pixels.slice());
  const destination = new AvsFramebuffer(width, height, Uint32Array.from(pixels, () => random()));
  const depth = new AvsFramebuffer(width, height, Uint32Array.from(pixels, () => random()));
  for (const mode of Object.values(AVS_LIST_BLEND_MODES)) for (const amount of [-9, 0, 1, 127, 128, 254, 255, 300, 128.9]) for (const invert of [false, true]) for (const withDepth of [false, true]) {
    const output = destination.clone(); output.blendFrom(source, mode, amount, withDepth ? depth : undefined, invert);
    const shader = buildRemasteredListBlendWgsl(width, height, mode, amount, invert, withDepth);
    assert(shader.includes('target_pixels[i]=result'), `list shader ${mode}`);
    for (let i = 0; i < pixels.length; i++) {
      const actual = remasteredListBlendPixel(source.pixels[i]!, destination.pixels[i]!, mode, i % width, Math.floor(i / width), amount, withDepth ? depth.pixels[i] : undefined, invert);
      assert(actual === output.pixels[i], `list ${mode} ${width}x${height} alpha=${amount} depth=${withDepth} invert=${invert} pixel ${i}: ${actual} != ${output.pixels[i]}`);
      if (!['buffer-depth', 'every-other-line', 'every-other-pixel', 'ignore', 'replace'].includes(mode)) {
        assert(actual === blendPixel(source.pixels[i]!, destination.pixels[i]!, mode, amount), `blendPixel ${mode} ${i}`);
      }
    }
  }
}
for (const enabled of [0, 1]) for (const additive of [0, 1]) for (const average of [0, 1]) for (const invert of [0, 1]) for (const color of [...edges, random(), random()]) {
  const payload = new Uint8Array(20), view = new DataView(payload.buffer);
  [enabled, color, additive, average, invert].forEach((value, index) => view.setInt32(index * 4, value, true));
  const config = decodeAvsUniqueTone(payload);
  const component: AvsComponent = { effectId: 38, apeId: null, payload, path: '0', children: [], fileOffset: 0, list: null, listCode: null };
  const preset: AvsPresetAst = { version: 2, header: 'oracle', clearEveryFrame: false, components: [component], byteLength: 20 };
  const runtime = new AvsCompatibilityRuntime(preset, 7, 9);
  runtime.framebuffer.pixels.set(pixels); runtime.render();
  for (let i = 0; i < pixels.length; i++) assert(remasteredUniqueTonePixel(pixels[i]!, config) === runtime.framebuffer.pixels[i], `Unique Tone ${JSON.stringify(config)} pixel ${i}`);
  assert(buildRemasteredUniqueToneWgsl(config).includes('blend_table'), 'tone shader uses native LUT');
}
for (const payload of [new Uint8Array(), new Uint8Array(3), new Uint8Array(7)]) {
  assert(decodeAvsUniqueTone(payload).enabled === (payload.length < 4), 'short tone payload preserves enabled field/default');
  assert(decodeAvsUniqueTone(payload).color === 0xffffff, 'short tone payload preserves color default');
}
for (const callback of [() => buildRemasteredListBlendWgsl(0, 1, 'replace'), () => buildRemasteredListBlendWgsl(1, 1, 'bad' as never), () => buildRemasteredListBlendWgsl(1, 1, 'adjustable', NaN)]) {
  let threw = false; try { callback(); } catch { threw = true; } assert(threw, 'invalid primitive config must reject');
}
console.log(`remastered-primitives-check: PASS (${assertions} CPU oracle assertions; GPU WGSL execution not tested)`);
