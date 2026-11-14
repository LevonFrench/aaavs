import type { AvsLineRenderState } from './executor.ts';
import { blendPixel } from './framebuffer.ts';
import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import type { AvsAudioFrame, AvsComponent } from './types.ts';

export interface RemasteredMosaicConfig {
  readonly enabled: boolean;
  readonly quality: number;
  readonly beatQuality: number;
  readonly additive: boolean;
  readonly average: boolean;
  readonly onBeat: boolean;
  readonly duration: number;
}

export function decodeRemasteredMosaic(component: AvsComponent): RemasteredMosaicConfig {
  if (component.effectId !== 30 || component.apeId || component.list) throw new RangeError('Expected built-in Mosaic leaf (30)');
  const bytes = component.payload;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (offset: number, fallback: number) => offset + 4 <= bytes.length ? view.getInt32(offset, true) : fallback;
  const quality = word(4, 50);
  return { enabled: word(0, 1) !== 0, quality, beatQuality: word(8, quality),
    additive: word(12, 0) !== 0, average: word(16, 0) !== 0,
    onBeat: word(20, 0) !== 0, duration: Math.max(1, word(24, 15)) };
}

export function assessRemasteredMosaic(component: AvsComponent): { eligible: boolean; reason: string } {
  if (component.effectId !== 30 || component.apeId || component.list) return { eligible: false, reason: 'not a built-in Mosaic leaf' };
  return { eligible: true, reason: 'exact CPU beat scheduler and integer sampling maps with resident GPU blend' };
}

const MAX_PIXELS = 16_777_216;
function assertSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > MAX_PIXELS) {
    throw new RangeError('Mosaic size outside resident limits');
  }
}

/** Classic beat/duration state; maps encode the native integer stepping, including held last samples. */
export class RemasteredMosaicState {
  readonly config: RemasteredMosaicConfig;
  quality: number;
  remaining = 0;
  effectiveQuality: number;
  apply = false;
  readonly mode: 0 | 1 | 2;
  xMap = new Uint32Array(0);
  yMap = new Uint32Array(0);
  mapVersion = 0;
  private mapQuality = Number.NaN;
  private mapWidth = 0;
  private mapHeight = 0;
  constructor(readonly component: AvsComponent) {
    this.config = decodeRemasteredMosaic(component);
    this.quality = this.config.quality;
    this.effectiveQuality = this.quality;
    this.mode = this.config.additive ? 1 : this.config.average ? 2 : 0;
  }
  update(_audio: AvsAudioFrame, width: number, height: number, beat: boolean, preinit = false): void {
    assertSize(width, height);
    this.apply = false;
    if (preinit || !this.config.enabled) return;
    const config = this.config;
    if (config.onBeat && beat) { this.quality = config.beatQuality; this.remaining = config.duration; }
    else if (this.remaining === 0) this.quality = config.quality;
    this.effectiveQuality = this.quality;
    if (this.quality > 0 && this.quality < 100) {
      this.apply = true;
      this.ensureMaps(width, height, this.quality);
      if (this.remaining > 0) {
        this.remaining--;
        if (this.remaining > 0) {
          const step = Math.trunc(Math.abs(config.quality - config.beatQuality) / config.duration);
          this.quality += step * (config.beatQuality > config.quality ? -1 : 1);
        }
      }
    } else if (this.remaining > 0) this.remaining--;
  }
  private ensureMaps(width: number, height: number, quality: number): void {
    if (this.mapQuality === quality && this.mapWidth === width && this.mapHeight === height) return;
    const xMap = new Uint32Array(width), yMap = new Uint32Array(height);
    const incrementX = Math.trunc(width * 65536 / quality);
    const incrementY = Math.trunc(height * 65536 / quality);
    let sourceX = incrementX >> 17, xPosition = 0;
    let sampledX = Math.min(width - 1, sourceX);
    for (let x = 0; x < width; x++) {
      xMap[x] = sampledX >= 0 && sampledX < width ? sampledX : 0xffffffff;
      xPosition += 65536;
      if (xPosition >= incrementX) {
        sourceX += xPosition >> 16;
        xPosition -= incrementX;
        if (sourceX < width) sampledX = sourceX;
      }
    }
    let sourceY = incrementY >> 17, yPosition = 0;
    for (let y = 0; y < height; y++) {
      const sampledY = Math.min(height - 1, sourceY);
      yMap[y] = sampledY >= 0 && sampledY < height ? sampledY : 0xffffffff;
      yPosition += 65536;
      if (yPosition >= incrementY) { sourceY += yPosition >> 16; yPosition -= incrementY; }
    }
    this.xMap = xMap; this.yMap = yMap;
    this.mapQuality = quality; this.mapWidth = width; this.mapHeight = height;
    this.mapVersion++;
  }
}

export function renderRemasteredMosaicCpu(source: Uint32Array, state: RemasteredMosaicState, width: number, height: number): Uint32Array {
  assertSize(width, height);
  if (source.length !== width * height) throw new RangeError('Mosaic source size mismatch');
  if (!state.apply) return source.slice();
  const output = new Uint32Array(source.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = y * width + x;
    const sx = state.xMap[x]!, sy = state.yMap[y]!;
    const sampled = sx === 0xffffffff || sy === 0xffffffff ? 0 : source[sy * width + sx]!;
    output[index] = state.mode === 1 ? blendPixel(sampled, source[index]!, 'additive')
      : state.mode === 2 ? blendPixel(sampled, source[index]!, 'average') : sampled;
  }
  return output;
}

export function buildRemasteredMosaicWgsl(): string { return /* wgsl */ `
struct Params { width:u32, height:u32, mode:u32, spare:u32 }
@group(0) @binding(0) var<storage,read> source_pixels:array<u32>;
@group(0) @binding(1) var<storage,read_write> destination_pixels:array<u32>;
@group(0) @binding(2) var<storage,read> x_map:array<u32>;
@group(0) @binding(3) var<storage,read> y_map:array<u32>;
@group(0) @binding(4) var<uniform> params:Params;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
  let index=id.x;if(index>=params.width*params.height){return;}
  let x=index%params.width;let y=index/params.width;
  let sx=x_map[x];let sy=y_map[y];
  var sampled=0u;
  if(sx!=0xffffffffu&&sy!=0xffffffffu){sampled=source_pixels[sy*params.width+sx];}
  if(params.mode==0u){destination_pixels[index]=sampled;return;}
  let original=source_pixels[index];
  if(params.mode==2u){destination_pixels[index]=((sampled>>1u)&0x007f7f7fu)+((original>>1u)&0x007f7f7fu);return;}
  let r=min(255u,(sampled&255u)+(original&255u));
  let g=min(255u,((sampled>>8u)&255u)+((original>>8u)&255u));
  let b=min(255u,((sampled>>16u)&255u)+((original>>16u)&255u));
  destination_pixels[index]=r|(g<<8u)|(b<<16u);
}`; }

/** Resident packed Mosaic; CPU controls exact scheduling and sample coordinates. */
export class RemasteredMosaicGpuPass implements PackedAvsGpuPass {
  readonly capability = { id: 'remastered-mosaic-exact', backend: 'webgpu' as const,
    lane: 'exact' as const, byteExact: true,
    reason: 'Classic beat/duration state and integer stepping maps on CPU; exact packed resident sample/blend.' };
  readonly state: RemasteredMosaicState;
  private readonly pipeline: GPUComputePipeline;
  private readonly xMap: GPUBuffer;
  private readonly yMap: GPUBuffer;
  private readonly params: GPUBuffer;
  private uploadedVersion = -1;
  private destroyed = false;
  constructor(private readonly device: GPUDevice, component: AvsComponent,
    readonly width: number, readonly height: number, state?: RemasteredMosaicState) {
    assertSize(width, height);
    this.state = state ?? new RemasteredMosaicState(component);
    if (this.state.component !== component) throw new Error('Mosaic state belongs to a different component');
    this.pipeline = device.createComputePipeline({ layout: 'auto', compute: {
      module: device.createShaderModule({ code: buildRemasteredMosaicWgsl() }), entryPoint: 'main',
    } });
    this.xMap = device.createBuffer({ size: width * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.yMap = device.createBuffer({ size: height * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }
  update(audio: AvsAudioFrame, _line?: AvsLineRenderState, preinit = false): void {
    if (this.destroyed) throw new Error('Mosaic pass is destroyed');
    this.state.update(audio, this.width, this.height, audio.beat, preinit);
    if (!this.state.apply) return;
    if (this.uploadedVersion !== this.state.mapVersion) {
      this.device.queue.writeBuffer(this.xMap, 0, this.state.xMap);
      this.device.queue.writeBuffer(this.yMap, 0, this.state.yMap);
      this.uploadedVersion = this.state.mapVersion;
    }
    this.device.queue.writeBuffer(this.params, 0, new Uint32Array([this.width, this.height, this.state.mode, 0]));
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('Mosaic pass is destroyed');
    const bytes = this.width * this.height * 4;
    if (context.device !== this.device || context.width !== this.width || context.height !== this.height ||
      context.source === context.target || context.source.size !== bytes || context.target.size !== bytes) {
      throw new RangeError('Mosaic requires matching device/dimensions and distinct exact-size framebuffers');
    }
    if (!this.state.apply) { context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, bytes); return; }
    const group = this.device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: context.source } },
      { binding: 1, resource: { buffer: context.target } },
      { binding: 2, resource: { buffer: this.xMap } },
      { binding: 3, resource: { buffer: this.yMap } },
      { binding: 4, resource: { buffer: this.params } },
    ] });
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED exact Mosaic' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.width * this.height / 256)); pass.end();
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.xMap.destroy(); this.yMap.destroy(); this.params.destroy();
  }
}
