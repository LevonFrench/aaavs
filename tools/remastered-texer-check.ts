// CPU parity for resident Texer and Texer II. Oracle: the classic handlers.
// Texer: the five kernels are replayed from their WGSL. Texer II: the
// resident side runs its own instance of the classic script state, bins the
// sprites into tiles and replays the shader. The classic preinit call, which
// draws, is compared too. The hardware check compares the real passes with
// the classic handlers end to end. No shader runs here.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { decodeAvsBmp, type AvsBitmap } from '../src/avs/effects/bitmap-assets.ts';
import {
  AVS_TEXER_APE_ID, AVS_TEXER_II_APE_ID, AvsTexer2State, decodeAvsTexer2Config, decodeAvsTexerConfig, registerAvsTexerEffects, resolveAvsTexer2Bitmap,
} from '../src/avs/effects/texer.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { assessRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import { RemasteredTexer2Frame, buildRemasteredTexer2Frame, remasteredTexerLimit, renderRemasteredTexer2Cpu, renderRemasteredTexerCpu } from '../src/avs/remastered-texer.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

let seed = 0x7e8e3211;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
function audioFrame(beat: boolean, silent = false): AvsAudioFrame {
  const band = () => silent ? new Uint8Array(576) : Uint8Array.from({ length: 576 }, () => random() & 255);
  return { waveform: [band(), band()], spectrum: [band(), band()], beat, beatLevel: beat ? 1 : 0 };
}
function noiseBitmap(width: number, height: number): AvsBitmap {
  return { width, height, pixels: Uint32Array.from({ length: width * height }, () => random() % 4 === 0 ? 0 : random() & 0xffffff) };
}
function ape(apeId: string, payload: Uint8Array, path: string): AvsComponent { return { effectId: 16384, apeId, payload, path, fileOffset: 0, children: [], list: null, listCode: null }; }
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }
/** Texer's 288-byte struct: the image name at 16, the mode word at 276, the particle count at 280. */
function texerPayload(image: string, addToInput: boolean, colorize: boolean, particles: number): Uint8Array {
  const payload = new Uint8Array(288), view = new DataView(payload.buffer);
  payload.set(new TextEncoder().encode(image), 16);
  view.setInt32(276, (addToInput ? 2 : 1) | (colorize ? 8 : 4), true); view.setInt32(280, particles, true);
  return payload;
}
/** Texer II: version, image name at 4, resize, wrap and colorize words at 264, then four scripts with their lengths from 280. */
function texer2Payload(version: number, image: string, resize: boolean, wrap: boolean, colorize: boolean, scripts: readonly [string, string, string, string]): Uint8Array {
  const encoded = scripts.map(script => new TextEncoder().encode(script + '\0'));
  const payload = new Uint8Array(280 + encoded.reduce((sum, bytes) => sum + 4 + bytes.length, 0)), view = new DataView(payload.buffer);
  view.setInt32(0, version, true); payload.set(new TextEncoder().encode(image), 4);
  view.setInt32(264, resize ? 1 : 0, true); view.setInt32(268, wrap ? 1 : 0, true); view.setInt32(272, colorize ? 1 : 0, true);
  let offset = 280;
  for (const bytes of encoded) { view.setUint32(offset, bytes.length, true); payload.set(bytes, offset + 4); offset += 4 + bytes.length; }
  return payload;
}

let texerFrames = 0, texerCases = 0, stampsCut = 0;
function runTexer(component: AvsComponent, bitmap: AvsBitmap, label: string, sizes: ReadonlyArray<readonly [number, number]>, frameCount = 6): void {
  const handler = registerAvsTexerEffects(new AvsEffectRegistry(), { bitmapResolver: () => bitmap }).handler(component)!;
  const config = decodeAvsTexerConfig(component.payload);
  for (const [width, height] of sizes) for (let frame = 0; frame < frameCount; frame++) {
    // From a few dots to a dense field; half the frames carry a top byte, which an untouched pixel keeps.
    const density = [200, 40, 9, 3, 2, 1][frame % 6]!;
    const source = Uint32Array.from({ length: width * height }, () => random() % density === 0 ? (frame % 2 ? random() : random() & 0xffffff) : (frame % 2 ? (random() & 0xff000000) >>> 0 : 0));
    const input = new AvsFramebuffer(width, height, source.slice()), output = new AvsFramebuffer(width, height);
    const result = handler({ component, input, output, audio: audioFrame(false), beat: false, preinit: frame === 0, line: { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 }, buffers: new AvsBufferBank() } as AvsEffectContext);
    assert.ok(result && (result as { swap?: boolean }).swap, `${label}: the classic handler swaps`);
    let lit = 0; for (const pixel of source) if (pixel & 0xffffff) lit++;
    if (lit > remasteredTexerLimit(config, width * height)) stampsCut++;
    assert.deepEqual(renderRemasteredTexerCpu(source, width, height, bitmap, config), output.pixels, `${label}: ${width}x${height} frame ${frame}`);
    texerFrames++;
  }
  texerCases++;
}
const SIZES: ReadonlyArray<readonly [number, number]> = [[31, 19], [64, 36], [2, 3]];
for (const [bw, bh] of [[2, 2], [5, 4], [10, 10], [21, 21], [40, 3]] as const) for (const addToInput of [false, true]) for (const colorize of [false, true]) for (const particles of [-3, 0, 1, 7, 100, 1_000_000]) {
  runTexer(ape(AVS_TEXER_APE_ID, texerPayload('test.bmp', addToInput, colorize, particles), 'texer'), noiseBitmap(bw, bh), `Texer ${bw}x${bh} add ${addToInput} colorize ${colorize} particles ${particles}`, SIZES);
}
assert.ok(stampsCut > 0, 'some frames hold more non-black pixels than stamps');
// Without its image the classic handler leaves the frame alone.
{
  const component = ape(AVS_TEXER_APE_ID, texerPayload('missing.bmp', false, true, 100), 'texer');
  const input = new AvsFramebuffer(8, 8, Uint32Array.from({ length: 64 }, () => random()));
  const before = input.pixels.slice();
  const result = registerAvsTexerEffects(new AvsEffectRegistry(), { bitmapResolver: () => null }).handler(component)!({ component, input, output: new AvsFramebuffer(8, 8), audio: audioFrame(false), beat: false, preinit: false, line: { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 }, buffers: new AvsBufferBank() } as AvsEffectContext);
  assert.equal(result, undefined); assert.deepEqual(input.pixels, before);
}

let texer2Frames = 0, texer2Cases = 0, spritesDrawn = 0, emptyFrames = 0, multiTileFrames = 0;
/** The classic handler and the resident side on the same noise and audio: the preinit call, then frames with beats, across two resizes. */
function runTexer2(component: AvsComponent, bitmap: AvsBitmap | null, blendMode: number, alpha: number, label: string, frameCount = 12): void {
  const options = { bitmapResolver: () => bitmap };
  const handler = registerAvsTexerEffects(new AvsEffectRegistry(), options).handler(component)!;
  const config = decodeAvsTexer2Config(component.payload), resolved = resolveAvsTexer2Bitmap(config.image, options);
  const state = new AvsTexer2State(config, new AvsEelGlobalState(), component.path);
  let [width, height] = [97, 61];
  let frameData = new RemasteredTexer2Frame(width, height);
  for (let frame = -1; frame < frameCount; frame++) {
    if (frame === Math.trunc(frameCount / 3)) { [width, height] = [200, 120]; frameData = new RemasteredTexer2Frame(width, height); }
    if (frame === Math.trunc(frameCount * 2 / 3)) { [width, height] = [5, 4]; frameData = new RemasteredTexer2Frame(width, height); }
    const preinit = frame < 0, beat = !preinit && random() % 4 === 0, audio = audioFrame(beat, preinit);
    // The classic preinit call sees the default line state: Set Render Mode does nothing in the preinit frame.
    const line = preinit ? { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 } : { blendMode, adjustableAlpha: alpha, lineWidth: 1 };
    const source = Uint32Array.from({ length: width * height }, () => frame % 2 ? random() : random() & 0xffffff);
    const input = new AvsFramebuffer(width, height, source.slice());
    const result = handler({ component, input, output: new AvsFramebuffer(width, height), audio, beat, preinit, line, buffers: new AvsBufferBank() } as AvsEffectContext);
    assert.equal(result, undefined, `${label}: the classic handler draws in place`);
    buildRemasteredTexer2Frame(frameData, state, config, resolved, audio, beat, preinit, line);
    spritesDrawn += frameData.count; if (frameData.count === 0) emptyFrames++; if (frameData.tileCount > 1) multiTileFrames++;
    const actual = frameData.count === 0 ? source : renderRemasteredTexer2Cpu(source, resolved, frameData);
    assert.deepEqual(actual, input.pixels, `${label}: frame ${frame} (${width}x${height}, beat ${beat}, ${frameData.count} sprites)`);
    texer2Frames++;
  }
  texer2Cases++;
}
// init, frame, beat, point.
const SCRIPTS: ReadonlyArray<readonly [string, string, string, string]> = [
  ['n=40;', '', '', 'x=rand(200)/100-1; y=rand(200)/100-1'],
  ['n=25', 't=t+0.1', '', 'x=i*2-1; y=sin(i*6+t)*0.8; sizex=0.5+i*2; sizey=1.5-i; red=i; green=1-i; blue=0.5'],
  ['n=12', 't=t+0.3', '', 'x=cos(i*7+t); y=sin(i*5); sizex=-1-i; sizey=if(above(i,0.5),-0.7,2); red=sin(t)+0.5; blue=2'],
  ['n=6', '', '', 'x=i*3-1.5; y=0.1; sizex=8; sizey=6; green=0.4'],
  ['n=30', '', '', 'x=i*2-1; y=0; skip=above(i,0.5); sizex=if(below(i,0.2),0.005,1)'],
  ['n=14', 't=t+0.07', '', 'x=i*4-2+t; y=1.05-i*2.2; sizex=1.5; sizey=1.5'],
  ['n=3', '', 'n=n+7', 'x=i*1.6-0.8; y=v*4; sizex=1+getosc(i,0.1,0)'],
  ['n=1', '', '', 'x=-0.99; y=0.99'],
  ['n=400', '', '', 'x=rand(300)/100-1.5; y=rand(300)/100-1.5; sizex=0.3; sizey=0.3; red=rand(100)/100'],
  ['n=5', '', '', 'x=1e30; y=-1e30'],
  ['n=0', 'n=n+0.6', '', 'x=i-0.5; y=0.5-i'],
];
const BITMAPS: ReadonlyArray<AvsBitmap | null> = [null, noiseBitmap(15, 15), noiseBitmap(2, 2), noiseBitmap(37, 9)];
let variant = 0;
for (const scripts of SCRIPTS) for (const resize of [false, true]) for (const wrap of [false, true]) {
  const version = variant % 2, colorize = variant % 3 !== 0, bitmap = BITMAPS[variant % BITMAPS.length]!, blendMode = variant % 11, alpha = [0, 77, 128, 255, 300][variant % 5]!;
  runTexer2(ape(AVS_TEXER_II_APE_ID, texer2Payload(version, bitmap ? 'test.bmp' : '(default image)', resize, wrap, colorize, scripts), `texer2.${variant}`), bitmap, blendMode, alpha,
    `Texer II v${version} [${scripts[3]}] resize ${resize} wrap ${wrap} colorize ${colorize} blend ${blendMode}`);
  variant++;
}
// Every line blend with one busy script.
for (let blendMode = 0; blendMode <= 12; blendMode++) for (const resize of [false, true]) {
  runTexer2(ape(AVS_TEXER_II_APE_ID, texer2Payload(1, 'test.bmp', resize, true, true, SCRIPTS[1]!), `texer2.blend.${blendMode}.${resize}`), noiseBitmap(15, 15), blendMode, 99, `Texer II blend ${blendMode} resize ${resize}`);
}
assert.ok(spritesDrawn > 0 && emptyFrames > 0 && multiTileFrames > 0, 'sprites, empty frames and multi-tile frames all occurred');

// Assessment: both are resident.
assert.equal(assessRemasteredPreset(preset(ape(AVS_TEXER_APE_ID, texerPayload('a.bmp', false, true, 100), '1'), ape(AVS_TEXER_II_APE_ID, texer2Payload(0, '', true, false, true, SCRIPTS[0]!), '2'))).eligible, true);

// The actual components, with their images when a local preset collection has them.
function findBitmap(name: string): AvsBitmap | null {
  const base = name.replace(/\\/g, '/').split('/').at(-1)!.toLowerCase();
  for (const folder of ['assets/avs', 'avs presets/dependencies/unique']) {
    if (!existsSync(resolve(folder))) continue;
    const file = readdirSync(resolve(folder)).find(entry => entry.toLowerCase() === base || entry.toLowerCase().endsWith('--' + base));
    if (file) return decodeAvsBmp(new Uint8Array(readFileSync(resolve(folder, file))));
  }
  return null;
}
let actualLeaves = 0, actualPresets = 0, actualWithImage = 0;
for (const manifestPath of ['.local/remastered/manifest.json', '.local/remastered-four-star/manifest.json', '.local/remastered-five-star/manifest.json']) {
  if (!existsSync(resolve(manifestPath))) continue;
  for (const entry of JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory as Array<{ sourcePath: string; sourceSha256: string }>) {
    if (!entry.sourcePath.toLowerCase().endsWith('.avs') || !existsSync(entry.sourcePath)) continue;
    const ast = parseAvsPreset(readFileSync(entry.sourcePath));
    const found: AvsComponent[] = [];
    const walk = (nodes: readonly AvsComponent[]): void => { for (const node of nodes) { if (node.apeId === AVS_TEXER_APE_ID || node.apeId === AVS_TEXER_II_APE_ID) found.push(node); walk(node.children); } };
    walk(ast.components);
    if (!found.length) continue;
    actualPresets++;
    const reasons = assessRemasteredPreset(ast).reasons;
    for (const component of found) {
      assert.ok(!reasons.some(reason => reason.startsWith(component.path + ':')), `${entry.sourceSha256.slice(0, 8)}: ${component.path} is no longer a blocker`);
      const label = `${entry.sourceSha256.slice(0, 8)} ${component.path}`;
      if (component.apeId === AVS_TEXER_APE_ID) {
        const bitmap = findBitmap(decodeAvsTexerConfig(component.payload).image);
        if (bitmap) { runTexer(component, bitmap, label, [[160, 90]], 6); actualWithImage++; }
      } else {
        const bitmap = findBitmap(decodeAvsTexer2Config(component.payload).image);
        if (bitmap) actualWithImage++;
        runTexer2(component, bitmap, 1, 0, label, 15); runTexer2(component, bitmap, 2, 0, label + ' (maximum)', 9);
      }
      actualLeaves++;
    }
  }
}
console.log(`remastered-texer-check: PASS (Texer: ${texerCases} cases, ${texerFrames} frames; Texer II: ${texer2Cases} cases, ${texer2Frames} frames, ${spritesDrawn} sprites, ` +
  `${multiTileFrames} multi-tile frames; ${actualLeaves} actual components in ${actualPresets} local presets, ${actualWithImage} with their image${actualPresets ? '' : ' (collection absent, skipped)'}; no GPU execution)`);
