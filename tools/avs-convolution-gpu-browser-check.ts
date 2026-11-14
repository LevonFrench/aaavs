import {
  AVS_AUDIO_SAMPLES, AVS_CONVOLUTION_APE_ID, AvsExecutor, AvsFramebuffer,
  ExactAvsConvolutionGpuPass, registerAvsConvolutionFilter,
  type AvsAudioFrame, type AvsComponent, type AvsConvolutionConfig, type AvsPresetAst,
} from '../src/avs/index.ts';
import { buildExactAvsPointwiseWgsl, type ExactAvsPointwiseOperation } from '../src/avs/gpu-frame-graph.ts';

void run().catch(error => finish({ error: error instanceof Error ? error.stack : String(error) }));
const width = 640, height = 360, bytes = width * height * 4;
const kernel = [0,0,0,0,0,0,0,0,1,0,1,0,1,0,0,0,1,1,1,0,0,0,1,1,0,1,1,0,0,0,1,1,1,0,0,0,1,0,1,0,1,0,0,0,0,0,0,0,0];
const config: AvsConvolutionConfig = { enabled: true, wrap: false, absolute: false, twoPass: false, kernel, bias: 0, scale: 16, legacyFilename: '' };
const pointwise: readonly ExactAvsPointwiseOperation[] = [{ kind: 'invert' }, { kind: 'fast-brightness', direction: 1 }];

async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter');
  const device = await adapter.requestDevice();
  let differentialPixels = 0;
  for (const [fixtureIndex, fixture] of differentialFixtures().entries()) {
    const fixtureSource = deterministicPixels(31 * 19);
    try { await differential(device, fixture, 31, 19, fixtureSource); }
    catch (error) { throw new Error(`fixture ${fixtureIndex}: ${error instanceof Error ? error.message : String(error)}`); }
    differentialPixels += fixtureSource.length;
  }
  device.pushErrorScope('validation');
  const pass = new ExactAvsConvolutionGpuPass(device, config, width, height, true);
  const direct = new ExactAvsConvolutionGpuPass(device, config, width, height, false);
  const fused = new ExactAvsConvolutionGpuPass(device, config, width, height, false, pointwise);
  const shaderError = await device.popErrorScope(); if (shaderError) throw shaderError;
  const source = deterministicPixels(width * height);
  const expected = cpuFrame(source, config, width, height);
  const a = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  const b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const c = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const pointModule = device.createShaderModule({ code: buildExactAvsPointwiseWgsl(pointwise) });
  const pointPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: pointModule, entryPoint: 'pointwise_main' } });
  const pointGroup = device.createBindGroup({ layout: pointPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: b } }, { binding: 1, resource: { buffer: c } }] });
  const readback = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  device.queue.writeBuffer(a, 0, source);
  let encoder = device.createCommandEncoder();
  pass.encode({ device, encoder, width, height, source: a, target: b });
  encoder.copyBufferToBuffer(b, 0, readback, 0, bytes); device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const actual = new Uint32Array(readback.getMappedRange()); const exactPixels = actual.length;
  for (let index = 0; index < actual.length; index++) if (actual[index] !== expected[index]) {
    throw new Error(`pixel ${index}: ${actual[index]!.toString(16)} != ${expected[index]!.toString(16)}`);
  }
  readback.unmap();
  device.queue.writeBuffer(a, 0, source); encoder = device.createCommandEncoder();
  fused.encode({ device, encoder, width, height, source: a, target: c }); encoder.copyBufferToBuffer(c, 0, readback, 0, bytes); device.queue.submit([encoder.finish()]); await readback.mapAsync(GPUMapMode.READ);
  const fusedActual = new Uint32Array(readback.getMappedRange()), fusedExpected = expected.map(fusedPointwiseCpu);
  for (let index = 0; index < fusedActual.length; index++) if (fusedActual[index] !== fusedExpected[index]) throw new Error(`fused pixel ${index}: ${fusedActual[index]!.toString(16)} != ${fusedExpected[index]!.toString(16)}`);
  readback.unmap();

  const cpuSamples: number[] = [], gpuSamples: number[] = [], directSamples: number[] = [], chainSamples: number[] = [], fusedSamples: number[] = [];
  for (let sample = 0; sample < 7; sample++) {
    let started = performance.now(); cpuFrame(source, config, width, height); cpuSamples.push(performance.now() - started);
    device.queue.writeBuffer(a, 0, source);
    encoder = device.createCommandEncoder(); started = performance.now();
    pass.encode({ device, encoder, width, height, source: a, target: b });
    device.queue.submit([encoder.finish()]); await device.queue.onSubmittedWorkDone();
    gpuSamples.push(performance.now() - started);
    device.queue.writeBuffer(a, 0, source); encoder = device.createCommandEncoder(); started = performance.now();
    direct.encode({ device, encoder, width, height, source: a, target: b });
    device.queue.submit([encoder.finish()]); await device.queue.onSubmittedWorkDone();
    directSamples.push(performance.now() - started);
    device.queue.writeBuffer(a, 0, source); encoder = device.createCommandEncoder(); started = performance.now();
    direct.encode({ device, encoder, width, height, source: a, target: b }); const pointPass = encoder.beginComputePass(); pointPass.setPipeline(pointPipeline); pointPass.setBindGroup(0, pointGroup); pointPass.dispatchWorkgroups(Math.ceil(source.length / 256)); pointPass.end(); device.queue.submit([encoder.finish()]); await device.queue.onSubmittedWorkDone(); chainSamples.push(performance.now() - started);
    device.queue.writeBuffer(a, 0, source); encoder = device.createCommandEncoder(); started = performance.now();
    fused.encode({ device, encoder, width, height, source: a, target: c }); device.queue.submit([encoder.finish()]); await device.queue.onSubmittedWorkDone(); fusedSamples.push(performance.now() - started);
  }
  finish({ pass: true, width, height, pixels: source.length, exactPixels, differentialPixels,
    cpuMedianMs: median(cpuSamples), gpuTiledMedianMs: median(gpuSamples), gpuDirectMedianMs: median(directSamples),
    tiledSpeedupVsCpu: median(cpuSamples) / median(gpuSamples), tiledVsDirect: median(directSamples) / median(gpuSamples),
    gpuSeparateChainMedianMs: median(chainSamples), gpuFusedChainMedianMs: median(fusedSamples),
    fusedChainSpeedup: median(chainSamples) / median(fusedSamples), dispatchesSaved: 1, residentBytesSaved: bytes * 2,
    cpuSamples, gpuSamples, directSamples, chainSamples, fusedSamples });
}

async function differential(device: GPUDevice, value: AvsConvolutionConfig, w: number, h: number, source: Uint32Array): Promise<void> {
  const size = source.byteLength, a = device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}), b=device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC}), read=device.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  const pass = new ExactAvsConvolutionGpuPass(device,value,w,h); device.queue.writeBuffer(a,0,source); const encoder=device.createCommandEncoder(); pass.encode({device,encoder,width:w,height:h,source:a,target:b}); encoder.copyBufferToBuffer(b,0,read,0,size); device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ); const actual=new Uint32Array(read.getMappedRange()), expected=cpuFrame(source,value,w,h); for(let i=0;i<actual.length;i++) if(actual[i]!==expected[i]) throw new Error(`fixture pixel ${i}: ${actual[i]!.toString(16)} != ${expected[i]!.toString(16)}`); read.unmap(); a.destroy(); b.destroy(); read.destroy();
}
function differentialFixtures(): AvsConvolutionConfig[] {
  const make=(entries:readonly [number,number][], overrides:Partial<AvsConvolutionConfig>={}):AvsConvolutionConfig=>{const values=Array(49).fill(0);for(const [i,v] of entries)values[i]=v;return{enabled:true,wrap:false,absolute:false,twoPass:false,kernel:values,bias:0,scale:3,legacyFilename:'',...overrides};};
  return [make([[0,-1],[24,5]]),make([[0,-3],[24,1]],{wrap:true}),make([[0,-3],[24,1]],{absolute:true}),make([[0,1],[8,2],[24,-4]],{twoPass:true}),make([[0,2],[17,-1]],{bias:-7,scale:-3}),make([[0,300],[1,-2]],{scale:5})];
}
function cpuFrame(source: Uint32Array, value: AvsConvolutionConfig, w: number, h: number): Uint32Array {
  const payload = new Uint8Array(220), view = new DataView(payload.buffer); view.setInt32(0, 1, true);
  view.setInt32(4,value.wrap?1:0,true); view.setInt32(8,value.absolute?1:0,true); view.setInt32(12,value.twoPass?1:0,true);
  for (let index = 0; index < 49; index++) view.setInt32(16 + index * 4, value.kernel[index]!, true);
  view.setInt32(212,value.bias,true); view.setInt32(216, value.scale, true);
  const component: AvsComponent = { effectId: -1, apeId: AVS_CONVOLUTION_APE_ID, payload, fileOffset: 0, path: '0', children: [], list: null, listCode: null };
  const preset: AvsPresetAst = { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components: [component], byteLength: 220 };
  const audio: AvsAudioFrame = { waveform: [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)], spectrum: [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)], beat: false, beatLevel: 0 };
  const framebuffer = new AvsFramebuffer(w, h, new Uint32Array(source));
  new AvsExecutor(preset, registerAvsConvolutionFilter()).render(framebuffer, audio);
  return new Uint32Array(framebuffer.pixels);
}
function deterministicPixels(count: number): Uint32Array { let state = 0x9e3779b9; const result = new Uint32Array(count); for (let i=0;i<count;i++){ state ^= state<<13; state ^= state>>>17; state ^= state<<5; result[i]=state>>>0; } return result; }
function fusedPointwiseCpu(pixel: number): number { pixel = (pixel & 0x00ffffff) ^ 0x00ffffff; return (pixel >>> 1) & 0x007f7f7f; }
function median(values: number[]): number { return [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)]!; }
function finish(value: unknown): void { document.querySelector('pre')!.textContent=JSON.stringify(value,null,2); document.documentElement.dataset.done='true'; }
