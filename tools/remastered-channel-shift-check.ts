// CPU parity for resident Channel Shift with "randomize on beat". Oracle: the
// classic handler. The resident state must pick the same channel order on
// every frame; the order is applied here by the classic handler of a fixed
// Channel Shift, which the resident pass draws with the same exact kernel.
// No shader runs here.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { AVS_CHANNEL_SHIFT_APE_ID, AVS_CHANNEL_SHIFT_MODES, decodeAvsChannelShift, registerAvsNamedApeEffects } from '../src/avs/effects/named-apes.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { RemasteredChannelShiftState } from '../src/avs/remastered-channel-shift.ts';
import { assessRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

const blank = new Uint8Array(576);
const audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
function words(values: readonly number[]): Uint8Array { const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer); values.forEach((value, index) => view.setInt32(index * 4, value, true)); return bytes; }
function shift(payload: Uint8Array, path: string): AvsComponent { return { effectId: 16384, apeId: AVS_CHANNEL_SHIFT_APE_ID, payload, path, fileOffset: 0, children: [], list: null, listCode: null }; }
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }

let seed = 0x0c4a5f17;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
let frames = 0, cases = 0;
const seen = new Set<number>();
function run(component: AvsComponent, label: string, frameCount = 240): void {
  const classic = registerAvsNamedApeEffects(new AvsEffectRegistry()).handler(component)!;
  const fixed = registerAvsNamedApeEffects(new AvsEffectRegistry());
  const config = decodeAvsChannelShift(component.payload);
  const state = new RemasteredChannelShiftState(component);
  const width = 9, height = 5;
  for (let frame = 0; frame < frameCount; frame++) {
    const beat = random() % 5 === 0;
    const source = Uint32Array.from({ length: width * height }, () => random());
    const expected = new AvsFramebuffer(width, height, source.slice());
    classic({ component, input: expected, output: new AvsFramebuffer(width, height), audio, beat, preinit: false, line, buffers: new AvsBufferBank() });
    // The resident pass draws the chosen order with the fixed-mode kernel.
    const mode = state.next(beat);
    seen.add(mode);
    const applied = shift(words([mode, 0]), 'fixed-' + mode); // the classic handler keeps its state per path
    const actual = new AvsFramebuffer(width, height, source.slice());
    fixed.handler(applied)!({ component: applied, input: actual, output: new AvsFramebuffer(width, height), audio, beat, preinit: false, line, buffers: new AvsBufferBank() });
    assert.deepEqual(actual.pixels, expected.pixels, `${label}: frame ${frame} (mode ${mode}, beat ${beat})`);
    if (!config.randomizeOnBeat) assert.equal(mode, config.mode, `${label}: a fixed shift never changes`);
    frames++;
  }
  cases++;
}
for (const mode of [...AVS_CHANNEL_SHIFT_MODES, 1023, 0, -7]) for (const path of ['11', '7', '2.5.5', '23']) {
  run(shift(words([mode, 1]), path), `random on beat from ${mode} at ${path}`);
  run(shift(words([mode, 0]), path), `fixed ${mode} at ${path}`, 20);
}
run(shift(new Uint8Array(0), '1'), 'empty payload defaults (RBG, random on beat)');
run(shift(words([1021]), '1'), 'short payload keeps the default random flag');
run(shift(new Uint8Array(12), '1'), 'oversized payload is ignored');
assert.deepEqual([...seen].filter(mode => (AVS_CHANNEL_SHIFT_MODES as readonly number[]).includes(mode)).sort(), [...AVS_CHANNEL_SHIFT_MODES].sort(), 'the beat generator reaches all six orders');

// Assessment: both kinds are resident now.
assert.equal(assessRemasteredPreset(preset(shift(words([1020, 1]), '1'))).eligible, true, 'random-on-beat Channel Shift is eligible');
assert.equal(assessRemasteredPreset(preset(shift(words([1020, 0]), '1'))).eligible, true, 'fixed Channel Shift stays eligible');

// The actual components, when a local preset collection is present.
const actual: ReadonlyArray<readonly [string, string, string]> = [
  ['.local/remastered-four-star/manifest.json', '02688b32', '11'],
  ['.local/remastered-five-star/manifest.json', '749477ec', '7'],
  ['.local/remastered/manifest.json', '674a0389', '23'],
  ['.local/remastered/manifest.json', 'e0465e99', '8'],
  ['.local/remastered/manifest.json', '1da7fc2a', '8'],
  ['.local/remastered-five-star/manifest.json', 'cf3fb94b', '5.5'],
];
let actualLeaves = 0;
const find = (components: readonly AvsComponent[], path: string): AvsComponent | null => {
  for (const component of components) { if (component.path === path) return component; const nested = find(component.children, path); if (nested) return nested; }
  return null;
};
for (const [manifestPath, prefix, path] of actual) {
  if (!existsSync(resolve(manifestPath))) continue;
  const entry = JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory.find((item: { sourceSha256: string }) => item.sourceSha256.startsWith(prefix));
  if (!entry || !existsSync(entry.sourcePath)) continue;
  const ast = parseAvsPreset(readFileSync(entry.sourcePath));
  const component = find(ast.components, path);
  assert.ok(component && component.apeId?.trim().toLowerCase() === AVS_CHANNEL_SHIFT_APE_ID.toLowerCase(), `${prefix}: ${path} is a Channel Shift`);
  assert.equal(decodeAvsChannelShift(component.payload).randomizeOnBeat, true, `${prefix}: ${path} randomizes on beat`);
  assert.ok(!assessRemasteredPreset(ast).reasons.some(reason => reason.startsWith(path + ':')), `${prefix}: ${path} is no longer a blocker`);
  run(component, `${prefix} ${path}`, 600);
  actualLeaves++;
}
console.log(`remastered-channel-shift-check: PASS (${cases} cases, ${frames} frames against the classic handler; ${actualLeaves} actual components${actualLeaves ? '' : ' (collection absent, skipped)'}; no GPU execution)`);
