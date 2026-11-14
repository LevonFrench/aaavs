// CPU parity for resident OnBeat Clear (5), Ring (14), Dot Grid (17) and Dot
// Fountain (19). Oracle: the classic handlers drawing into a framebuffer.
// The resident state captures the same draws into a sparse write set, which
// is replayed here the way the shader replays it. No shader runs here.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { blendLine } from '../src/avs/effects/core.ts';
import { createAvsCompatibilityRegistry } from '../src/avs/effects/registry.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { RemasteredOnBeatClearState, RemasteredSparseDrawState } from '../src/avs/remastered-sparse-draw.ts';
import { assessRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

const END = 0xffffffff;
function words(values: readonly number[]): Uint8Array { const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer); values.forEach((value, index) => view.setInt32(index * 4, value, true)); return bytes; }
function leaf(effectId: number, values: readonly number[], path: string): AvsComponent { return { effectId, apeId: null, payload: words(values), path, fileOffset: 0, children: [], list: null, listCode: null }; }
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }
let seed = 0x5a45ed17;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
function audioFrame(frame: number): AvsAudioFrame {
  const wave = new Uint8Array(576), spectrum = new Uint8Array(576);
  for (let i = 0; i < 576; i++) { wave[i] = Math.trunc(Math.sin(i * 0.079 + frame * 0.31) * 110) & 255; spectrum[i] = Math.trunc((0.5 + 0.5 * Math.sin(i * 0.04 + frame * 0.19)) * 220); }
  const beat = frame % 5 === 2;
  return { waveform: [wave, wave], spectrum: [spectrum, spectrum], beat, beatLevel: beat ? 1 : 0 };
}

let frames = 0, cases = 0, writesReplayed = 0, clears = 0, latticeDots = 0;
/** One component against its classic handler, with feedback, beats and a resize; `lineModes` are the global line blends to try. */
function run(component: AvsComponent, label: string, lineModes: readonly number[], frameCount = 40): void {
  for (const blendMode of lineModes) {
    const classic = createAvsCompatibilityRegistry().handler(component)!;
    let [width, height] = [63, 37];
    const draw = component.effectId === 5 ? null : new RemasteredSparseDrawState(component, width, height);
    const clear = component.effectId === 5 ? new RemasteredOnBeatClearState(component) : null;
    let current = Uint32Array.from({ length: width * height }, () => random() & 0xffffff);
    for (let frame = 0; frame < frameCount; frame++) {
      if (frame === 22) { [width, height] = [320, 180]; current = Uint32Array.from({ length: width * height }, () => random() & 0xffffff); draw?.resize(width, height); }
      const audio = audioFrame(frame), line = { blendMode, lineWidth: 1, adjustableAlpha: (frame * 37 + 11) & 255 };
      const input = new AvsFramebuffer(width, height, current.slice()), output = new AvsFramebuffer(width, height);
      const result = classic({ component, input, output, audio, beat: audio.beat, preinit: false, line, buffers: new AvsBufferBank() } as AvsEffectContext);
      const expected = result && (result as { swap?: boolean }).swap ? output.pixels : input.pixels;
      const actual = current.slice();
      if (clear) {
        if (clear.next(audio.beat)) { clears++; for (let i = 0; i < actual.length; i++) actual[i] = clear.average ? ((clear.color >>> 1) & 0x7f7f7f) + ((actual[i]! >>> 1) & 0x7f7f7f) : clear.color; }
      } else {
        draw!.update(audio, line);
        const pairs = draw!.writes.pairs(), chain = draw!.writes.events(), mode = draw!.blendMode, amount = draw!.blendAmount, grid = draw!.grid;
        if (grid) {
          // A Dot Grid frame arrives as its lattice, as the lattice shader reads it; the write list is empty.
          assert.equal(pairs.length, 0, 'a lattice frame has no write list');
          for (let y = grid.startY; y < height; y += grid.spacing) for (let x = grid.startX; x < width; x += grid.spacing) { actual[x + y * width] = blendLine(grid.color, actual[x + y * width]!, mode, amount); latticeDots++; }
        }
        for (let i = 0; i < pairs.length; i += 2) {
          const index = pairs[i]!;
          if (mode <= 1) { actual[index] = blendLine(pairs[i + 1]!, actual[index]!, mode, amount); writesReplayed++; continue; }
          let d = actual[index]!;
          for (let cursor = pairs[i + 1]!; cursor !== END; cursor = chain[cursor * 2 + 1]!) { d = blendLine(chain[cursor * 2]!, d, mode, amount); writesReplayed++; }
          actual[index] = d;
        }
      }
      assert.deepEqual(actual, expected, `${label} line blend ${blendMode}: frame ${frame} (${width}x${height})`);
      current = actual;
      if (frame % 7 === 6) current = Uint32Array.from(current, pixel => pixel ^ (random() & 0x0f0f0f));
      frames++;
    }
    cases++;
  }
}
const ALL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
// OnBeat Clear: colour, average, every N beats.
for (const every of [0, 1, 2, 3, 7, -1]) for (const average of [0, 1]) run(leaf(5, [0x80c0ff, average, every], `clear.${every}.${average}`), `OnBeat Clear every ${every} average ${average}`, [0], 60);
run(leaf(5, [], 'clear.default'), 'OnBeat Clear defaults', [0], 30);
assert.ok(clears > 0, 'OnBeat Clear fires');
// Ring: effect word (channel and position), colour count, colours, size, source.
for (const effect of [0, 4, 8, 16, 20, 32, 40]) for (const [size, source] of [[8, 0], [16, 1], [31, 0], [1, 1]] as const)
  run(leaf(14, [effect, 2, 0xff8040, 0x2040ff, size, source], `ring.${effect}.${size}`), `Ring effect ${effect} size ${size} source ${source}`, effect === 0 && size === 8 ? ALL : [0, 1, 7]);
// Dot Grid: colour count, colours, spacing, x speed, y speed, blend.
for (const spacing of [2, 3, 8, 17]) for (const blend of [0, 1, 2, 3]) for (const [vx, vy] of [[128, 128], [-300, 77], [0, 0]] as const)
  run(leaf(17, [2, 0xff8040, 0x2040ff, spacing, vx, vy, blend], `grid.${spacing}.${blend}.${vx}`), `Dot Grid spacing ${spacing} blend ${blend} speed ${vx},${vy}`, blend === 3 ? (spacing === 8 && vx === 128 ? ALL : [0, 3, 7]) : [0]);
// Dot Fountain: rotation velocity, five colours, tilt, initial rotation.
for (const [velocity, tilt, rotation] of [[16, -20, 0], [-40, 30, 90], [0, 0, 200]] as const)
  run(leaf(19, [velocity, 0x1c6b18, 0xff0a23, 0x2a1d74, 0x9036d9, 0x6b88ff, tilt, rotation], `fountain.${velocity}`), `Dot Fountain velocity ${velocity} tilt ${tilt}`, velocity === 16 ? ALL : [0, 1, 3], 50);

// Assessment: all four are resident; an unknown line blend is refused for the three that draw with it.
for (const component of [leaf(5, [0, 0, 1], '2'), leaf(14, [0, 1, 0xffffff, 8, 0], '2'), leaf(17, [1, 0xffffff, 8, 128, 128, 3], '2'), leaf(19, [16], '2')]) {
  assert.equal(assessRemasteredPreset(preset(component)).eligible, true, `renderer ${component.effectId} is eligible`);
  const unknown = assessRemasteredPreset(preset(leaf(40, [(0x80010000 | 12) | 0], '1'), component));
  assert.equal(unknown.eligible, component.effectId === 5, `renderer ${component.effectId} with line blend 12`);
}

// The actual components, when a local preset collection is present, each with the line blend its preset sets before it.
let actualLeaves = 0, actualPresets = 0;
for (const manifestPath of ['.local/remastered/manifest.json', '.local/remastered-four-star/manifest.json', '.local/remastered-five-star/manifest.json']) {
  if (!existsSync(resolve(manifestPath))) continue;
  for (const entry of JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory as Array<{ sourcePath: string; sourceSha256: string }>) {
    if (!entry.sourcePath.toLowerCase().endsWith('.avs') || !existsSync(entry.sourcePath)) continue;
    const ast = parseAvsPreset(readFileSync(entry.sourcePath));
    const found: Array<[AvsComponent, number]> = [];
    const walk = (nodes: readonly AvsComponent[], inherited: number): void => {
      let mode = inherited;
      for (const node of nodes) {
        // A list starts its children on the replace blend.
        if (node.list) { if (node.list.enabled) walk(node.children, 0); continue; }
        if (node.apeId) continue;
        if (node.effectId === 40 && node.payload.length >= 4) { const word = new DataView(node.payload.buffer, node.payload.byteOffset).getUint32(0, true); if (word & 0x80000000) mode = word & 255; }
        if ([5, 14, 17, 19].includes(node.effectId)) found.push([node, mode]);
      }
    };
    walk(ast.components, 0);
    if (!found.length) continue;
    actualPresets++;
    const reasons = assessRemasteredPreset(ast).reasons;
    for (const [component, mode] of found) {
      assert.ok(!reasons.some(reason => reason.startsWith(component.path + ':')), `${entry.sourceSha256.slice(0, 8)}: ${component.path} is no longer a blocker`);
      run(component, `${entry.sourceSha256.slice(0, 8)} ${component.path}`, [Math.min(mode, 9)], 60);
      actualLeaves++;
    }
  }
}
console.log(`remastered-sparse-draw-check: PASS (${cases} cases, ${frames} frames against the classic handlers; ${writesReplayed} writes replayed, ${latticeDots} Dot Grid dots replayed from the lattice, ${clears} clears; ` +
  `${actualLeaves} actual components in ${actualPresets} local presets${actualPresets ? '' : ' (collection absent, skipped)'}; no GPU execution)`);
