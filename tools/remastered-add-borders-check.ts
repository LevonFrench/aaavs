// CPU parity for resident Addborders (APE "Virtual Effect: Addborders").
// Oracle: the classic handler. No shader runs here.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { AVS_ADD_BORDERS_APE_ID, decodeAvsAddBorders, registerAvsAddBorders } from '../src/avs/effects/add-borders.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { remasteredAddBordersActive, renderRemasteredAddBordersCpu } from '../src/avs/remastered-add-borders.ts';
import { assessRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

const blank = new Uint8Array(576);
const audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
let seed = 0x51ed270b;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
function leaf(payload: Uint8Array, path = '1'): AvsComponent { return { effectId: 16384, apeId: AVS_ADD_BORDERS_APE_ID, payload, path, fileOffset: 0, children: [], list: null, listCode: null }; }
function words(values: readonly number[]): Uint8Array { const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer); values.forEach((value, index) => view.setInt32(index * 4, value, true)); return bytes; }

const classic = registerAvsAddBorders(new AvsEffectRegistry());
let frames = 0, cases = 0;
function run(component: AvsComponent, label: string): void {
  const config = decodeAvsAddBorders(component.payload), handler = classic.handler(component)!;
  cases++;
  for (const [width, height] of [[1, 1], [2, 3], [7, 9], [31, 19], [64, 36]] as const) {
    const source = Uint32Array.from({ length: width * height }, () => random());
    const input = new AvsFramebuffer(width, height, source.slice());
    handler({ component, input, output: new AvsFramebuffer(width, height), audio, beat: false, preinit: false, line, buffers: new AvsBufferBank() });
    assert.deepEqual(renderRemasteredAddBordersCpu(source, width, height, config), input.pixels, `${label}: ${width}x${height}`);
    if (!remasteredAddBordersActive(config)) assert.deepEqual(input.pixels, source, `${label}: inactive component leaves the frame alone`);
    frames++;
  }
}
// enabled, colour, size
for (const size of [0, 1, 2, 3, 5, 9, 18, 19, 50, 1000, -4]) for (const color of [0, 0xffffff, 0x804020, 0xff123456 | 0]) run(leaf(words([1, color, size])), `size ${size} colour ${(color >>> 0).toString(16)}`);
run(leaf(words([0, 0xffffff, 10])), 'disabled');
run(leaf(new Uint8Array(0)), 'empty payload defaults');
run(leaf(words([1])), 'short payload');

const preset = (...components: AvsComponent[]): AvsPresetAst => ({ version: 2, header: '', clearEveryFrame: false, byteLength: 0, components });
assert.equal(assessRemasteredPreset(preset(leaf(words([1, 0x112233, 4])))).eligible, true, 'Addborders is admitted');
// An APE the classic registry has no handler for is skipped by both engines and reported (family N); it is not drawn as Addborders.
assert.deepEqual(assessRemasteredPreset(preset({ ...leaf(words([1, 0, 4])), apeId: 'Virtual Effect: Something Else' })).skipped.map(entry => entry.apeId), ['Virtual Effect: Something Else'], 'other APEs are not taken for Addborders');

// Actual components, when the collection is present: every Addborders leaf of every frozen original.
let actualLeaves = 0, actualPresets = 0;
for (const manifestPath of ['.local/remastered/manifest.json', '.local/remastered-four-star/manifest.json', '.local/remastered-five-star/manifest.json']) {
  if (!existsSync(resolve(manifestPath))) continue;
  for (const entry of JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory) {
    if (!entry.sourcePath.toLowerCase().endsWith('.avs') || !existsSync(entry.sourcePath)) continue;
    const ast = parseAvsPreset(readFileSync(entry.sourcePath));
    const found: AvsComponent[] = [];
    const walk = (list: readonly AvsComponent[]): void => { for (const component of list) { if (component.apeId?.trim().toLowerCase() === AVS_ADD_BORDERS_APE_ID.toLowerCase()) found.push(component); walk(component.children); } };
    walk(ast.components);
    if (!found.length) continue;
    actualPresets++;
    const reasons = assessRemasteredPreset(ast).reasons;
    for (const component of found) {
      assert.ok(!reasons.some(reason => reason.startsWith(component.path + ':')), `${entry.sourceSha256.slice(0, 8)}: ${component.path} is no longer a blocker`);
      run(component, `${entry.sourceSha256.slice(0, 8)} ${component.path}`);
      actualLeaves++;
    }
  }
}
console.log(`remastered-add-borders-check: PASS (${cases} cases, ${frames} frames at five sizes; ${actualLeaves} actual leaves in ${actualPresets} local presets${actualPresets ? '' : ' (collection absent, skipped)'}; no GPU execution)`);
