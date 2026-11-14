import { performance } from 'node:perf_hooks';
import { readFileSync } from 'node:fs';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { RemasteredSuperScopeState } from '../src/avs/remastered-superscope.ts';
import { blendLine } from '../src/avs/effects/core.ts';
import { registerAvsSuperScope, type AvsSuperScopeDrawSink } from '../src/avs/effects/superscope.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const file = '.local/remastered-four-star/gpu-baseline/presets/6be2d78e90b7497b63c7f1fcbc2e895c35713ec6b8c7aac46cc2e09fbfbccbb4.avs';
const components = parseAvsPreset(readFileSync(file)).components;
function find(nodes: readonly AvsComponent[]): AvsComponent | undefined {
  for (const node of nodes) { if (node.effectId === 36 && node.path === '4.2') return node; const child = find(node.children); if (child) return child; }
}
const component = find(components);
if (!component) throw new Error('Pyramid SuperScope 4.2 missing');
const width = 1920, height = 1080;
const line = { blendMode: 1, lineWidth: 1, adjustableAlpha: 128 };
const audio: AvsAudioFrame = { waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum: [new Uint8Array(576), new Uint8Array(576)], beat: false, beatLevel: 0 };
const noop: AvsSuperScopeDrawSink = { point() {}, run() {} };
const noOpGlobal = new AvsEelGlobalState();
const noOpRender = registerAvsSuperScope(new AvsEffectRegistry(noOpGlobal), noOpGlobal, noop).handler(component)!;
const framebuffer = new AvsFramebuffer(width, height);
const noOpContext = { component, input: framebuffer, output: framebuffer, audio, line, buffers: new AvsBufferBank(), beat: false, preinit: false };
const scope = new RemasteredSuperScopeState(component, width, height);
// Frozen pre-optimization collector for same-process timing; not used by the renderer.
class BaselineWrites implements AvsSuperScopeDrawSink {
  readonly stamps = new Uint32Array(width * height);
  readonly colors = new Uint32Array(width * height);
  readonly touched = new Uint32Array(width * height);
  readonly packed = new Uint32Array(width * height * 2);
  generation = 0; count = 0;
  begin(): void { this.count = 0; this.generation++; }
  point(index: number, color: number, mode: number, amount: number): void {
    if (mode !== 0 && mode !== 1) throw new RangeError('unsupported');
    if (this.stamps[index] !== this.generation) {
      this.stamps[index] = this.generation; this.touched[this.count++] = index; this.colors[index] = 0;
    }
    this.colors[index] = mode === 1 ? blendLine(color, this.colors[index]!, 1, 0) : color;
  }
  run(start: number, end: number, step: number, color: number, mode: number, amount: number): void {
    for (let i = start; i < end; i += step) this.point(i, color, mode, amount);
  }
  pairs(): Uint32Array {
    for (let i = 0; i < this.count; i++) {
      const index = this.touched[i]!; this.packed[i * 2] = index; this.packed[i * 2 + 1] = this.colors[index]!;
    }
    return this.packed.subarray(0, this.count * 2);
  }
}
const baselineWrites = new BaselineWrites();
const baselineGlobal = new AvsEelGlobalState();
const baselineSink: AvsSuperScopeDrawSink = {
  point: (...args) => baselineWrites.point(...args), run: (...args) => baselineWrites.run(...args),
};
const baselineRender = registerAvsSuperScope(new AvsEffectRegistry(baselineGlobal), baselineGlobal, baselineSink).handler(component)!;
const baselineContext = { ...noOpContext };
function measure(label: string, fn: (frame: number) => void, count: () => number): void {
  const times: number[] = [];
  for (let frame = 0; frame < 90; frame++) {
    audio.beat = frame % 7 === 0;
    const t = performance.now(); fn(frame); const elapsed = performance.now() - t;
    if (frame >= 20) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({ label, p50ms: times[Math.floor(times.length / 2)], p95ms: times[Math.floor(times.length * .95)], count: count() }));
}
measure('noop-raster-and-sink', () => { noOpContext.beat = audio.beat; noOpRender(noOpContext); }, () => 0);
measure('baseline-sparse', () => { baselineContext.beat = audio.beat; baselineWrites.begin(); baselineRender(baselineContext); baselineWrites.pairs(); }, () => baselineWrites.count);
measure('remastered-sparse', () => { scope.update(audio, line); scope.writes.pairs(); }, () => scope.writes.count);
