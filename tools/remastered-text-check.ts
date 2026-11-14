import { readFileSync } from 'node:fs';
import { AvsEffectRegistry, AvsExecutor } from '../src/avs/executor.ts';
import { AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { registerAvsText } from '../src/avs/effects/text.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { assessRemasteredText, RemasteredTextState, renderRemasteredTextCpu, buildRemasteredTextWgsl, REMASTERED_TEXT_RASTERS } from '../src/avs/remastered-text.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

let checks = 0;
const audio = (beat: boolean): AvsAudioFrame => ({ waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum: [new Uint8Array(576), new Uint8Array(576)], beat, beatLevel: 0 });
const fixture = 'avs presets/presets/unique/da7f32513fbfd79b--02 - 143 = I Love You [4 stars].avs';
const original = parseAvsPreset(readFileSync(fixture));
const textLeaves: AvsComponent[] = [];
const collect = (components: readonly AvsComponent[]): void => { for (const component of components) { if (component.effectId === 28) textLeaves.push(component); collect(component.children); } };
collect(original.components);
assert(textLeaves.length > 0, 'actual four-star fixture has Text');
for (const component of textLeaves) assert(assessRemasteredText(component).eligible, `actual Text ${component.path} eligible`);

function compare(component: AvsComponent, label: string, beats: readonly boolean[], width = 48, height = 24, random?: () => number, host: { title?: () => string; playbackPositionMs?: () => number; playbackLengthMs?: () => number } = {}): void {
  const options = { random, ...host };
  const preset: AvsPresetAst = { ...original, components: [component], clearEveryFrame: false };
  const classic = new AvsExecutor(preset, registerAvsText(new AvsEffectRegistry(), options));
  const resident = new RemasteredTextState(component, options);
  for (let frame = 0; frame < beats.length; frame++) {
    const source = new Uint32Array(width * height);
    for (let i = 0; i < source.length; i++) source[i] = ((i * 37 + frame * 17) & 255) | (((i * 19 + frame * 9) & 255) << 8) | (((i * 7 + frame * 31) & 255) << 16);
    const expected = new AvsFramebuffer(width, height, source.slice());
    const sample = audio(beats[frame]!);
    classic.render(expected, sample);
    const scheduled = resident.update(sample, width, height);
    const got = renderRemasteredTextCpu(source, scheduled.bitmap, scheduled.config);
    assert(got.every((pixel, i) => pixel === expected.pixels[i]), `${label} frame ${frame} classic parity`);
    assert(resident.cachedRasterCount <= REMASTERED_TEXT_RASTERS, `${label} bounded rasters`);
  }
}
for (const component of textLeaves) compare(component, `fixture ${component.path}`, [false, true, false, false, true, false]);
const base = textLeaves[0]!;
const mutate = (edits: Record<number, number>, path: string): AvsComponent => {
  // A copy with its own buffer: the parsed payload is a view into the file's bytes.
  const payload = Uint8Array.from(base.payload); const view = new DataView(payload.buffer);
  for (const [offset, value] of Object.entries(edits)) view.setInt32(Number(offset), value, true);
  return { ...base, path, payload };
};
compare(mutate({ 8: 1, 12: 1 }, 'additive'), 'additive precedence', [false, false, true]);
compare(mutate({ 8: 0, 12: 1 }, 'average'), 'average', [false, false, true]);
compare(mutate({ 0: 0 }, 'disabled'), 'disabled', [false, true]);
compare(mutate({ 16: 1, 36: 2 }, 'beat'), 'beat schedule', [false, true, false, false, true, false]);
compare(mutate({ 24: 1 }, 'position'), 'random position', [false, true, false, false], 48, 24, () => 7);
compare(withText(mutate({ 36: 1, 24: 1 }, 'random-words'), 'ONE;TWO;THREE'), 'random words and position', [false, true, false, true, false], 48, 24, () => 7);
compare(withSuffix(withText(base, 'OUTLINE'), { 0: 1, 4: 0x123456, 16: 2, 24: 1 }, 'outline'), 'outline', [false, false]);
compare(withSuffix(withText(base, 'SHADOW'), { 0: 0, 4: 0x654321, 16: 2, 24: 1 }, 'shadow'), 'shadow', [false, false]);
// Phrases that take turns every frame (a blinking cursor) are rastered once each, then repeat from the cache.
{
  const blinking = withText(mutate({ 16: 0, 20: 0, 24: 0, 40: 1 }, 'blink'), 'CURSOR_;CURSOR');
  compare(blinking, 'alternating phrases', new Array(12).fill(false));
  const state = new RemasteredTextState(blinking);
  const seen = new Set<unknown>();
  for (let frame = 0; frame < 12; frame++) seen.add(state.update(audio(false), 48, 24).bitmap);
  assert(seen.size === 2 && state.rasterCount === 2 && state.cachedRasterCount === 2, `alternating phrases raster twice (${seen.size} bitmaps, ${state.rasterCount} rasters)`);
}
const resize = new RemasteredTextState(base);
resize.update(audio(false), 48, 24); resize.update(audio(false), 64, 32);
assert(resize.cachedRasterCount === 1, 'resize replaces cached raster');
assert(buildRemasteredTextWgsl().includes('0x80000000u'), 'shader retains explicit coverage mask');
// Host substitutions go through the classic expansion on both sides: without providers (as every AAAVS host runs
// Text) an empty title and position 0, with providers whatever they return. Each side asks once per frame.
for (const text of ['$(title)', 'at $(playpos.1)', '$(playpos) / $(playlen.2);$(title:n8)']) assert(assessRemasteredText(withText(base, text)).eligible, `host substitution ${text} is admitted`);
for (const text of ['$(reg01)', '$(unknown)', '$(playpos.1) $(reg20:4.2)']) assert(!assessRemasteredText(withText(base, text)).eligible, `${text} fails closed`);
compare(withText(mutate({ 16: 0, 20: 0, 24: 0 }, 'playpos'), '$(playpos.1)'), 'play position without a provider', [false, false, true, false]);
compare(withText(mutate({ 16: 0, 20: 0, 24: 0, 40: 2 }, 'host'), '$(playpos.1);$(title) $(playlen)'), 'host substitutions without providers', new Array(8).fill(false));
{
  let positionCalls = 0, lengthCalls = 0, titleCalls = 0;
  const host = { playbackPositionMs: () => Math.floor(positionCalls++ / 2) * 137 + 61_000, playbackLengthMs: () => Math.floor(lengthCalls++ / 2) + 245_500, title: () => `${Math.floor(titleCalls++ / 2)}. A Title - Winamp` };
  compare(withText(mutate({ 16: 0, 20: 0, 24: 0, 40: 2 }, 'host.live'), '$(playpos.1);$(title) $(playlen)'), 'host substitutions with providers', new Array(10).fill(false), 96, 24, undefined, host);
  assert(positionCalls > 0 && lengthCalls > 0 && titleCalls > 0, 'the providers were asked');
}
console.log(`remastered-text-check: PASS (${checks} assertions, ${textLeaves.length} actual fixture leaves)`);


function withText(component: AvsComponent, text: string): AvsComponent {
  const offset = 44 + 60 + 60;
  const oldLength = new DataView(component.payload.buffer, component.payload.byteOffset).getInt32(offset, true);
  const encoded = new TextEncoder().encode(`${text}\0`);
  const payload = new Uint8Array(component.payload.length - oldLength + encoded.length);
  payload.set(component.payload.subarray(0, offset + 4));
  new DataView(payload.buffer).setInt32(offset, encoded.length, true);
  payload.set(encoded, offset + 4);
  payload.set(component.payload.subarray(offset + 4 + oldLength), offset + 4 + encoded.length);
  return { ...component, payload };
}
function withSuffix(component: AvsComponent, edits: Record<number, number>, path: string): AvsComponent {
  const payload = Uint8Array.from(component.payload);
  const offset = 44 + 60 + 60;
  const length = new DataView(payload.buffer).getInt32(offset, true);
  const suffix = offset + 4 + length;
  for (const [relative, value] of Object.entries(edits)) new DataView(payload.buffer).setInt32(suffix + Number(relative), value, true);
  return { ...component, path, payload };
}
function assert(ok: boolean, label: string): void { checks++; if (!ok) throw new Error(label); }
