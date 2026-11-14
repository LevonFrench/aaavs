import type { AvsAudioFrame } from './types.ts';
import type { AvsLineRenderState } from './executor.ts';
import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import type { AvsBitmap } from './effects/bitmap-assets.ts';
import { resolveAvsTexer2Sprite, type AvsTexer2Config, type AvsTexer2Sprite, type AvsTexer2State, type AvsTexerConfig } from './effects/texer.ts';

/**
 * Texer and Texer II (effects/texer.ts) on the resident path.
 *
 * Texer stamps a bitmap, with a saturating add, on each of the first N
 * non-black pixels of the frame in scan order. A sum does not depend on
 * order, so the GPU finds those pixels (a count per row, a running total, a
 * list), scatters every texel of every stamp into per-channel sums and adds
 * the sums to the frame.
 *
 * Texer II runs its scripts on the CPU in the classic state class, which
 * yields the sprites in draw order. Their blends depend on that order, so the
 * sprites are binned into screen tiles in order and each pixel walks its
 * tile's list, sampling and blending exactly as the classic loops do.
 *
 * The CPU functions replay the shaders statement for statement for the
 * differential checks.
 */

const CAPABILITY = (id: string, reason: string) => ({ id, backend: 'webgpu' as const, lane: 'exact' as const, byteExact: true, reason });
const BITMAP_LIMIT = 16_384;
function bitmapWords(bitmap: AvsBitmap): Uint32Array<ArrayBuffer> {
  if (bitmap.width < 2 || bitmap.height < 2 || bitmap.width > BITMAP_LIMIT || bitmap.height > BITMAP_LIMIT) throw new RangeError('Texer bitmap is outside the resident range (2 to 16384 pixels a side)');
  return Uint32Array.from(bitmap.pixels, pixel => pixel & 0x00ffffff) as Uint32Array<ArrayBuffer>;
}
function storage(device: GPUDevice, label: string, words: number, extra = 0): GPUBuffer {
  return device.createBuffer({ label, size: Math.max(4, words * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | extra });
}
function pipelineOf(device: GPUDevice, label: string, code: string, entryPoint: string): GPUComputePipeline {
  return device.createComputePipeline({ label, layout: 'auto', compute: { module: device.createShaderModule({ label, code }), entryPoint } });
}
const FILTER_WGSL = /* wgsl */ `
fn filter_pixel(p: u32, c: u32) -> u32 {
  return (((p & 255u) * (c & 255u)) >> 8u) | (((((p >> 8u) & 255u) * ((c >> 8u) & 255u)) >> 8u) << 8u) | (((((p >> 16u) & 255u) * ((c >> 16u) & 255u)) >> 8u) << 16u);
}
`;
function filterPixel(p: number, c: number): number {
  return (((p & 255) * (c & 255)) >>> 8) | (((((p >>> 8) & 255) * ((c >>> 8) & 255)) >>> 8) << 8) | (((((p >>> 16) & 255) * ((c >>> 16) & 255)) >>> 8) << 16);
}

// ---------------------------------------------------------------- Texer

/** Stamps drawn: the classic loop counts a stamp before it compares, so a limit below one still draws one. */
export function remasteredTexerLimit(config: Pick<AvsTexerConfig, 'particles'>, pixels: number): number {
  return Math.min(Math.max(1, config.particles), pixels);
}
const TEXER_PARAMS = /* wgsl */ `
struct Params { width: u32, height: u32, pixels: u32, limit: u32, bitmapWidth: u32, bitmapHeight: u32, colorize: u32, addToInput: u32 };
`;
/** Row y: how many non-black pixels it holds. */
export const REMASTERED_TEXER_COUNT_WGSL = /* wgsl */ `${TEXER_PARAMS}
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<uniform> params: Params;
@group(0) @binding(2) var<storage, read_write> scan: array<u32>;
@compute @workgroup_size(64) fn texer_count(@builtin(global_invocation_id) id: vec3u) {
  let y = id.x; if (y >= params.height) { return; }
  let row = y * params.width; var count = 0u;
  for (var x = 0u; x < params.width; x++) { if ((source[row + x] & 0x00ffffffu) != 0u) { count++; } }
  scan[y] = count;
}
`;
/** Running total per row, the number of stamps, and the scatter's dispatch size. */
export const REMASTERED_TEXER_PREFIX_WGSL = /* wgsl */ `${TEXER_PARAMS}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> scan: array<u32>;
@group(0) @binding(2) var<storage, read_write> scatter_groups: array<u32>;
@compute @workgroup_size(1) fn texer_prefix() {
  var running = 0u;
  for (var y = 0u; y < params.height; y++) { scan[params.height + y] = running; running += scan[y]; }
  let count = min(params.limit, running);
  let groups = (count * params.bitmapWidth * params.bitmapHeight + 255u) / 256u;
  let across = min(groups, 32768u);
  var down = 0u; if (across != 0u) { down = (groups + across - 1u) / across; }
  scan[2u * params.height] = count; scan[2u * params.height + 1u] = across * 256u;
  scatter_groups[0] = across; scatter_groups[1] = down; scatter_groups[2] = 1u;
}
`;
/** The first \`limit\` non-black pixels in scan order. */
export const REMASTERED_TEXER_LIST_WGSL = /* wgsl */ `${TEXER_PARAMS}
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<uniform> params: Params;
@group(0) @binding(2) var<storage, read> scan: array<u32>;
@group(0) @binding(3) var<storage, read_write> stamps: array<u32>;
@compute @workgroup_size(64) fn texer_list(@builtin(global_invocation_id) id: vec3u) {
  let y = id.x; if (y >= params.height) { return; }
  var rank = scan[params.height + y]; if (rank >= params.limit) { return; }
  let row = y * params.width;
  for (var x = 0u; x < params.width; x++) {
    if ((source[row + x] & 0x00ffffffu) == 0u) { continue; }
    if (rank >= params.limit) { break; }
    stamps[rank] = row + x; rank++;
  }
}
`;
/** One texel of one stamp: add its channels to the sums and count the touch. */
export const REMASTERED_TEXER_SCATTER_WGSL = /* wgsl */ `${TEXER_PARAMS}
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<uniform> params: Params;
@group(0) @binding(2) var<storage, read> scan: array<u32>;
@group(0) @binding(3) var<storage, read> stamps: array<u32>;
@group(0) @binding(4) var<storage, read> bitmap: array<u32>;
@group(0) @binding(5) var<storage, read_write> sums: array<atomic<u32>>;
${FILTER_WGSL}
@compute @workgroup_size(256) fn texer_scatter(@builtin(global_invocation_id) id: vec3u) {
  let linear = id.y * scan[2u * params.height + 1u] + id.x;
  let texels = params.bitmapWidth * params.bitmapHeight;
  let stamp = linear / texels; if (stamp >= scan[2u * params.height]) { return; }
  let texel = linear % texels; let centre = stamps[stamp];
  let x = i32(centre % params.width) - i32(params.bitmapWidth / 2u) + i32(texel % params.bitmapWidth);
  let y = i32(centre / params.width) - i32(params.bitmapHeight / 2u) + i32(texel / params.bitmapWidth);
  if (x < 0 || y < 0 || x >= i32(params.width) || y >= i32(params.height)) { return; }
  var value = bitmap[texel];
  if (params.colorize != 0u) { value = filter_pixel(value, source[centre] & 0x00ffffffu); }
  let base = (u32(y) * params.width + u32(x)) * 4u;
  atomicAdd(&sums[base + 3u], 1u);
  if ((value & 255u) != 0u) { atomicAdd(&sums[base], value & 255u); }
  if (((value >> 8u) & 255u) != 0u) { atomicAdd(&sums[base + 1u], (value >> 8u) & 255u); }
  if (((value >> 16u) & 255u) != 0u) { atomicAdd(&sums[base + 2u], (value >> 16u) & 255u); }
}
`;
/** The frame (or black) plus the sums, each channel cut at 255; an untouched pixel keeps its word. Empties the sums. */
export const REMASTERED_TEXER_COMPOSITE_WGSL = /* wgsl */ `${TEXER_PARAMS}
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<uniform> params: Params;
@group(0) @binding(3) var<storage, read_write> sums: array<atomic<u32>>;
@compute @workgroup_size(256) fn texer_composite(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= params.pixels) { return; }
  var pixel = source[i]; if (params.addToInput == 0u) { pixel = 0u; }
  if (atomicExchange(&sums[i * 4u + 3u], 0u) != 0u) {
    let low = min(255u, (pixel & 255u) + atomicExchange(&sums[i * 4u], 0u));
    let middle = min(255u, ((pixel >> 8u) & 255u) + atomicExchange(&sums[i * 4u + 1u], 0u));
    let high = min(255u, ((pixel >> 16u) & 255u) + atomicExchange(&sums[i * 4u + 2u], 0u));
    pixel = low | (middle << 8u) | (high << 16u);
  }
  destination[i] = pixel;
}
`;
/** The five Texer kernels on the CPU. */
export function renderRemasteredTexerCpu(source: Uint32Array, width: number, height: number, bitmap: AvsBitmap, config: Pick<AvsTexerConfig, 'particles' | 'colorize' | 'addToInput'>): Uint32Array {
  const pixels = width * height, limit = remasteredTexerLimit(config, pixels), texels = bitmapWords(bitmap);
  const stamps: number[] = [];
  for (let i = 0; i < pixels && stamps.length < limit; i++) if ((source[i]! & 0x00ffffff) !== 0) stamps.push(i);
  const sums = new Uint32Array(pixels * 4);
  for (const centre of stamps) for (let texel = 0; texel < texels.length; texel++) {
    const x = (centre % width) - Math.trunc(bitmap.width / 2) + (texel % bitmap.width);
    const y = Math.trunc(centre / width) - Math.trunc(bitmap.height / 2) + Math.trunc(texel / bitmap.width);
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    let value = texels[texel]!;
    if (config.colorize) value = filterPixel(value, source[centre]! & 0x00ffffff);
    const base = (y * width + x) * 4;
    sums[base + 3]!++; sums[base]! += value & 255; sums[base + 1]! += (value >>> 8) & 255; sums[base + 2]! += (value >>> 16) & 255;
  }
  const out = new Uint32Array(pixels);
  for (let i = 0; i < pixels; i++) {
    let pixel = config.addToInput ? source[i]! : 0;
    if (sums[i * 4 + 3] !== 0) {
      pixel = Math.min(255, (pixel & 255) + sums[i * 4]!) | (Math.min(255, ((pixel >>> 8) & 255) + sums[i * 4 + 1]!) << 8)
        | (Math.min(255, ((pixel >>> 16) & 255) + sums[i * 4 + 2]!) << 16);
    }
    out[i] = pixel >>> 0;
  }
  return out;
}

export class RemasteredTexerGpuPass implements PackedAvsGpuPass {
  readonly capability = CAPABILITY('remastered-texer', 'The first N non-black pixels are found on the GPU in scan order; their stamps are summed per channel and added to the frame.');
  private readonly count: GPUComputePipeline; private readonly prefix: GPUComputePipeline; private readonly list: GPUComputePipeline;
  private readonly scatter: GPUComputePipeline; private readonly composite: GPUComputePipeline;
  private readonly params: GPUBuffer; private readonly scan: GPUBuffer; private readonly dispatch: GPUBuffer;
  private readonly stamps: GPUBuffer; private readonly bitmap: GPUBuffer; private readonly sums: GPUBuffer;
  private readonly prefixGroup: GPUBindGroup;
  private readonly sourceGroups = new WeakMap<GPUBuffer, { count: GPUBindGroup; list: GPUBindGroup; scatter: GPUBindGroup; targets: WeakMap<GPUBuffer, GPUBindGroup> }>();
  private destroyed = false;
  constructor(device: GPUDevice, config: AvsTexerConfig, bitmap: AvsBitmap, private readonly width: number, private readonly height: number) {
    const pixels = width * height, limit = remasteredTexerLimit(config, pixels), texels = bitmapWords(bitmap);
    if (limit * texels.length >= 0x7fff0000) throw new RangeError('Texer stamp count times bitmap size exceeds the resident range');
    if (pixels * 16 > Number(device.limits.maxStorageBufferBindingSize)) throw new RangeError('Texer sums exceed the storage binding limit');
    const label = 'REMASTERED Texer';
    this.count = pipelineOf(device, label + ' count', REMASTERED_TEXER_COUNT_WGSL, 'texer_count');
    this.prefix = pipelineOf(device, label + ' prefix', REMASTERED_TEXER_PREFIX_WGSL, 'texer_prefix');
    this.list = pipelineOf(device, label + ' list', REMASTERED_TEXER_LIST_WGSL, 'texer_list');
    this.scatter = pipelineOf(device, label + ' scatter', REMASTERED_TEXER_SCATTER_WGSL, 'texer_scatter');
    this.composite = pipelineOf(device, label + ' composite', REMASTERED_TEXER_COMPOSITE_WGSL, 'texer_composite');
    this.params = device.createBuffer({ label: label + ' parameters', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.params, 0, Uint32Array.of(width, height, pixels, limit, bitmap.width, bitmap.height, config.colorize ? 1 : 0, config.addToInput ? 1 : 0));
    this.scan = storage(device, label + ' rows', height * 2 + 2);
    this.dispatch = storage(device, label + ' dispatch', 3, GPUBufferUsage.INDIRECT);
    this.stamps = storage(device, label + ' stamps', limit);
    this.bitmap = storage(device, label + ' bitmap', texels.length);
    device.queue.writeBuffer(this.bitmap, 0, texels);
    this.sums = storage(device, label + ' sums', pixels * 4);
    this.prefixGroup = device.createBindGroup({ label: label + ' prefix', layout: this.prefix.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.params } }, { binding: 1, resource: { buffer: this.scan } }, { binding: 2, resource: { buffer: this.dispatch } }] });
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('REMASTERED Texer pass is destroyed');
    const { device, encoder, source, target } = context;
    let groups = this.sourceGroups.get(source);
    if (!groups) {
      const bind = (pipeline: GPUComputePipeline, buffers: readonly GPUBuffer[]) => device.createBindGroup({ label: 'REMASTERED Texer', layout: pipeline.getBindGroupLayout(0),
        entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
      groups = { count: bind(this.count, [source, this.params, this.scan]), list: bind(this.list, [source, this.params, this.scan, this.stamps]),
        scatter: bind(this.scatter, [source, this.params, this.scan, this.stamps, this.bitmap, this.sums]), targets: new WeakMap() };
      this.sourceGroups.set(source, groups);
    }
    let composite = groups.targets.get(target);
    if (!composite) {
      composite = device.createBindGroup({ label: 'REMASTERED Texer composite', layout: this.composite.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: source } }, { binding: 1, resource: { buffer: target } }, { binding: 2, resource: { buffer: this.params } }, { binding: 3, resource: { buffer: this.sums } }] });
      groups.targets.set(target, composite);
    }
    const run = (label: string, pipeline: GPUComputePipeline, group: GPUBindGroup, workgroups: number | null) => {
      const pass = encoder.beginComputePass({ label });
      pass.setPipeline(pipeline); pass.setBindGroup(0, group);
      if (workgroups === null) pass.dispatchWorkgroupsIndirect(this.dispatch, 0); else pass.dispatchWorkgroups(workgroups);
      pass.end();
    };
    const rows = Math.ceil(this.height / 64);
    run('REMASTERED Texer count', this.count, groups.count, rows);
    run('REMASTERED Texer prefix', this.prefix, this.prefixGroup, 1);
    run('REMASTERED Texer list', this.list, groups.list, rows);
    run('REMASTERED Texer scatter', this.scatter, groups.scatter, null);
    run('REMASTERED Texer composite', this.composite, composite, Math.ceil(this.width * this.height / 256));
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const buffer of [this.params, this.scan, this.dispatch, this.stamps, this.bitmap, this.sums]) buffer.destroy();
  }
}

// ---------------------------------------------------------------- Texer II

export const REMASTERED_TEXER2_COMMAND_WORDS = 10;
const FLAG_SCALED = 1, FLAG_FLIP_X = 2, FLAG_FLIP_Y = 4, FLAG_FILTER = 8;
/** Tile entries a frame may hold before the tiles are made larger. */
const TILE_ENTRY_LIMIT = 1 << 22;

/**
 * One frame's sprites in draw order (ten words each: left, top, right, bottom,
 * texture start x and y, step x and y, colour, flags) and their tile lists:
 * \`tileCount + 1\` running totals, then the sprite indices of every tile, in order.
 */
export class RemasteredTexer2Frame {
  commands = new Int32Array(REMASTERED_TEXER2_COMMAND_WORDS * 256);
  count = 0;
  tiles = new Uint32Array(4096);
  tileWords = 0; tileShift = 5; tilesX = 1; tileCount = 1;
  blendMode = 0; alpha = 0;
  private cursor = new Uint32Array(1);
  constructor(readonly width: number, readonly height: number) {}
  reset(): void { this.count = 0; }
  /** The texture walk is read modulo 2^32 by the classic sampler; the low 32 bits cross to the GPU. */
  add(sprite: AvsTexer2Sprite, color: number, flipX: boolean, flipY: boolean, filter: boolean): void {
    const { left, top, right, bottom, startX, startY, stepX, stepY } = sprite;
    if (![left, top, right, bottom, startX, startY, stepX, stepY].every(value => Number.isFinite(value) && Math.abs(value) < 2 ** 40)) throw new RangeError('Texer II sprite geometry is outside the resident range');
    if (this.commands.length < (this.count + 1) * REMASTERED_TEXER2_COMMAND_WORDS) {
      const grown = new Int32Array(this.commands.length * 2); grown.set(this.commands); this.commands = grown;
    }
    this.commands.set([left, top, right, bottom, startX | 0, startY | 0, stepX | 0, stepY | 0, color & 0x00ffffff,
      (sprite.scaled ? FLAG_SCALED : 0) | (flipX ? FLAG_FLIP_X : 0) | (flipY ? FLAG_FLIP_Y : 0) | (filter ? FLAG_FILTER : 0)], this.count * REMASTERED_TEXER2_COMMAND_WORDS);
    this.count++;
  }
  /** Bin the sprites into tiles, keeping their order within each tile. */
  bin(): void {
    const { commands, count, width, height } = this, W = REMASTERED_TEXER2_COMMAND_WORDS;
    let shift = 5, entries = 0;
    for (;; shift++) {
      entries = 0;
      for (let c = 0; c < count * W; c += W) entries += ((commands[c + 2]! >> shift) - (commands[c]! >> shift) + 1) * ((commands[c + 3]! >> shift) - (commands[c + 1]! >> shift) + 1);
      if (entries <= TILE_ENTRY_LIMIT || ((width - 1) >> shift) + ((height - 1) >> shift) === 0) break;
    }
    const tilesX = ((width - 1) >> shift) + 1, tileCount = tilesX * (((height - 1) >> shift) + 1), words = tileCount + 1 + entries;
    if (this.tiles.length < words) this.tiles = new Uint32Array(Math.max(words, this.tiles.length * 2));
    if (this.cursor.length < tileCount) this.cursor = new Uint32Array(tileCount);
    const tiles = this.tiles, cursor = this.cursor;
    tiles.fill(0, 0, tileCount + 1);
    const each = (c: number, visit: (tile: number) => void) => {
      const x0 = commands[c]! >> shift, x1 = commands[c + 2]! >> shift, y1 = commands[c + 3]! >> shift;
      for (let y = commands[c + 1]! >> shift; y <= y1; y++) for (let x = x0; x <= x1; x++) visit(y * tilesX + x);
    };
    for (let c = 0; c < count * W; c += W) each(c, tile => { tiles[tile + 1]!++; });
    for (let tile = 0; tile < tileCount; tile++) { cursor[tile] = tiles[tile]!; tiles[tile + 1]! += tiles[tile]!; }
    for (let index = 0; index < count; index++) each(index * W, tile => { tiles[tileCount + 1 + cursor[tile]!++] = index; });
    this.tileShift = shift; this.tilesX = tilesX; this.tileCount = tileCount; this.tileWords = words;
  }
}

/** Run one classic Texer II call and collect its sprites. At preinit the line state is the default one. */
export function buildRemasteredTexer2Frame(frame: RemasteredTexer2Frame, state: AvsTexer2State, config: AvsTexer2Config, bitmap: AvsBitmap,
  audio: AvsAudioFrame, beat: boolean, preinit: boolean, line: Pick<AvsLineRenderState, 'blendMode' | 'adjustableAlpha'>): void {
  frame.reset();
  state.run(config, bitmap.width, bitmap.height, audio, beat, preinit, frame.width, frame.height, (x, y, sizeX, sizeY, color, flipX, flipY) => {
    const sprite = resolveAvsTexer2Sprite(config.resize, bitmap.width, bitmap.height, frame.width, frame.height, x, y, sizeX, sizeY);
    // The scaled loop always filters by the colour (white without colorize); the unscaled one only with colorize.
    if (sprite) frame.add(sprite, color, flipX, flipY, config.resize || config.colorize);
  });
  frame.blendMode = line.blendMode; frame.alpha = Math.max(0, Math.min(255, line.adjustableAlpha));
  frame.bin();
}

export const REMASTERED_TEXER2_WGSL = /* wgsl */ `
struct Params { width: u32, height: u32, pixels: u32, tileShift: u32, tilesX: u32, tileCount: u32, blend: u32, alpha: u32, bitmapWidth: i32, bitmapHeight: i32, pad0: u32, pad1: u32 };
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<uniform> params: Params;
@group(0) @binding(3) var<storage, read> bitmap: array<u32>;
@group(0) @binding(4) var<storage, read> commands: array<i32>;
@group(0) @binding(5) var<storage, read> tiles: array<u32>;
${FILTER_WGSL}
fn texel(x: i32, y: i32) -> u32 { return bitmap[u32(y * params.bitmapWidth + x)]; }
fn sample_plain(x: i32, y: i32, flipX: bool, flipY: bool) -> u32 {
  let sx = select(x, params.bitmapWidth - x - 1, flipX); let sy = select(y, params.bitmapHeight - y - 1, flipY);
  return texel(clamp(sx, 0, params.bitmapWidth - 1), clamp(sy, 0, params.bitmapHeight - 1));
}
fn mix_byte(a: u32, b: u32, c: u32, d: u32, dx: u32, dy: u32) -> u32 {
  let upper = (((a & 255u) * (255u - dx)) >> 8u) + (((b & 255u) * dx) >> 8u);
  let lower = (((c & 255u) * (255u - dx)) >> 8u) + (((d & 255u) * dx) >> 8u);
  return (((upper * (255u - dy)) >> 8u) + ((lower * dy) >> 8u)) & 255u;
}
fn sample_bilinear(fx: i32, fy: i32, flipX: bool, flipY: bool) -> u32 {
  let bw = params.bitmapWidth; let bh = params.bitmapHeight;
  let x = clamp(fx >> 16u, 0, max(0, bw - 2)); let y = clamp(fy >> 16u, 0, max(0, bh - 2));
  let dx = (bitcast<u32>(fx) >> 8u) & 255u; let dy = (bitcast<u32>(fy) >> 8u) & 255u;
  let x1 = min(x + 1, bw - 1); let y1 = min(y + 1, bh - 1);
  let sx0 = select(x, bw - x - 1, flipX); let sx1 = select(x1, bw - x1 - 1, flipX);
  let sy0 = select(y, bh - y - 1, flipY); let sy1 = select(y1, bh - y1 - 1, flipY);
  let a = texel(sx0, sy0); let b = texel(sx1, sy0); let c = texel(sx0, sy1); let d = texel(sx1, sy1);
  return mix_byte(a, b, c, d, dx, dy) | (mix_byte(a >> 8u, b >> 8u, c >> 8u, d >> 8u, dx, dy) << 8u) | (mix_byte(a >> 16u, b >> 16u, c >> 16u, d >> 16u, dx, dy) << 16u);
}
fn blend_channel(s: u32, d: u32) -> u32 {
  switch (params.blend) {
    case 1u { return min(255u, s + d); }
    case 2u { return max(s, d); }
    case 4u { return d - min(s, d); }
    case 5u { return s - min(s, d); }
    case 6u { return (s * d) >> 8u; }
    case 7u { return (((s * params.alpha) >> 8u) + ((d * (256u - params.alpha)) >> 8u)) & 255u; }
    case 9u { return min(s, d); }
    default { return s; }
  }
}
fn blend_pixel(s: u32, d: u32) -> u32 {
  if (params.blend == 3u) { return ((s >> 1u) & 0x007f7f7fu) + ((d >> 1u) & 0x007f7f7fu); }
  if (params.blend == 8u) { return s ^ d; }
  return blend_channel(s & 255u, d & 255u) | (blend_channel((s >> 8u) & 255u, (d >> 8u) & 255u) << 8u) | (blend_channel((s >> 16u) & 255u, (d >> 16u) & 255u) << 16u);
}
@compute @workgroup_size(256) fn texer2_main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= params.pixels) { return; }
  let x = i32(i % params.width); let y = i32(i / params.width);
  var pixel = source[i];
  let tile = (u32(y) >> params.tileShift) * params.tilesX + (u32(x) >> params.tileShift);
  let last = tiles[tile + 1u];
  for (var entry = tiles[tile]; entry < last; entry++) {
    let c = tiles[params.tileCount + 1u + entry] * ${REMASTERED_TEXER2_COMMAND_WORDS}u;
    let left = commands[c]; let top = commands[c + 1u];
    if (x < left || y < top || x > commands[c + 2u] || y > commands[c + 3u]) { continue; }
    let flags = bitcast<u32>(commands[c + 9u]);
    let flipX = (flags & ${FLAG_FLIP_X}u) != 0u; let flipY = (flags & ${FLAG_FLIP_Y}u) != 0u;
    // The classic walk adds the step once per pixel; its sampler reads the sum modulo 2^32.
    let fx = bitcast<i32>(bitcast<u32>(commands[c + 4u]) + u32(x - left) * bitcast<u32>(commands[c + 6u]));
    let fy = bitcast<i32>(bitcast<u32>(commands[c + 5u]) + u32(y - top) * bitcast<u32>(commands[c + 7u]));
    var sprite = 0u;
    if ((flags & ${FLAG_SCALED}u) != 0u) { sprite = sample_bilinear(fx, fy, flipX, flipY); } else { sprite = sample_plain(fx, fy, flipX, flipY); }
    if ((flags & ${FLAG_FILTER}u) != 0u) { sprite = filter_pixel(sprite, bitcast<u32>(commands[c + 8u])); }
    if (params.blend == 0u) { pixel = sprite; } else { pixel = blend_pixel(sprite, pixel & 0x00ffffffu); }
  }
  destination[i] = pixel;
}
`;
/** REMASTERED_TEXER2_WGSL on the CPU. */
export function renderRemasteredTexer2Cpu(source: Uint32Array, bitmap: AvsBitmap, frame: RemasteredTexer2Frame): Uint32Array {
  const { width, height, commands, tiles, tileShift, tilesX, tileCount, blendMode, alpha } = frame, texels = bitmapWords(bitmap), bw = bitmap.width, bh = bitmap.height;
  const clamp = (value: number, low: number, high: number) => value < low ? low : value > high ? high : value;
  const texel = (x: number, y: number) => texels[y * bw + x]!;
  const mixByte = (a: number, b: number, c: number, d: number, dx: number, dy: number) => {
    const upper = (((a & 255) * (255 - dx)) >>> 8) + (((b & 255) * dx) >>> 8), lower = (((c & 255) * (255 - dx)) >>> 8) + (((d & 255) * dx) >>> 8);
    return (((upper * (255 - dy)) >>> 8) + ((lower * dy) >>> 8)) & 255;
  };
  const channel = (s: number, d: number): number => {
    switch (blendMode) {
      case 1: return Math.min(255, s + d);
      case 2: return Math.max(s, d);
      case 4: return d - Math.min(s, d);
      case 5: return s - Math.min(s, d);
      case 6: return (s * d) >>> 8;
      case 7: return (((s * alpha) >>> 8) + ((d * (256 - alpha)) >>> 8)) & 255;
      case 9: return Math.min(s, d);
      default: return s;
    }
  };
  const blend = (s: number, d: number): number => blendMode === 3 ? ((s >>> 1) & 0x007f7f7f) + ((d >>> 1) & 0x007f7f7f) : blendMode === 8 ? s ^ d
    : channel(s & 255, d & 255) | (channel((s >>> 8) & 255, (d >>> 8) & 255) << 8) | (channel((s >>> 16) & 255, (d >>> 16) & 255) << 16);
  const out = new Uint32Array(source.length);
  for (let i = 0; i < width * height; i++) {
    const x = i % width, y = Math.trunc(i / width);
    let pixel = source[i]!;
    const tile = (y >> tileShift) * tilesX + (x >> tileShift);
    for (let entry = tiles[tile]!; entry < tiles[tile + 1]!; entry++) {
      const c = tiles[tileCount + 1 + entry]! * REMASTERED_TEXER2_COMMAND_WORDS;
      const left = commands[c]!, top = commands[c + 1]!;
      if (x < left || y < top || x > commands[c + 2]! || y > commands[c + 3]!) continue;
      const flags = commands[c + 9]!, flipX = (flags & FLAG_FLIP_X) !== 0, flipY = (flags & FLAG_FLIP_Y) !== 0;
      const fx = (commands[c + 4]! + Math.imul(x - left, commands[c + 6]!)) | 0, fy = (commands[c + 5]! + Math.imul(y - top, commands[c + 7]!)) | 0;
      let sprite: number;
      if (flags & FLAG_SCALED) {
        const sx = clamp(fx >> 16, 0, Math.max(0, bw - 2)), sy = clamp(fy >> 16, 0, Math.max(0, bh - 2));
        const dx = (fx >>> 8) & 255, dy = (fy >>> 8) & 255, x1 = Math.min(sx + 1, bw - 1), y1 = Math.min(sy + 1, bh - 1);
        const sx0 = flipX ? bw - sx - 1 : sx, sx1 = flipX ? bw - x1 - 1 : x1, sy0 = flipY ? bh - sy - 1 : sy, sy1 = flipY ? bh - y1 - 1 : y1;
        const a = texel(sx0, sy0), b = texel(sx1, sy0), cc = texel(sx0, sy1), d = texel(sx1, sy1);
        sprite = mixByte(a, b, cc, d, dx, dy) | (mixByte(a >>> 8, b >>> 8, cc >>> 8, d >>> 8, dx, dy) << 8) | (mixByte(a >>> 16, b >>> 16, cc >>> 16, d >>> 16, dx, dy) << 16);
      } else {
        const sx = flipX ? bw - fx - 1 : fx, sy = flipY ? bh - fy - 1 : fy;
        sprite = texel(clamp(sx, 0, bw - 1), clamp(sy, 0, bh - 1));
      }
      if (flags & FLAG_FILTER) sprite = filterPixel(sprite, commands[c + 8]!);
      pixel = blendMode === 0 ? sprite : blend(sprite, pixel & 0x00ffffff);
    }
    out[i] = pixel >>> 0;
  }
  return out;
}

export class RemasteredTexer2GpuPass implements PackedAvsGpuPass {
  readonly capability = CAPABILITY('remastered-texer-ii', 'Classic scripts yield the sprites in draw order on the CPU; each pixel walks its tile\'s sprites in that order with the classic sampling and blends.');
  private readonly pipeline: GPUComputePipeline;
  private readonly params: GPUBuffer; private readonly bitmapBuffer: GPUBuffer;
  private commands: GPUBuffer; private tiles: GPUBuffer;
  private readonly values = new Uint32Array(12);
  private readonly frame: RemasteredTexer2Frame;
  private groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();
  private destroyed = false;
  constructor(private readonly device: GPUDevice, private readonly config: AvsTexer2Config, private readonly state: AvsTexer2State,
    private readonly bitmap: AvsBitmap, private readonly width: number, private readonly height: number) {
    const texels = bitmapWords(bitmap);
    this.pipeline = pipelineOf(device, 'REMASTERED Texer II', REMASTERED_TEXER2_WGSL, 'texer2_main');
    this.params = device.createBuffer({ label: 'REMASTERED Texer II parameters', size: this.values.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.bitmapBuffer = storage(device, 'REMASTERED Texer II bitmap', texels.length);
    device.queue.writeBuffer(this.bitmapBuffer, 0, texels);
    this.frame = new RemasteredTexer2Frame(width, height);
    this.commands = storage(device, 'REMASTERED Texer II sprites', this.frame.commands.length);
    this.tiles = storage(device, 'REMASTERED Texer II tiles', this.frame.tiles.length);
  }
  /** \`audio.beat\` is the beat this component sees. The classic preinit call draws too, with the default line state. */
  update(audio: AvsAudioFrame, line: Pick<AvsLineRenderState, 'blendMode' | 'adjustableAlpha'>, preinit = false): void {
    if (this.destroyed) throw new Error('REMASTERED Texer II pass is destroyed');
    const frame = this.frame;
    buildRemasteredTexer2Frame(frame, this.state, this.config, this.bitmap, audio, audio.beat, preinit, line);
    if (frame.count === 0) return;
    if (this.commands.size < frame.count * REMASTERED_TEXER2_COMMAND_WORDS * 4) {
      this.commands.destroy(); this.commands = storage(this.device, 'REMASTERED Texer II sprites', frame.commands.length); this.groups = new WeakMap();
    }
    if (this.tiles.size < frame.tileWords * 4) {
      this.tiles.destroy(); this.tiles = storage(this.device, 'REMASTERED Texer II tiles', frame.tiles.length); this.groups = new WeakMap();
    }
    this.device.queue.writeBuffer(this.commands, 0, frame.commands, 0, frame.count * REMASTERED_TEXER2_COMMAND_WORDS);
    this.device.queue.writeBuffer(this.tiles, 0, frame.tiles, 0, frame.tileWords);
    this.values.set([this.width, this.height, this.width * this.height, frame.tileShift, frame.tilesX, frame.tileCount, frame.blendMode, frame.alpha, this.bitmap.width, this.bitmap.height, 0, 0]);
    this.device.queue.writeBuffer(this.params, 0, this.values);
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('REMASTERED Texer II pass is destroyed');
    // The classic handler draws in place; a frame without sprites leaves the frame as it is.
    if (this.frame.count === 0) { context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, this.width * this.height * 4); return; }
    let targets = this.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); this.groups.set(context.source, targets); }
    let group = targets.get(context.target);
    if (!group) {
      group = context.device.createBindGroup({ label: 'REMASTERED Texer II buffers', layout: this.pipeline.getBindGroupLayout(0),
        entries: [context.source, context.target, this.params, this.bitmapBuffer, this.commands, this.tiles].map((buffer, binding) => ({ binding, resource: { buffer } })) });
      targets.set(context.target, group);
    }
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED Texer II' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.width * this.height / 256)); pass.end();
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const buffer of [this.params, this.bitmapBuffer, this.commands, this.tiles]) buffer.destroy();
  }
}
