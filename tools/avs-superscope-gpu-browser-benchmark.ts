import {
  AVS_AUDIO_SAMPLES,
  AvsEelVm,
  EnhancedSuperScopeGpuGenerator,
  avsAudioSample,
  compileAvsEel,
  compileEnhancedSuperScopeGpu,
  decodeAvsSuperScope,
  parseAvsPreset,
  type AvsAudioFrame,
  type AvsComponent,
} from '../src/avs/index.ts';

const PRESET = '/assets/avs-presets/winamp-5-picks/jheriko%20-%20not%20quite%20a%20bendy%20tunnel%20(skupers%20remix).avs';
const points = 8_192;
const frames = 5;
const samples = 5;

void run().catch(error => finish({ error: errorText(error) }));

async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const response = await fetch(PRESET);
  if (!response.ok) throw new Error(`Preset fetch failed: ${response.status}`);
  const ast = parseAvsPreset(new Uint8Array(await response.arrayBuffer()));
  const candidates: Array<{ source: string; bytes: number }> = [];
  visit(ast.components, component => {
    if (component.apeId || component.effectId !== 36) return;
    const source = decodeAvsSuperScope(component.payload).point;
    const compiled = compileEnhancedSuperScopeGpu(source);
    if (compiled.eligible) candidates.push({ source, bytes: source.length });
  });
  candidates.sort((a, b) => b.bytes - a.bytes);
  const selected = candidates[0];
  if (!selected) throw new Error('Preset has no enhanced-GPU-eligible SuperScope');
  const compiled = compileEnhancedSuperScopeGpu(selected.source);
  if (!compiled.eligible) throw new Error(compiled.reason);

  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter');
  const device = await adapter.requestDevice();
  const diagnostics = await device.createShaderModule({ code: compiled.program.wgsl }).getCompilationInfo();
  const shaderErrors = diagnostics.messages.filter(message => message.type === 'error');
  if (shaderErrors.length) throw new Error(shaderErrors.map(message =>
    `${message.lineNum}:${message.linePos} ${message.message}`).join('\n'));
  device.pushErrorScope('validation');
  const generator = new EnhancedSuperScopeGpuGenerator(device, compiled.program, points);
  const validation = await device.popErrorScope();
  if (validation) throw validation;

  const audio = deterministicAudio();
  const variables = Object.fromEntries(compiled.program.uniformNames.map(name => [name, .5]));
  const frame = { count: points, width: 1920, height: 1080, xor: 128 as const,
    audio: audio.waveform[0], hostAudio: audio, variables };
  const cpu = compileAvsEel(selected.source);
  const vm = new AvsEelVm({ seed: 0x5eeda11, host: {
    getosc: (band, width, channel) => avsAudioSample(audio, 'osc', band, width, channel),
    getspec: (band, width, channel) => avsAudioSample(audio, 'spec', band, width, channel),
  } });
  for (const [name, value] of Object.entries(variables)) vm.set(name, value);
  const execute = cpu.bind(vm);
  const bindings = ['i', 'v', 'x', 'y', 'red', 'green', 'blue', 'skip'].map(name => vm.bindVariable(name));

  let checksum = 0;
  const cpuFrame = (): void => {
    const [i, v, x, y, red, green, blue, skip] = bindings;
    for (let index = 0; index < points; index++) {
      const position = index * 576 / points;
      const source = Math.trunc(position);
      const fraction = position - source;
      const a = audio.waveform[0][Math.min(575, source)]! ^ 128;
      const b = audio.waveform[0][Math.min(575, source + 1)]! ^ 128;
      i!.values[i!.index] = index / (points - 1);
      v!.values[v!.index] = (a * (1 - fraction) + b * fraction) / 128 - 1;
      execute();
      checksum += (x!.values[x!.index] ?? 0) + (y!.values[y!.index] ?? 0) +
        (red!.values[red!.index] ?? 0) + (green!.values[green!.index] ?? 0) +
        (blue!.values[blue!.index] ?? 0) + (skip!.values[skip!.index] ?? 0);
    }
  };
  const gpuBatch = async (): Promise<void> => {
    for (let frameIndex = 0; frameIndex < frames; frameIndex++) {
      const count = generator.writeFrame(frame);
      const encoder = device.createCommandEncoder();
      generator.encode(encoder, count);
      device.queue.submit([encoder.finish()]);
    }
    await device.queue.onSubmittedWorkDone();
  };

  cpuFrame();
  await gpuBatch();
  const cpuMs: number[] = [];
  const gpuMs: number[] = [];
  for (let sample = 0; sample < samples; sample++) {
    let started = performance.now();
    for (let frameIndex = 0; frameIndex < frames; frameIndex++) cpuFrame();
    cpuMs.push((performance.now() - started) / frames);
    started = performance.now();
    await gpuBatch();
    gpuMs.push((performance.now() - started) / frames);
  }
  const cpuMedian = median(cpuMs);
  const gpuMedian = median(gpuMs);
  const differential = await compareOneFrame(generator, device, frame, cpuFrameSnapshot());
  const transferBytes = 576 * 4 + Math.max(16, compiled.program.uniformNames.length * 4) + 32 +
    (compiled.program.usesHostAudio ? 576 * 4 * 4 : 0);
  generator.destroy();
  device.destroy();
  finish({
    adapter: {
      vendor: adapter.info.vendor, architecture: adapter.info.architecture,
      device: adapter.info.device, description: adapter.info.description,
    },
    preset: PRESET.split('/').at(-1), pointScriptBytes: selected.bytes,
    points, frames, samples, cpuMedianMs: cpuMedian, gpuMedianMs: gpuMedian,
    speedup: cpuMedian / gpuMedian, uploadBytesPerFrame: transferBytes,
    outputBytesResident: points * compiled.program.outputStrideBytes,
    readbackBytesPerFrame: 0, differential, checksum,
  });

  function cpuFrameSnapshot(): Uint32Array {
    const result = new Uint32Array(points * 4);
    const [i, v, x, y, red, green, blue, skip] = bindings;
    const drawmode = vm.bindVariable('drawmode');
    const linesize = vm.bindVariable('linesize');
    for (let index = 0; index < points; index++) {
      const position = index * 576 / points;
      const source = Math.trunc(position);
      const fraction = position - source;
      const a = audio.waveform[0][Math.min(575, source)]! ^ 128;
      const b = audio.waveform[0][Math.min(575, source + 1)]! ^ 128;
      i!.values[i!.index] = index / (points - 1);
      v!.values[v!.index] = (a * (1 - fraction) + b * fraction) / 128 - 1;
      execute();
      const xv = x!.values[x!.index] ?? 0;
      const yv = y!.values[y!.index] ?? 0;
      const rv = red!.values[red!.index] ?? 0;
      const gv = green!.values[green!.index] ?? 0;
      const bv = blue!.values[blue!.index] ?? 0;
      const skipped = (skip!.values[skip!.index] ?? 0) >= .00001 ? 1 : 0;
      const line = (drawmode.values[drawmode.index] ?? 0) >= .00001 ? 2 : 0;
      const size = clamp(Math.trunc((linesize.values[linesize.index] ?? 0) + .5), 1, 255);
      result[index * 4] = Math.trunc((xv + 1) * frame.width * .5);
      result[index * 4 + 1] = Math.trunc((yv + 1) * frame.height * .5);
      result[index * 4 + 2] = byte(bv) | (byte(gv) << 8) | (byte(rv) << 16);
      result[index * 4 + 3] = skipped | line | (size << 8);
    }
    return result;
  }
}

async function compareOneFrame(
  generator: EnhancedSuperScopeGpuGenerator,
  device: GPUDevice,
  frame: Parameters<EnhancedSuperScopeGpuGenerator['writeFrame']>[0],
  cpu: Uint32Array,
): Promise<object> {
  const count = generator.writeFrame(frame);
  const encoder = device.createCommandEncoder();
  const dispatch = generator.encode(encoder, count);
  const bytes = count * dispatch.outputStrideBytes;
  const readback = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  encoder.copyBufferToBuffer(dispatch.output, 0, readback, 0, bytes);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const gpu = new Uint32Array(readback.getMappedRange());
  let coordinateExact = 0;
  let coordinateWithinOne = 0;
  let colorExact = 0;
  let flagsExact = 0;
  let maxCoordinateDelta = 0;
  let maxChannelDelta = 0;
  for (let index = 0; index < count; index++) {
    const offset = index * 4;
    const xDelta = Math.abs((gpu[offset]! | 0) - (cpu[offset]! | 0));
    const yDelta = Math.abs((gpu[offset + 1]! | 0) - (cpu[offset + 1]! | 0));
    if (xDelta === 0 && yDelta === 0) coordinateExact++;
    if (xDelta <= 1 && yDelta <= 1) coordinateWithinOne++;
    maxCoordinateDelta = Math.max(maxCoordinateDelta, xDelta, yDelta);
    const gpuColor = gpu[offset + 2]!;
    const cpuColor = cpu[offset + 2]!;
    if (gpuColor === cpuColor) colorExact++;
    for (const shift of [0, 8, 16]) {
      maxChannelDelta = Math.max(maxChannelDelta, Math.abs(((gpuColor >>> shift) & 255) - ((cpuColor >>> shift) & 255)));
    }
    if (gpu[offset + 3] === cpu[offset + 3]) flagsExact++;
  }
  readback.unmap();
  readback.destroy();
  return {
    points: count,
    coordinateExactRatio: coordinateExact / count,
    coordinateWithinOneRatio: coordinateWithinOne / count,
    colorExactRatio: colorExact / count,
    flagsExactRatio: flagsExact / count,
    maxCoordinateDelta,
    maxChannelDelta,
  };
}

function deterministicAudio(): AvsAudioFrame {
  const waveform = [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)] as const;
  const spectrum = [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)] as const;
  for (let channel = 0; channel < 2; channel++) for (let index = 0; index < AVS_AUDIO_SAMPLES; index++) {
    waveform[channel][index] = Math.trunc(Math.sin(index * (channel ? .113 : .071)) * 96) & 255;
    spectrum[channel][index] = Math.max(0, 224 - Math.trunc(index * .35) - channel * 13);
  }
  return { waveform, spectrum, beat: false, beatLevel: AVS_AUDIO_SAMPLES * 24 };
}
function visit(components: readonly AvsComponent[], callback: (component: AvsComponent) => void): void {
  for (const component of components) { callback(component); visit(component.children, callback); }
}
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.trunc(sorted.length / 2)]!;
}
function byte(value: number): number { return value <= 0 ? 0 : value >= 1 ? 255 : Math.trunc(value * 255); }
function clamp(value: number, minimum: number, maximum: number): number {
  return value < minimum ? minimum : value > maximum ? maximum : value;
}
function finish(result: object): void {
  const output = document.querySelector('pre')!;
  output.textContent = JSON.stringify(result, null, 2);
  document.documentElement.dataset.done = 'true';
  console.log(`AAAVS_GPU_BENCHMARK ${JSON.stringify(result)}`);
}
function errorText(error: unknown): string {
  if (typeof error === 'object' && error && 'message' in error) return String(error.message);
  return String(error);
}
