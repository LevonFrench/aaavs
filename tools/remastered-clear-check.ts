import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { AvsEffectRegistry, type AvsLineRenderState } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank, blendPixel } from '../src/avs/framebuffer.ts';
import { registerAvsCoreEffects, blendLine } from '../src/avs/effects/core.ts';
import { decodeRemasteredClear, RemasteredClearState } from '../src/avs/remastered-clear.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

let assertions = 0;
const check = (value: boolean, label: string) => { assertions++; if (!value) throw new Error(label); };
const blank = new Uint8Array(576);
const audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
const component = (words: number[]): AvsComponent => ({ effectId: 25, apeId: null, path: '1', fileOffset: 0,
  payload: new Uint8Array(Int32Array.from(words).buffer), children: [], list: null, listCode: null });
function descendants(nodes: readonly AvsComponent[]): AvsComponent[] { return nodes.flatMap(c => [c, ...descendants(c.children)]); }
function compare(c: AvsComponent, mode: number, alpha: number, label: string): void {
  const classic = registerAvsCoreEffects(new AvsEffectRegistry()).handler(c)!;
  const state = new RemasteredClearState(c);
  for (let frame = 0; frame < 8; frame++) {
    const width = frame < 3 ? 7 : frame < 6 ? 11 : 5, height = frame < 3 ? 9 : frame < 6 ? 4 : 8;
    const seed = Uint32Array.from({ length: width * height }, (_, i) => ((i * 21971 + frame * 5143) ^ 0x628bfe) & 0xffffff);
    const surface = new AvsFramebuffer(width, height, seed.slice());
    const predicted = seed.slice();
    const line: AvsLineRenderState = { blendMode: mode, adjustableAlpha: alpha, lineWidth: 1 };
    const preinit = frame === 0;
    classic({ component: c, input: surface, output: surface, audio, beat: false, preinit,
      line, buffers: new AvsBufferBank() });
    state.update(audio, line, preinit);
    if (state.apply) for (let i = 0; i < predicted.length; i++) {
      predicted[i] = state.mode === 0 ? state.config.color : state.mode === 3 && state.config.blend === 0
        ? blendPixel(state.config.color, predicted[i]!, 'average')
        : blendLine(state.config.color, predicted[i]!, state.mode, state.alpha);
    }
    check(predicted.every((value, i) => value === surface.pixels[i]), `${label} frame ${frame} ${width}x${height}`);
    check(state.seen === (state.config.enabled ? state.config.once ? frame === 0 ? 0 : 1 : frame : 0), `${label} once/preinit count frame ${frame}`);
  }
}
const inspection = JSON.parse(readFileSync('.local/remastered-five-star/inspection.json', 'utf8'));
for (const name of ['01- Underwater', '01.____________over my head']) {
  const entry = inspection.presets.find((p: { name: string }) => p.name === name);
  check(Boolean(entry), `missing inspection ${name}`);
  const bytes = readFileSync(entry.sourcePath);
  check(createHash('sha256').update(bytes).digest('hex') === entry.sourceSha256, `${name} source immutability`);
  const parsed = parseAvsPreset(bytes);
  for (const c of descendants(parsed.components).filter(c => c.effectId === 25)) {
    const node = entry.nodes.find((n: { path: string }) => n.path === c.path);
    check(createHash('sha256').update(c.payload).digest('hex') === node.payloadSha256, `${name}/${c.path} payload immutability`);
    compare(c, 0, 0, `${name}/${c.path}`);
  }
}
for (const blend of [0, 1, 2, 17]) for (const average of [0, 1]) for (const once of [0, 1]) {
  const c = component([1, 0x57c2e9, blend, average, once]);
  for (const mode of blend === 2 ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 255] : [0]) compare(c, mode, 93, `blend ${blend}/avg ${average}/once ${once}/line ${mode}`);
}
compare(component([0, 0xffffff, 2, 0, 1]), 7, 67, 'disabled does not advance');
compare({ ...component([]), payload: new Uint8Array() }, 0, 0, 'missing-word defaults');
check(decodeRemasteredClear(component([1, -1, 0, 0, 0])).color === 0xffffff, 'packed color mask');
console.log(`remastered-clear-check: PASS (${assertions} assertions; actual five-star payloads, once, resize, modes)`);
