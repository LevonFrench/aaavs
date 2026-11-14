import { AVS_BLEND_TABLE, AVS_LIST_BLEND_MODES, type AvsListBlendMode } from './framebuffer.ts';
import { decodeAvsUniqueTone, type AvsUniqueToneConfig } from './effects/scripted-transforms.ts';
import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';

export { decodeAvsUniqueTone };
export type { AvsUniqueToneConfig };

/** Uses the CPU table verbatim, including JavaScript's floating-point truncation. */
export function remasteredBlendTable(): Uint32Array { return Uint32Array.from(AVS_BLEND_TABLE); }

const CHANNELS = /* wgsl */ `
fn channel(p:u32, shift:u32)->u32 { return (p>>shift)&255u; }
fn table(x:u32,y:u32)->u32 { return blend_table[(x<<8u)|y]; }
fn pack(v:vec3u)->u32 { return v.x|(v.y<<8u)|(v.z<<16u); }
fn unpack(p:u32)->vec3u { return vec3u(channel(p,0u),channel(p,8u),channel(p,16u)); }
fn adjustable(s:vec3u,d:vec3u,a:u32)->vec3u {
 return vec3u(table(s.x,a)+table(d.x,255u-a),table(s.y,a)+table(d.y,255u-a),table(s.z,a)+table(d.z,255u-a));
}
`;

function validateMode(mode: AvsListBlendMode): void {
  if (!Object.values(AVS_LIST_BLEND_MODES).includes(mode)) throw new RangeError(`Unsupported list blend ${String(mode)}`);
}
function alpha(amount: number): number {
  if (!Number.isFinite(amount)) throw new RangeError('List blend amount must be finite');
  return Math.max(0, Math.min(255, Math.trunc(amount)));
}
function shape(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || !Number.isSafeInteger(width * height)) {
    throw new RangeError('List blend dimensions must be positive integers');
  }
}

/** All fourteen list modes, including checkerboard selection and depth inversion. */
export function buildRemasteredListBlendWgsl(width: number, height: number, mode: AvsListBlendMode, amount = 128, invertDepth = false, hasDepth = true): string {
  shape(width, height); validateMode(mode); const a = alpha(amount);
  let body: string;
  switch (mode) {
    case 'ignore': body = 'result=destination_pixels[i];'; break;
    case 'replace': body = 'result=source_pixels[i];'; break;
    case 'average': body = 'result=((source_pixels[i]>>1u)&0x007f7f7fu)+((destination_pixels[i]>>1u)&0x007f7f7fu);'; break;
    case 'maximum': body = 'result=pack(max(s,d));'; break;
    case 'minimum': body = 'result=pack(min(s,d));'; break;
    case 'additive': body = 'result=pack(min(vec3u(255u),s+d));'; break;
    case 'destination-minus-source': body = 'result=pack(d-min(d,s));'; break;
    case 'source-minus-destination': body = 'result=pack(s-min(s,d));'; break;
    case 'every-other-line': body = `result=select(destination_pixels[i],source_pixels[i],((i/${width}u)&1u)==0u);`; break;
    case 'every-other-pixel': body = `let y=i/${width}u; let x=i%${width}u; result=select(destination_pixels[i],source_pixels[i],(x&1u)==(y&1u));`; break;
    case 'xor': body = 'result=(source_pixels[i]^destination_pixels[i])&0x00ffffffu;'; break;
    case 'adjustable': body = `result=pack(adjustable(s,d,${a}u));`; break;
    case 'multiply': body = 'result=pack(vec3u(table(s.x,d.x),table(s.y,d.y),table(s.z,d.z)));'; break;
    case 'buffer-depth': body = hasDepth
      ? `let v=unpack(depth_pixels[i]); let depth=max(v.x,max(v.y,v.z)); result=pack(adjustable(s,d,${invertDepth ? '255u-depth' : 'depth'}));`
      : 'result=destination_pixels[i];'; break;
  }
  return /* wgsl */ `
@group(0) @binding(0) var<storage,read> source_pixels:array<u32>;
@group(0) @binding(1) var<storage,read_write> target_pixels:array<u32>;
@group(0) @binding(2) var<storage,read> destination_pixels:array<u32>;
@group(0) @binding(3) var<storage,read> depth_pixels:array<u32>;
@group(0) @binding(4) var<storage,read> blend_table:array<u32>;
${CHANNELS}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
 let i=id.x; if(i>=${width * height}u){return;}
 let s=unpack(source_pixels[i]); let d=unpack(destination_pixels[i]); var result:u32;
 ${body} target_pixels[i]=result;
}`;
}

/** CPU mirror of the generated shader, for oracle checks; not a GPU execution claim. */
export function remasteredListBlendPixel(source: number, destination: number, mode: AvsListBlendMode, x: number, y: number, amount = 128, depth?: number, invertDepth = false): number {
  validateMode(mode); const a = alpha(amount);
  if (mode === 'ignore' || (mode === 'buffer-depth' && depth === undefined)) return destination >>> 0;
  if (mode === 'replace' || (mode === 'every-other-line' && !(y & 1)) || (mode === 'every-other-pixel' && (x & 1) === (y & 1))) return source >>> 0;
  if (mode === 'every-other-line' || mode === 'every-other-pixel') return destination >>> 0;
  if (mode === 'average') return ((source >>> 1) & 0x007f7f7f) + ((destination >>> 1) & 0x007f7f7f);
  if (mode === 'xor') return (source ^ destination) & 0x00ffffff;
  const table = (x: number, y: number) => AVS_BLEND_TABLE[(x << 8) | y]!;
  let mix = a;
  if (mode === 'buffer-depth') { mix = Math.max(depth! & 255, (depth! >>> 8) & 255, (depth! >>> 16) & 255); if (invertDepth) mix = 255 - mix; }
  let result = 0;
  for (const shift of [0, 8, 16]) {
    const s = (source >>> shift) & 255, d = (destination >>> shift) & 255;
    let value: number;
    switch (mode) {
      case 'maximum': value = Math.max(s, d); break;
      case 'minimum': value = Math.min(s, d); break;
      case 'additive': value = Math.min(255, s + d); break;
      case 'destination-minus-source': value = Math.max(0, d - s); break;
      case 'source-minus-destination': value = Math.max(0, s - d); break;
      case 'multiply': value = table(s, d); break;
      default: value = table(s, mix) + table(d, 255 - mix);
    }
    result |= value << shift;
  }
  return result >>> 0;
}

function tableBuffer(device: GPUDevice): GPUBuffer {
  const table = remasteredBlendTable();
  const buffer = device.createBuffer({ label: 'REMASTERED exact AVS blend table', size: table.byteLength, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true });
  new Uint32Array(buffer.getMappedRange()).set(table); buffer.unmap(); return buffer;
}
function layout(device: GPUDevice, count: number): GPUBindGroupLayout {
  return device.createBindGroupLayout({ entries: Array.from({ length: count }, (_, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: binding === 1 ? 'storage' as const : 'read-only-storage' as const } })) });
}
function pipeline(device: GPUDevice, bindingLayout: GPUBindGroupLayout, code: string): GPUComputePipeline {
  return device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [bindingLayout] }), compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
}
function encode(context: AvsGpuPassContext, bindingLayout: GPUBindGroupLayout, compute: GPUComputePipeline, buffers: GPUBuffer[], count: number): void {
  const group = context.device.createBindGroup({ layout: bindingLayout, entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
  const pass = context.encoder.beginComputePass({ label: 'REMASTERED packed-u32 primitive' });
  pass.setPipeline(compute); pass.setBindGroup(0, group); pass.dispatchWorkgroups(Math.ceil(count / 256)); pass.end();
}
function requireBuffers(target: GPUBuffer, sources: GPUBuffer[], bytes: number): void {
  if (sources.includes(target)) throw new Error('REMASTERED target must be distinct from every read buffer');
  for (const buffer of [target, ...sources]) if (buffer.size !== bytes) throw new RangeError(`Expected exact framebuffer buffer size ${bytes}, got ${buffer.size}`);
}

/** List/local source blends over an explicit parent snapshot into a distinct target. */
export class RemasteredListBlendGpuPass {
  private readonly table: GPUBuffer;
  private readonly bindingLayout: GPUBindGroupLayout;
  private readonly compute: GPUComputePipeline;
  private readonly noDepth: GPUComputePipeline;
  constructor(device: GPUDevice, readonly width: number, readonly height: number, readonly mode: AvsListBlendMode, amount = 128, invertDepth = false) {
    const code = buildRemasteredListBlendWgsl(width, height, mode, amount, invertDepth);
    this.table = tableBuffer(device); this.bindingLayout = layout(device, 5);
    this.compute = pipeline(device, this.bindingLayout, code);
    this.noDepth = mode === 'buffer-depth' ? pipeline(device, this.bindingLayout, buildRemasteredListBlendWgsl(width, height, mode, amount, invertDepth, false)) : this.compute;
  }
  encode(context: AvsGpuPassContext, destination: GPUBuffer, depth?: GPUBuffer): void {
    if (context.width !== this.width || context.height !== this.height) throw new RangeError('List blend framebuffer dimensions changed');
    requireBuffers(context.target, [context.source, destination, ...(depth ? [depth] : [])], this.width * this.height * 4);
    encode(context, this.bindingLayout, depth ? this.compute : this.noDepth, [context.source, context.target, destination, depth ?? destination, this.table], this.width * this.height);
  }
  destroy(): void { this.table.destroy(); }
}

export function remasteredUniqueTonePixel(original: number, config: AvsUniqueToneConfig): number {
  if (!config.enabled) return original >>> 0;
  let depth = Math.max(original & 255, (original >>> 8) & 255, (original >>> 16) & 255);
  if (config.invert) depth = 255 - depth;
  let tone = 0;
  for (const shift of [0, 8, 16]) tone |= AVS_BLEND_TABLE[(depth << 8) | ((config.color >>> shift) & 255)]! << shift;
  if (config.additive) return remasteredListBlendPixel(tone, original, 'additive', 0, 0);
  if (config.average) return ((tone >>> 1) & 0x007f7f7f) + ((original >>> 1) & 0x007f7f7f);
  return tone;
}
export function buildRemasteredUniqueToneWgsl(config: AvsUniqueToneConfig): string {
  const color = config.color & 0xffffff;
  const body = !config.enabled ? 'target_pixels[i]=original;'
    : `let d=unpack(original); let raw=max(d.x,max(d.y,d.z)); let depth=${config.invert ? '255u-raw' : 'raw'};
 let tone=vec3u(table(depth,${color & 255}u),table(depth,${(color >>> 8) & 255}u),table(depth,${(color >>> 16) & 255}u));
 target_pixels[i]=${config.additive ? 'pack(min(vec3u(255u),tone+d))' : config.average ? 'pack((tone>>vec3u(1u))+(d>>vec3u(1u)))' : 'pack(tone)'};`;
  return /* wgsl */ `
@group(0) @binding(0) var<storage,read> source_pixels:array<u32>;
@group(0) @binding(1) var<storage,read_write> target_pixels:array<u32>;
@group(0) @binding(2) var<storage,read> blend_table:array<u32>;
${CHANNELS}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
 let i=id.x; if(i>=arrayLength(&source_pixels)){return;} let original=source_pixels[i]; ${body}
}`;
}
export class RemasteredUniqueToneGpuPass implements PackedAvsGpuPass {
  readonly capability = { id: 'remastered-unique-tone-packed-u32', backend: 'webgpu' as const, lane: 'exact' as const, byteExact: true, reason: 'CPU blend-table bytes and integer channel arithmetic; GPU parity requires runtime verification.' };
  private readonly table: GPUBuffer;
  private readonly bindingLayout: GPUBindGroupLayout;
  private readonly compute: GPUComputePipeline;
  constructor(device: GPUDevice, config: AvsUniqueToneConfig) {
    this.table = tableBuffer(device); this.bindingLayout = layout(device, 3);
    this.compute = pipeline(device, this.bindingLayout, buildRemasteredUniqueToneWgsl(config));
  }
  encode(context: AvsGpuPassContext): void {
    requireBuffers(context.target, [context.source], context.width * context.height * 4);
    encode(context, this.bindingLayout, this.compute, [context.source, context.target, this.table], context.width * context.height);
  }
  destroy(): void { this.table.destroy(); }
}
