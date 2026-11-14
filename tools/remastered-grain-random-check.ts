// CPU parity for resident Grain with per-frame random. Oracle: the classic
// handler, which draws two numbers per non-zero pixel in scan order from one
// generator per component and frame size. The resident side replays its three
// kernels: row counts, the jump of the generator to each row's start, and the
// per-row walk. The hardware check compares the real pass with the classic
// handler end to end. No shader runs here.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { createAvsCompatibilityRegistry } from '../src/avs/effects/registry.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { decodeRemasteredGrain } from '../src/avs/remastered-grain.ts';
import { RemasteredRandomGrainCpu, remasteredRandomGrainJump, remasteredRandomGrainSeed } from '../src/avs/remastered-grain-random.ts';
import { assessRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

let seed = 0x9a1c55e7;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
const xorshift32 = (value: number) => { let state = value || 0x6d2b79f5; state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0; };
const blank = new Uint8Array(576), audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
/** Grain: enabled, additive, average, amount, static. */
function grain(additive: number, average: number, amount: number, path: string, enabled = 1, staticGrain = 0): AvsComponent {
  return { effectId: 24, apeId: null, payload: new Uint8Array(Int32Array.of(enabled, additive, average, amount, staticGrain).buffer), path, fileOffset: 0, children: [], list: null, listCode: null };
}
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }

// The jump-ahead equals stepping the generator one draw at a time.
{
  let stepped = 0x12345678, checked = 0;
  for (let steps = 0; steps <= 5000; steps++) {
    if (steps % 7 === 0 || steps < 70) { assert.equal(remasteredRandomGrainJump(0x12345678, steps), stepped, `jump by ${steps}`); checked++; }
    stepped = xorshift32(stepped);
  }
  let far = 0xdeadbeef; for (let i = 0; i < 4_000_000; i++) far = xorshift32(far);
  assert.equal(remasteredRandomGrainJump(0xdeadbeef, 4_000_000), far, 'jump by four million');
  assert.ok(checked > 700);
}

let frames = 0, cases = 0, restarts = 0;
/** The classic handler and the resident kernels on the same frames, with feedback, across resizes that restart the generator. */
function run(component: AvsComponent, label: string, frameCount = 24): void {
  const handler = createAvsCompatibilityRegistry().handler(component)!;
  const config = decodeRemasteredGrain(component);
  const sizes: ReadonlyArray<readonly [number, number]> = [[31, 19], [64, 36], [31, 19], [2, 3]];
  let [width, height] = sizes[0]!;
  let resident = new RemasteredRandomGrainCpu(config, component.path, width, height);
  let current = new Uint32Array(0);
  for (let frame = 0; frame < frameCount; frame++) {
    if (frame % 6 === 0) {
      // The classic handler makes a new generator for a new frame size, also when it returns to an earlier one.
      [width, height] = sizes[(frame / 6) % sizes.length]!;
      resident = new RemasteredRandomGrainCpu(config, component.path, width, height); restarts++;
      const density = [1, 2, 5, 40][(frame / 6) % 4]!;
      current = Uint32Array.from({ length: width * height }, () => random() % density === 0 ? (frame % 12 ? random() : random() & 0xffffff) : 0);
    }
    const input = new AvsFramebuffer(width, height, current.slice());
    const result = handler({ component, input, output: new AvsFramebuffer(width, height), audio, beat: false, preinit: false, line, buffers: new AvsBufferBank() } as AvsEffectContext);
    assert.equal(result, undefined, `${label}: the classic handler draws in place`);
    const actual = resident.render(current);
    assert.deepEqual(actual, input.pixels, `${label}: frame ${frame} (${width}x${height})`);
    // Feed the result back, with fresh noise now and then so the frame does not fade to black.
    current = frame % 3 === 2 ? Uint32Array.from(actual, pixel => random() % 5 === 0 ? random() & 0xffffff : pixel) : actual;
    frames++;
  }
  cases++;
}
for (const [additive, average] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) for (const amount of [-20, 0, 1, 33, 50, 100, 101, 250]) {
  run(grain(additive, average, amount, `grain.${additive}.${average}.${amount}`), `Grain additive ${additive} average ${average} amount ${amount}`);
}
// The seed is the generator's state after the static table: two draws per pixel from the path hash.
assert.notEqual(remasteredRandomGrainSeed('1', 31, 19), remasteredRandomGrainSeed('2', 31, 19));
assert.equal(remasteredRandomGrainSeed('1', 31, 19), remasteredRandomGrainSeed('1', 19, 31), 'the seed depends on the pixel count, not the shape');
assert.notEqual(remasteredRandomGrainSeed('1', 31, 19), remasteredRandomGrainSeed('1', 64, 36));

// Assessment, once the runtime takes this Grain: enabled per-frame random Grain is resident.
const assessed = assessRemasteredPreset(preset(grain(0, 0, 100, '1')));
assert.equal(assessed.eligible, true, 'per-frame random Grain is eligible: ' + assessed.reasons.join('; '));

// The actual components, when a local preset collection is present.
let actualLeaves = 0, actualPresets = 0;
for (const manifestPath of ['.local/remastered/manifest.json', '.local/remastered-four-star/manifest.json', '.local/remastered-five-star/manifest.json']) {
  if (!existsSync(resolve(manifestPath))) continue;
  for (const entry of JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory as Array<{ sourcePath: string; sourceSha256: string }>) {
    if (!entry.sourcePath.toLowerCase().endsWith('.avs') || !existsSync(entry.sourcePath)) continue;
    const ast = parseAvsPreset(readFileSync(entry.sourcePath));
    const found: AvsComponent[] = [];
    const walk = (nodes: readonly AvsComponent[]): void => { for (const node of nodes) { if (!node.list && !node.apeId && node.effectId === 24) { const config = decodeRemasteredGrain(node); if (config.enabled && !config.staticGrain) found.push(node); } walk(node.children); } };
    walk(ast.components);
    if (!found.length) continue;
    actualPresets++;
    const reasons = assessRemasteredPreset(ast).reasons;
    for (const component of found) {
      assert.ok(!reasons.some(reason => reason.startsWith(component.path + ':')), `${entry.sourceSha256.slice(0, 8)}: ${component.path} is no longer a blocker`);
      run(component, `${entry.sourceSha256.slice(0, 8)} ${component.path}`, 48);
      actualLeaves++;
    }
  }
}
console.log(`remastered-grain-random-check: PASS (${cases} cases, ${frames} frames against the classic handler, ${restarts} generator restarts; ` +
  `${actualLeaves} actual components in ${actualPresets} local presets${actualPresets ? '' : ' (collection absent, skipped)'}; no GPU execution)`);
