// CPU parity for the REMASTERED exact custom Movement lane (exact-mv marker).
// Oracle: the classic Movement handler. The table handed to the exact GPU
// Movement pass must reproduce it pixel for pixel through the pass's sampler,
// emulated here on the CPU. The sampler itself has its own hardware check
// (static Movement maps); no shader runs here.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { assessExactAvsMovementTable, buildExactAvsMovementGpuMap, decodeAvsMovement, registerAvsMovement, type AvsStaticMovementGpuMap } from '../src/avs/effects/movement.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { assessRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

const blank = new Uint8Array(576);
const audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
let seed = 0x0badc0de;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
const pixels = (count: number) => Uint32Array.from({ length: count }, () => random() & 0xffffff);

/** Custom Movement payload: effect 32767, version byte 1, length-prefixed script, then blend, sourceMapped, rectangular, subpixel, wrap. */
function movement(path: string, script: string, flags: { blend?: boolean; sourceMapped?: number; rectangular?: boolean; subpixel?: boolean; wrap?: boolean } = {}): AvsComponent {
  const text = new TextEncoder().encode(script + '\0');
  const payload = new Uint8Array(4 + 1 + 4 + text.length + 20), view = new DataView(payload.buffer);
  view.setInt32(0, 32767, true); payload[4] = 1; view.setInt32(5, text.length, true); payload.set(text, 9);
  const tail = 9 + text.length;
  view.setInt32(tail, flags.blend ? 1 : 0, true); view.setInt32(tail + 4, flags.sourceMapped ?? 0, true);
  view.setInt32(tail + 8, flags.rectangular ? 1 : 0, true); view.setInt32(tail + 12, flags.subpixel === false ? 0 : 1, true);
  view.setInt32(tail + 16, flags.wrap ? 1 : 0, true);
  return { effectId: 15, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null };
}
/** The exact Movement pass's sampler: offset in bits 0..21, 5-bit weight key above, optional 50/50 blend with the current pixel. */
function emulate(source: Uint32Array, width: number, map: AvsStaticMovementGpuMap): Uint32Array {
  const destination = new Uint32Array(source.length);
  const table = (first: number, second: number): number => Math.trunc((first / 255) * second);
  for (let index = 0; index < source.length; index++) {
    const packed = map.packedCoordinates[index]!, offset = packed & 0x003fffff;
    let sampled = source[offset]!;
    if (map.bilinear) {
      const key = packed >>> 22, xPart = (key >>> 5) << 3, yPart = (key & 31) << 3;
      const weights = [table(255 - xPart, 255 - yPart), table(xPart, 255 - yPart), table(255 - xPart, yPart), table(xPart, yPart)];
      const samples = [source[offset]!, source[offset + 1]!, source[offset + width]!, source[offset + width + 1]!];
      const channel = (shift: number): number => samples.reduce((sum, pixel, sample) => sum + table((pixel >>> shift) & 255, weights[sample]!), 0) & 255;
      sampled = channel(0) | (channel(8) << 8) | (channel(16) << 16);
    }
    destination[index] = map.blend ? ((source[index]! >>> 1) & 0x007f7f7f) + ((sampled >>> 1) & 0x007f7f7f) : sampled;
  }
  return destination;
}

let frames = 0, components = 0;
/**
 * Several Movement leaves in component order, as one preset would hold them:
 * classic shares one Movement register bank between them and builds each
 * table at preinit and again after a resize. The resident side builds its
 * maps in the same order against its own bank.
 */
function run(label: string, leaves: readonly AvsComponent[]): void {
  const classicGlobal = new AvsEelGlobalState(), residentGlobal = new AvsEelGlobalState();
  const registry = registerAvsMovement(new AvsEffectRegistry(), classicGlobal);
  const handlers = leaves.map(leaf => registry.handler(leaf)!);
  let preinit = true;
  for (const [width, height] of [[37, 23], [64, 36], [37, 23]] as const) {
    if (preinit) {
      // Preinit visits every leaf once, in order, before any frame is drawn.
      for (const [index, leaf] of leaves.entries()) handlers[index]!({ component: leaf, input: new AvsFramebuffer(width, height), output: new AvsFramebuffer(width, height), audio, beat: false, preinit: true, line, buffers: new AvsBufferBank() });
      preinit = false;
    }
    const maps = leaves.map(leaf => {
      const config = decodeAvsMovement(leaf.payload);
      assert.equal(assessExactAvsMovementTable(config).eligible, true, `${label}: gate ${leaf.path}`);
      const map = buildExactAvsMovementGpuMap(config, width, height, residentGlobal, leaf.path);
      assert.ok(map, `${label}: map ${leaf.path}`);
      return map;
    });
    for (let frame = 0; frame < 3; frame++) for (const [index, leaf] of leaves.entries()) {
      const source = pixels(width * height);
      const input = new AvsFramebuffer(width, height, source.slice()), output = new AvsFramebuffer(width, height);
      const result = handlers[index]!({ component: leaf, input, output, audio, beat: frame === 1, preinit: false, line, buffers: new AvsBufferBank() });
      assert.deepEqual(emulate(source, width, maps[index]!), result?.swap ? output.pixels : input.pixels, `${label}: ${leaf.path} ${width}x${height} frame ${frame}`);
      frames++;
    }
    assert.deepEqual(residentGlobal.registers, classicGlobal.registers, `${label}: Movement register bank at ${width}x${height}`);
  }
  components += leaves.length;
}

const scripts = ['d=d*2', 'x=x+0.2;y=y+0.2', 'x=x*0.94+sin(y*3.14159*8)*0.03; y=y*0.94+sin(x*3.14159*8)*0.03', 'd=sin(d*.7); r=-r', 'x=x+(sin(x*9)*.09)',
  'r=r+0.3;d=d*(0.8+0.1*rand(10))', 'x=x-sw*0.001;y=y+sh*0.002', ''];
for (const [index, script] of scripts.entries()) for (const rectangular of [false, true]) for (const wrap of [false, true]) for (const subpixel of [true, false]) for (const blend of [false, true]) {
  run(`script ${index} rect ${rectangular} wrap ${wrap} subpixel ${subpixel} blend ${blend}`,
    [movement(`m.${index}.${Number(rectangular)}${Number(wrap)}${Number(subpixel)}${Number(blend)}`, script, { rectangular, wrap, subpixel, blend })]);
}
// Register and megabuf state carried from one leaf's table build to the next, and into the rebuild after a resize.
run('shared register bank', [
  movement('s.1', 'reg10=reg10+0.000001;megabuf(3)=megabuf(3)+0.0000001;x=x+reg10;', { rectangular: true, wrap: true }),
  movement('s.2', 'd=d*(1+reg10*200)+megabuf(3);', { blend: true }),
  movement('s.3', 'x=x+gmegabuf(1);gmegabuf(1)=gmegabuf(1)+0.00001;', { rectangular: true }),
]);
run('uncompilable script is the identity map', [movement('u.1', 'x=(,1);', { rectangular: true, wrap: true })]);

// Gate.
for (const [label, leaf] of [
  ['audio in the table', movement('g', 'd=d*(1+getosc(0.1,0,0))')],
  ['spectrum in the table', movement('g', 'd=d*(1+GetSpec(0.1,0,0))')],
  ['clock in the table', movement('g', 'd=d*(1+gettime(0)*0.001)')],
] as const) assert.equal(assessExactAvsMovementTable(decodeAvsMovement(leaf.payload)).eligible, false, `exact Movement gate refuses ${label}`);
// The table is the same whichever way it is drawn: forward and beat-toggled Movement use it too (family D).
for (const sourceMapped of [1, 2, 3]) assert.equal(assessExactAvsMovementTable(decodeAvsMovement(movement('g', 'd=d*0.9', { sourceMapped }).payload)).eligible, true, `exact Movement gate accepts source mapping ${sourceMapped}`);
const builtin = { ...movement('g', ''), payload: new Uint8Array(Int32Array.of(5, 0, 0, 0, 1, 0).buffer) };
assert.equal(assessExactAvsMovementTable(decodeAvsMovement(builtin.payload)).eligible, false, 'exact Movement gate is for custom scripts only');

// Assessment: the selection is per path; unselected leaves keep the f32 gate.
const preset = (...list: AvsComponent[]): AvsPresetAst => ({ version: 2, header: '', clearEveryFrame: false, byteLength: 0, components: list });
const withRand = movement('1', 'd=d*(0.8+0.1*rand(10))');
assert.equal(assessRemasteredPreset(preset(withRand)).eligible, false, 'rand in a Movement script is refused by the f32 route');
assert.equal(assessRemasteredPreset(preset(withRand), { exactMovementPaths: ['1'] }).eligible, true, 'the exact table admits it');
assert.equal(assessRemasteredPreset(preset(withRand, movement('2', 'd=d*0.9')), { exactMovementPaths: ['2'] }).eligible, false, 'selecting another leaf does not relax this one');
const audioLeaf = movement('1', 'd=d*(1+getosc(0.1,0,0))');
const refused = assessRemasteredPreset(preset(audioLeaf), { exactMovementPaths: ['1'] });
assert.equal(refused.eligible, false, 'selected leaf that reads audio is refused');
assert.match(refused.reasons.join(';'), /^1: exact Movement table/);

// Actual custom Movement leaves, when the collection is present.
const actual: ReadonlyArray<readonly [string, string, readonly string[]]> = [
  ['.local/remastered-five-star/manifest.json', '55f5e298', ['4']],
  ['.local/remastered-five-star/manifest.json', '40afd256', ['10', '11', '12', '13']],
  ['.local/remastered-four-star/manifest.json', '8e2440f3', ['3']],
  ['.local/remastered-five-star/manifest.json', 'dcaf6dec', ['4', '7.2']],
];
const find = (list: readonly AvsComponent[], path: string): AvsComponent | null => {
  for (const component of list) { if (component.path === path) return component; const nested = find(component.children, path); if (nested) return nested; }
  return null;
};
let actualLeaves = 0;
for (const [manifestPath, prefix, paths] of actual) {
  if (!existsSync(resolve(manifestPath))) continue;
  const entry = JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory.find((item: { sourceSha256: string }) => item.sourceSha256.startsWith(prefix));
  if (!entry || !existsSync(entry.sourcePath)) continue;
  const ast = parseAvsPreset(readFileSync(entry.sourcePath));
  run(`${prefix} ${paths.join(',')}`, paths.map(path => find(ast.components, path)!));
  actualLeaves += paths.length;
}
console.log(`remastered-exact-movement-check: PASS (${components} Movement leaves, ${frames} frames against classic at three sizes; ` +
  `${actualLeaves} actual leaves${actualLeaves ? '' : ' (collection absent, skipped)'}; no GPU execution)`);
