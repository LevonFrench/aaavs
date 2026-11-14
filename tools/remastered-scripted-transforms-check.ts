// CPU parity for resident Dynamic Color Modifier (45), Dynamic Shift (42) and
// Dynamic Distance Modifier (35). Oracle: the classic handlers. The resident
// side runs its own instance of the classic script state and replays each
// shader from its WGSL, statement for statement. The hardware check compares
// the real passes with the classic handlers end to end. No shader runs here.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AVS_BLEND_TABLE, AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import {
  AvsDynamicColorModifierState, AvsDynamicDistanceModifierState, AvsDynamicShiftState, avsDynamicDistanceTableLength,
  decodeAvsDynamicColorModifier, decodeAvsDynamicDistanceModifier, decodeAvsDynamicShift, registerAvsScriptedTransforms,
} from '../src/avs/effects/scripted-transforms.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { assessRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import {
  packRemasteredDynamicColorTable, packRemasteredDynamicShift, remasteredAvsTable, remasteredDistanceRootTables,
  renderRemasteredDynamicColorCpu, renderRemasteredDynamicDistanceCpu, renderRemasteredDynamicShiftCpu,
} from '../src/avs/remastered-scripted-transforms.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

// The shaders' integer blend table is the classic one, entry for entry.
for (let a = 0; a < 256; a++) for (let b = 0; b < 256; b++) assert.equal(remasteredAvsTable(a, b), AVS_BLEND_TABLE[(a << 8) | b], `table ${a},${b}`);
// The root tables the Distance Modifier shader reads.
const roots = remasteredDistanceRootTables();
for (let i = 0; i < 256; i++) { assert.equal(roots[i], Math.trunc(Math.sqrt(i) * 16)); assert.equal(roots[256 + i], Math.trunc(Math.sqrt(i))); }

const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
let seed = 0x5c817e45;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
function audioFrame(beat: boolean): AvsAudioFrame {
  const band = () => Uint8Array.from({ length: 576 }, () => random() & 255);
  return { waveform: [band(), band()], spectrum: [band(), band()], beat, beatLevel: beat ? 1 : 0 };
}
/** A version-1 scripted payload: the scripts, each with its length, then the flag words. */
function scripted(effectId: number, scripts: readonly string[], flags: readonly number[], path: string): AvsComponent {
  const encoded = scripts.map(script => new TextEncoder().encode(script + '\0'));
  const payload = new Uint8Array(1 + encoded.reduce((sum, bytes) => sum + 4 + bytes.length, 0) + flags.length * 4), view = new DataView(payload.buffer);
  payload[0] = 1; let offset = 1;
  for (const bytes of encoded) { view.setInt32(offset, bytes.length, true); payload.set(bytes, offset + 4); offset += 4 + bytes.length; }
  for (const flag of flags) { view.setInt32(offset, flag, true); offset += 4; }
  return { effectId, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null };
}
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }

let frames = 0, cases = 0, leftAlone = 0, wholePixel = 0, bilinear = 0, blended = 0, tablesBuilt = 0;
/** Run the classic handler and the resident side on the same noise and audio, with feedback, across two resizes. */
function run(component: AvsComponent, label: string, frameCount = 60, wide = false): void {
  const handler = registerAvsScriptedTransforms(new AvsEffectRegistry()).handler(component)!;
  const global = new AvsEelGlobalState();
  const color = component.effectId === 45 ? { config: decodeAvsDynamicColorModifier(component.payload), state: null as AvsDynamicColorModifierState | null, levels: new Uint32Array(256) } : null;
  const shift = component.effectId === 42 ? { config: decodeAvsDynamicShift(component.payload), state: null as AvsDynamicShiftState | null } : null;
  const distance = component.effectId === 35 ? { config: decodeAvsDynamicDistanceModifier(component.payload), state: null as AvsDynamicDistanceModifierState | null } : null;
  if (color) color.state = new AvsDynamicColorModifierState(color.config, global, component.path);
  if (shift) shift.state = new AvsDynamicShiftState(shift.config, global, component.path);
  if (distance) distance.state = new AvsDynamicDistanceModifierState(distance.config, global, component.path);
  const noise = (length: number) => Uint32Array.from({ length }, () => wide ? random() : random() & 0xffffff);
  let [width, height] = [31, 19];
  let current = noise(width * height);
  // The classic preinit call, which no resident pass has: it must leave the script state untouched.
  handler({ component, input: new AvsFramebuffer(width, height), output: new AvsFramebuffer(width, height), audio: audioFrame(false), beat: false, preinit: true, line, buffers: new AvsBufferBank() } as AvsEffectContext);
  for (let frame = 0; frame < frameCount; frame++) {
    if (frame === Math.trunc(frameCount / 3)) { [width, height] = [64, 36]; current = noise(width * height); }
    if (frame === Math.trunc(frameCount * 2 / 3)) { [width, height] = [2, 3]; current = noise(width * height); }
    const beat = random() % 5 === 0, audio = audioFrame(beat);
    const input = new AvsFramebuffer(width, height, current.slice()), output = new AvsFramebuffer(width, height);
    const result = handler({ component, input, output, audio, beat, preinit: false, line, buffers: new AvsBufferBank() } as AvsEffectContext);
    const expected = result && (result as { swap?: boolean }).swap ? output.pixels : input.pixels;
    let actual: Uint32Array;
    if (color) {
      if (color.state!.next(color.config.recompute, audio, beat)) { packRemasteredDynamicColorTable(color.state!, color.levels); tablesBuilt++; }
      actual = renderRemasteredDynamicColorCpu(current, color.levels);
    } else if (shift) {
      shift.state!.bind(audio, beat, width, height);
      const next = shift.state!.next(shift.config, beat, width, height);
      if (!next) { actual = current.slice(); leftAlone++; }
      else {
        const packed = packRemasteredDynamicShift(next, width, height);
        assert.ok(packed.every(value => Number.isInteger(value) && Math.abs(value) < 2 ** 31), `${label}: frame ${frame} packs to i32`);
        if (packed[3] === 0) wholePixel++; else bilinear++;
        if (packed[4]) blended++;
        actual = renderRemasteredDynamicShiftCpu(current, packed);
      }
    } else {
      const table = distance!.state!.next(audio, beat, width, height);
      assert.equal(table.length, avsDynamicDistanceTableLength(width, height));
      actual = renderRemasteredDynamicDistanceCpu(current, width, height, table, distance!.config.subpixel, distance!.config.blend);
    }
    assert.deepEqual(actual, expected, `${label}: frame ${frame} (beat ${beat}, ${width}x${height})`);
    current = actual;
    // Keep the feedback loop from settling on one colour.
    if (frame % 5 === 4) current = Uint32Array.from(current, pixel => (pixel ^ (random() & 0x3f3f3f)) >>> 0);
    frames++;
  }
  cases++;
}

// Dynamic Shift: init, frame, beat; blend, subpixel.
const SHIFTS: ReadonlyArray<readonly [string, string, string]> = [
  ['d=0;', 'x=sin(d)*1.4; y=1.4*cos(d); d=d+0.01;', 'd=d+2'],
  ['t=0', 'x=w*sin(t)*1.5; y=h*cos(t*1.3)*1.5; t=t+0.4', 't=t+1'],
  ['t=0', 'x=-3.75+t; y=2.5-t*0.5; alpha=0.5+0.7*sin(t*2); t=t+0.21', ''],
  ['', 'alpha=alpha+0.07; x=getosc(0.2,0.1,0)*9; y=getspec(0.1,0.1,1)*7', 'alpha=-0.2'],
  ['', '', 'x=rand(40)-20; y=rand(30)-15; alpha=rand(100)/100'],
  ['', 'x=1e30; y=-1e30', ''],
  ['', 'x=0.999999; y=-0.000001; alpha=0.004', ''],
  ['', 'x=w-1.5; y=1-h+0.5', 'x=1-w; y=h'],
  ['', 'x=sqrt(-1); y=1/0', ''],
];
for (const [init, frame, beat] of SHIFTS) for (const blend of [0, 1]) for (const subpixel of [0, 1]) {
  run(scripted(42, [init, frame, beat], [blend, subpixel], `shift.${cases}`), `Dynamic Shift [${frame}] blend ${blend} subpixel ${subpixel}`, 60, blend === 0 && subpixel === 0);
}
assert.ok(leftAlone > 0 && wholePixel > 0 && bilinear > 0 && blended > 0, 'every Dynamic Shift path ran');

// Dynamic Distance Modifier: point, frame, beat, init; blend, subpixel.
const DISTANCES: ReadonlyArray<readonly [string, string, string, string]> = [
  ['d=-t-log(d)-01/acos(r);', 't = t*0.7; b =b *0.1', 't = +.1+cos(b); b=rand(5)/20+b*cos(d)', 't = 1; b = 2;'],
  ['d=d*(1+sin(d*dt1)*ds1-sin(d*dt2)*ds2+db)', '', 'dt1=rand(30)+10;ds1=rand(20)/100-0.1; dt2=rand(30)+10;ds2=rand(20)/100-0.1; db=rand(30)/100-0.15', 'u=1;t=0'],
  ['d=atan(d)*1-b', '', '', 'u=1;t=0'],
  ['d=d*0.9', '', '', ''],
  ['d=sin(d*10+t)*2-1', 't=t+0.3', '', ''],
  ['d=d*1000000', '', '', ''],
  ['d=-d*50000000', '', '', ''],
  ['', 't=t+1', '', ''],
  ['d=d*(1+getosc(d,0.1,0))', '', '', ''],
  ['d=1/0', '', '', ''],
];
for (const [point, frame, beat, init] of DISTANCES) for (const blend of [0, 1]) for (const subpixel of [0, 1]) {
  run(scripted(35, [point, frame, beat, init], [blend, subpixel], `distance.${cases}`), `Dynamic Distance Modifier [${point}] blend ${blend} subpixel ${subpixel}`, 45, subpixel === 0);
}

// Dynamic Color Modifier: level, frame, beat, init; recompute.
const COLORS: ReadonlyArray<readonly [string, string, string, string]> = [
  ['red=(min(1,red*2)-red)*2; red=(min(1,red*2)-red)*2; green=red; blue=red;', '', '', ''],
  ['red=sin(red*t)*1.2; green=1-green; blue=blue*2-0.3', 't=t+0.1', 't=t+1', 't=1'],
  ['red=red*beat; green=green*(1-beat)+0.2; blue=rand(100)/100', '', '', ''],
  ['', '', '', ''],
  ['red=getosc(red,0.1,0)+0.5; green=-5; blue=7', '', '', ''],
];
for (const [level, frame, beat, init] of COLORS) for (const recompute of [0, 1]) {
  const before = tablesBuilt;
  run(scripted(45, [level, frame, beat, init], [recompute], `color.${cases}`), `Dynamic Color Modifier [${level}] recompute ${recompute}`, 60, true);
  assert.equal(tablesBuilt - before, recompute ? 60 : 1, 'the tables are rebuilt every frame only with recompute');
}

// Assessment: all three are resident, whatever their settings.
for (const component of [scripted(42, ['', 'x=1', ''], [1, 1], '1'), scripted(35, ['d=d*2', '', '', ''], [0, 0], '1'), scripted(45, ['red=0', '', '', ''], [1], '1')]) {
  assert.equal(assessRemasteredPreset(preset(component)).eligible, true, `renderer ${component.effectId} is eligible`);
}

// The actual components, when a local preset collection is present.
let actualLeaves = 0, actualPresets = 0;
for (const manifestPath of ['.local/remastered/manifest.json', '.local/remastered-four-star/manifest.json', '.local/remastered-five-star/manifest.json']) {
  if (!existsSync(resolve(manifestPath))) continue;
  for (const entry of JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory as Array<{ sourcePath: string; sourceSha256: string }>) {
    if (!entry.sourcePath.toLowerCase().endsWith('.avs') || !existsSync(entry.sourcePath)) continue;
    const ast = parseAvsPreset(readFileSync(entry.sourcePath));
    const found: AvsComponent[] = [];
    const walk = (nodes: readonly AvsComponent[]): void => { for (const node of nodes) { if (!node.list && !node.apeId && [35, 42, 45].includes(node.effectId)) found.push(node); walk(node.children); } };
    walk(ast.components);
    if (!found.length) continue;
    actualPresets++;
    const reasons = assessRemasteredPreset(ast).reasons;
    for (const component of found) {
      assert.ok(!reasons.some(reason => reason.startsWith(component.path + ':')), `${entry.sourceSha256.slice(0, 8)}: ${component.path} is no longer a blocker`);
      run(component, `${entry.sourceSha256.slice(0, 8)} ${component.path}`, 150);
      actualLeaves++;
    }
  }
}
console.log(`remastered-scripted-transforms-check: PASS (${cases} cases, ${frames} frames against the classic handlers; Dynamic Shift: ${leftAlone} frames left alone, ` +
  `${wholePixel} whole-pixel, ${bilinear} bilinear, ${blended} blended; ${actualLeaves} actual components in ${actualPresets} local presets${actualPresets ? '' : ' (collection absent, skipped)'}; no GPU execution)`);
