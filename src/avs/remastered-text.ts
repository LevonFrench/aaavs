import { AvsEffectRegistry } from './executor.ts';
import { AvsBufferBank, type AvsFramebuffer, blendPixel } from './framebuffer.ts';
import type { AvsAudioFrame, AvsComponent } from './types.ts';
import type { AvsFrameGraphCapability, AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import { decodeAvsText, rasterizePortableText, registerAvsText, type AvsTextBitmap, type AvsTextConfig, type AvsTextOptions, type AvsTextRasterRequest } from './effects/text.ts';

export const REMASTERED_TEXT_CAPABILITY: AvsFrameGraphCapability = {
  id: 'remastered-text-masked-u32', backend: 'webgpu', lane: '120', byteExact: true,
  reason: 'Classic CPU text scheduler and portable raster; one masked packed-u32 GPU blend over the resident surface.',
};

/**
 * The host substitutions (title, play position, play length) are expanded by
 * the classic function, with the options this state is given. No AAAVS host
 * registers Text with providers for them, so the classic engine prints an
 * empty title and position 0, and the resident Text prints the same. Register
 * substitutions read the preset's registers, which this state's own registry
 * does not share, and unknown patterns are not understood: both fail closed.
 */
export function assessRemasteredText(component: AvsComponent): { eligible: boolean; reason: string } {
  if (component.apeId || component.effectId !== 28 || component.list) return { eligible: false, reason: 'not a Text leaf' };
  const config = decodeAvsText(component.payload);
  if (!config.enabled) return { eligible: true, reason: 'disabled identity pass' };
  for (const match of config.text.matchAll(/\$\(([^)]*)\)/gi)) {
    const token = match[1]!.toLowerCase();
    if (token.startsWith('title') || token.startsWith('playpos') || token.startsWith('playlen')) continue;
    return { eligible: false, reason: `dynamic Text token ${match[0]} is not a host substitution` };
  }
  return { eligible: true, reason: 'classic scheduler with masked resident blend' };
}

/** Keeps the exact classic path-seeded word/beat/random state over completed-frame resize. */
export class RemasteredTextState {
  private readonly registry: AvsEffectRegistry;
  private readonly buffers = new AvsBufferBank();
  /** The last few portable rasters, most recent last: text that alternates between phrases repeats them. */
  private readonly cached = new Map<string, AvsTextBitmap>();
  private cachedSize = '';
  private bitmap: AvsTextBitmap | null = null;
  private config: AvsTextConfig | null = null;
  constructor(readonly component: AvsComponent, options: AvsTextOptions = {}) {
    const assessment = assessRemasteredText(component);
    if (!assessment.eligible) throw new Error(assessment.reason);
    this.registry = registerAvsText(new AvsEffectRegistry(), {
      ...options,
      rasterize: request => this.rasterize(request, options.rasterize),
      bitmapSink: (bitmap, config) => { this.bitmap = bitmap; this.config = config; },
    });
  }
  update(audio: AvsAudioFrame, width: number, height: number): { bitmap: AvsTextBitmap | null; config: AvsTextConfig | null } {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > 16_777_216) throw new RangeError('Text size outside resident bitmap limits');
    this.bitmap = null; this.config = null;
    // The classic handler reads dimensions and never touches pixels with bitmapSink.
    const surface = { width, height, pixels: new Uint32Array(0) } as AvsFramebuffer;
    this.registry.handler(this.component)!({ component: this.component, input: surface, output: surface,
      audio, beat: audio.beat, buffers: this.buffers,
      line: { blendMode: 0, adjustableAlpha: 128, lineWidth: 1 }, preinit: false });
    return { bitmap: this.bitmap, config: this.config };
  }
  get cachedRasterCount(): number { return this.cached.size; }
  /** Portable rasters made so far; a repeated phrase does not add one. */
  rasterCount = 0;
  private rasterize(request: AvsTextRasterRequest, hook?: AvsTextOptions['rasterize']): AvsTextBitmap {
    // Only the portable deterministic raster is cached. A caller-owned rasterizer
    // may depend on external font state beyond these request fields.
    if (hook) return hook(request);
    const key = JSON.stringify([request.width, request.height, request.text, request.color,
      request.outline, request.shadow, request.outlineColor, request.outlineSize,
      request.horizontalAlign, request.verticalAlign, request.horizontalShiftPercent,
      request.verticalShiftPercent, request.font.height]);
    // Rasters of another frame size are of no use after a resize.
    const size = request.width + 'x' + request.height;
    if (size !== this.cachedSize) { this.cached.clear(); this.cachedSize = size; }
    let bitmap = this.cached.get(key);
    if (bitmap) this.cached.delete(key); else { bitmap = rasterizePortableText(request); this.rasterCount++; }
    this.cached.set(key, bitmap);
    if (this.cached.size > REMASTERED_TEXT_RASTERS) this.cached.delete(this.cached.keys().next().value!);
    return bitmap;
  }
}

export function renderRemasteredTextCpu(source: Uint32Array, bitmap: AvsTextBitmap | null, config: AvsTextConfig | null): Uint32Array {
  const result = source.slice();
  if (!bitmap || !config) return result;
  if (bitmap.pixels.length !== source.length || bitmap.mask.length !== source.length) throw new RangeError('Text bitmap dimensions mismatch');
  for (let i = 0; i < source.length; i++) if (bitmap.mask[i]) {
    const rendered = bitmap.pixels[i]!;
    result[i] = config.additive ? blendPixel(rendered, source[i]!, 'additive')
      : config.average ? blendPixel(rendered, source[i]!, 'average') : rendered;
  }
  return result;
}

/** One full-frame packed bitmap upload per new raster; the last few rasters stay on the GPU. */
export class RemasteredTextGpuPass implements PackedAvsGpuPass {
  readonly capability = REMASTERED_TEXT_CAPABILITY;
  private readonly pipeline: GPUComputePipeline;
  /** Raster buffers, least recently used first, each with the bitmap it holds and its bind groups. */
  private readonly rasters: Array<{ buffer: GPUBuffer; bitmap: AvsTextBitmap; groups: WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>> }> = [];
  private readonly params: GPUBuffer;
  private readonly packed: Uint32Array<ArrayBuffer>;
  private mode = -1;
  constructor(private readonly device: GPUDevice, readonly state: RemasteredTextState, readonly width: number, readonly height: number) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > 16_777_216) throw new RangeError('Text size outside resident bitmap limits');
    this.packed = new Uint32Array(new ArrayBuffer(width * height * 4));
    this.params = device.createBuffer({ label: 'AVS Text blend', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const module = device.createShaderModule({ label: 'AVS Text masked blend', code: buildRemasteredTextWgsl() });
    this.pipeline = device.createComputePipeline({ label: 'AVS Text masked blend', layout: 'auto', compute: { module, entryPoint: 'main' } });
  }
  update(audio: AvsAudioFrame): void {
    const { bitmap, config } = this.state.update(audio, this.width, this.height);
    const mode = !bitmap || !config ? 0 : config.additive ? 2 : config.average ? 3 : 1;
    if (mode !== this.mode) { this.device.queue.writeBuffer(this.params, 0, new Uint32Array([mode, this.packed.length, 0, 0])); this.mode = mode; }
    if (!bitmap) return;
    const held = this.rasters.findIndex(raster => raster.bitmap === bitmap);
    if (held >= 0) { this.rasters.push(...this.rasters.splice(held, 1)); return; }
    // A new raster takes a fresh buffer while there is room, then the least recently used one, whose bind groups stay valid.
    const slot = this.rasters.length < REMASTERED_TEXT_RASTERS
      ? { buffer: this.device.createBuffer({ label: 'AVS Text masked raster', size: this.packed.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }), bitmap, groups: new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>() }
      : this.rasters.shift()!;
    slot.bitmap = bitmap;
    for (let i = 0; i < this.packed.length; i++) this.packed[i] = bitmap.mask[i] ? (bitmap.pixels[i]! & 0xffffff) | 0x80000000 : 0;
    this.device.queue.writeBuffer(slot.buffer, 0, this.packed);
    this.rasters.push(slot);
  }
  encode(context: AvsGpuPassContext): void {
    if (context.width !== this.width || context.height !== this.height) throw new Error('Text pass/frame size mismatch');
    // The frame's raster is the most recently used one. With no raster yet the shader's mode is 0 and it only copies.
    if (!this.rasters.length) this.rasters.push({ buffer: this.device.createBuffer({ label: 'AVS Text masked raster', size: this.packed.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }),
      bitmap: { pixels: new Uint32Array(0), mask: new Uint8Array(0), textWidth: 0, textHeight: 0 }, groups: new WeakMap() });
    const raster = this.rasters[this.rasters.length - 1]!;
    let targets = raster.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); raster.groups.set(context.source, targets); }
    let group = targets.get(context.target);
    if (!group) {
      group = this.device.createBindGroup({ label: 'AVS Text masked buffers', layout: this.pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } },
        { binding: 2, resource: { buffer: raster.buffer } }, { binding: 3, resource: { buffer: this.params } },
      ] });
      targets.set(context.target, group);
    }
    const pass = context.encoder.beginComputePass({ label: 'AVS Text masked blend' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.packed.length / 256)); pass.end();
  }
  destroy(): void { for (const raster of this.rasters) raster.buffer.destroy(); this.rasters.length = 0; this.params.destroy(); }
}
/** Rasters kept per Text component, on the CPU and on the GPU. */
export const REMASTERED_TEXT_RASTERS = 4;

export function buildRemasteredTextWgsl(): string { return /* wgsl */ `
struct Params { mode: u32, count: u32, spare0: u32, spare1: u32 };
@group(0) @binding(0) var<storage, read> source_pixels: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination_pixels: array<u32>;
@group(0) @binding(2) var<storage, read> raster: array<u32>;
@group(0) @binding(3) var<uniform> params: Params;
fn add_channel(a:u32,b:u32)->u32 { return min(a+b,255u); }
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x; if(i>=params.count){return;}
  let old=source_pixels[i]; let ink=raster[i];
  if(params.mode==0u || (ink&0x80000000u)==0u){destination_pixels[i]=old;return;}
  let color=ink&0xffffffu;
  if(params.mode==1u){destination_pixels[i]=color;return;}
  if(params.mode==3u){destination_pixels[i]=((old>>1u)&0x007f7f7fu)+((color>>1u)&0x007f7f7fu);return;}
  destination_pixels[i]=add_channel(old&255u,color&255u)
    | (add_channel((old>>8u)&255u,(color>>8u)&255u)<<8u)
    | (add_channel((old>>16u)&255u,(color>>16u)&255u)<<16u);
}`; }
