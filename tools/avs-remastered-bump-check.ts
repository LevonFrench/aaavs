import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AvsEffectRegistry, AvsExecutor } from '../src/avs/executor.ts';
import { AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { registerAvsBump, decodeAvsBump } from '../src/avs/effects/bump.ts';
import { renderExactAvsBumpCpu } from '../src/avs/effects/bump-gpu.ts';
import { assessRemasteredBump, RemasteredBumpState } from '../src/avs/remastered-bump.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

let frames = 0;
const net = parseAvsPreset(readFileSync('avs presets/presets/unique/51ee15df2e1c17c4--Net2 [4 stars].avs'));
const netBump = net.components[0]!.children.find(component => component.path === '1.3')!;
assert.equal(decodeAvsBump(netBump.payload).buffer, 0);
check(netBump, [false, true, false, false, true], 'Net2');
check(component(payload({ frame: 'x=.5;y=.5;bi=getspec(0,0,1);reg00=reg00+1', oldStyle: 0,
  onBeat: 1, depth: 30, beatDepth: 100, duration: 3, average: 1, showLight: 1 })),
  [false, true, false, false, false, true], 'beat and EEL');
check(component(payload({ frame: 'x=50;y=50;bi=.7', additive: 1, invert: 1, depth: 75,
  oldStyle: 1 })), [false, false], 'legacy coordinates and blend');
assert.equal(assessRemasteredBump(decodeAvsBump(payload({ buffer: 1 }))).eligible, false);

console.log(`avs-remastered-bump-check: PASS (${frames} classic pixel frames, Net2 payload, unsupported buffer)`);

function check(bump: AvsComponent, beats: boolean[], label: string): void {
  const global = new AvsEelGlobalState();
  const registry = registerAvsBump(new AvsEffectRegistry(new AvsEelGlobalState()));
  const preset: AvsPresetAst = { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a',
    clearEveryFrame: false, components: [bump], byteLength: bump.payload.length };
  const executor = new AvsExecutor(preset, registry);
  const scheduler = new RemasteredBumpState(bump, global);
  const width = 7, height = 6;
  for (let frame = 0; frame < beats.length; frame++) {
    const source = new Uint32Array(width * height);
    for (let i = 0; i < source.length; i++) source[i] = (i * 7937 + frame * 13449) & 0xffffff;
    const audio = makeAudio(beats[frame]!);
    const gpuFrame = scheduler.update(audio, width, height);
    const expected = new AvsFramebuffer(width, height, source.slice());
    executor.render(expected, audio);
    const actual = renderExactAvsBumpCpu(source, width, height, scheduler.config, gpuFrame);
    assert.deepEqual(actual, expected.pixels, `${label} frame ${frame}`);
    assert.deepEqual(global.registers, registry.eelGlobal.registers, `${label} registers ${frame}`);
    frames++;
  }
}

function makeAudio(beat: boolean): AvsAudioFrame {
  const spectrum = [new Uint8Array(576), new Uint8Array(576)] as const;
  spectrum[0][0] = 179;
  return { waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum, beat, beatLevel: 0 };
}
function component(bytes: Uint8Array): AvsComponent {
  return { effectId: 29, apeId: null, payload: bytes, fileOffset: 0, path: '1.3', children: [], list: null, listCode: null };
}
function payload(options: { frame?: string; onBeat?: number; depth?: number; beatDepth?: number;
  duration?: number; average?: number; additive?: number; showLight?: number; invert?: number;
  oldStyle?: number; buffer?: number }): Uint8Array {
  const scripts = [options.frame ?? '', '', ''];
  const encoded = scripts.map(s => new TextEncoder().encode(`${s}\0`));
  const bytes = new Uint8Array(28 + encoded.reduce((n, s) => n + 4 + s.length, 0) + 16);
  const view = new DataView(bytes.buffer);
  [1, options.onBeat ?? 0, options.duration ?? 15, options.depth ?? 30, options.beatDepth ?? 100,
    options.additive ?? 0, options.average ?? 0].forEach((value, i) => view.setInt32(i * 4, value, true));
  let offset = 28;
  for (const script of encoded) { view.setInt32(offset, script.length, true); offset += 4; bytes.set(script, offset); offset += script.length; }
  [options.showLight ?? 0, options.invert ?? 0, options.oldStyle ?? 0, options.buffer ?? 0]
    .forEach(value => { view.setInt32(offset, value, true); offset += 4; });
  return bytes;
}
