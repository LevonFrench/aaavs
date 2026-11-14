import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import type { AvsComponent } from './types.ts';
import { decodeRemasteredGrain, remasteredGrainThreshold, type RemasteredGrainConfig } from './remastered-grain.ts';

/**
 * Trans / Grain (ID 24, r_grain.cpp) with per-frame random. The classic
 * handler keeps one xorshift32 generator per component and frame size. It is
 * seeded by the component path, runs twice per pixel to fill the static
 * table, and then, every frame, runs twice for each non-black pixel in scan
 * order: the first number is the gate, the second the scale.
 *
 * The generator's state stays on the GPU. xorshift32 is linear over the bits
 * of its state, so n steps are one 32x32 bit matrix, and the matrices for 1,
 * 2, 4, ... steps jump the state ahead by any count. Each frame one pass
 * counts the non-black pixels of every row, one jumps the state to the start
 * of every row and past the frame, and one walks each row drawing its pixels'
 * numbers in order.
 */

const CAPABILITY = { id: 'remastered-random-grain', backend: 'webgpu' as const, lane: 'exact' as const, byteExact: true,
  reason: 'The classic generator state lives on the GPU; rows are entered by jump-ahead and walked in pixel order.' };

function hashPath(path: string): number { let hash = 0x811c9dc5; for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193); return hash >>> 0; }
function xorshift32(value: number): number { let state = value || 0x6d2b79f5; state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0; }

/** The generator's state after the classic handler has filled its static table for this path and frame size. */
export function remasteredRandomGrainSeed(path: string, width: number, height: number): number {
  let state = hashPath(path);
  for (let draws = width * height * 2; draws > 0; draws--) state = xorshift32(state);
  return state;
}

const JUMP_LEVELS = 24;
let jumpTable: Uint32Array<ArrayBuffer> | undefined;
/** Level j, column b: the state 2^j steps after the state with only bit b set. 24 levels cover twice four million pixels. */
export function remasteredRandomGrainJumps(): Uint32Array<ArrayBuffer> {
  if (jumpTable) return jumpTable;
  const table = new Uint32Array(JUMP_LEVELS * 32);
  for (let bit = 0; bit < 32; bit++) table[bit] = xorshift32((1 << bit) >>> 0);
  for (let level = 1; level < JUMP_LEVELS; level++) for (let bit = 0; bit < 32; bit++) {
    table[level * 32 + bit] = applyJump(table, level - 1, table[(level - 1) * 32 + bit]!);
  }
  return jumpTable = table;
}
function applyJump(table: Uint32Array, level: number, state: number): number {
  let result = 0;
  for (let bit = 0; bit < 32; bit++) if ((state >>> bit) & 1) result ^= table[level * 32 + bit]!;
  return result >>> 0;
}
/** The state \`steps\` draws after \`state\` (which is never zero). */
export function remasteredRandomGrainJump(state: number, steps: number): number {
  const table = remasteredRandomGrainJumps();
  for (let level = 0; steps !== 0; level++, steps = Math.floor(steps / 2)) if (steps % 2) state = applyJump(table, level, state);
  return state;
}

const PARAMS = /* wgsl */ `
struct Params { width: u32, height: u32, threshold: i32, mode: u32 };
`;
/** Row y: how many pixels are not zero. The classic test is on the whole word. */
export const REMASTERED_RANDOM_GRAIN_COUNT_WGSL = /* wgsl */ `${PARAMS}
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<uniform> params: Params;
@group(0) @binding(2) var<storage, read_write> rows: array<u32>;
@compute @workgroup_size(64) fn grain_count(@builtin(global_invocation_id) id: vec3u) {
  let y = id.x; if (y >= params.height) { return; }
  let row = y * params.width; var count = 0u;
  for (var x = 0u; x < params.width; x++) { if (source[row + x] != 0u) { count++; } }
  rows[y] = count;
}
`;
/** The generator's state at the start of every row, and after the frame. Word 0 of \`generator\` is the state; the jump table follows. */
export const REMASTERED_RANDOM_GRAIN_JUMP_WGSL = /* wgsl */ `${PARAMS}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> rows: array<u32>;
@group(0) @binding(2) var<storage, read_write> generator: array<u32>;
fn jump(start: u32, count: u32) -> u32 {
  var state = start; var steps = count; var level = 0u;
  while (steps != 0u) {
    if ((steps & 1u) != 0u) {
      var next = 0u;
      for (var bit = 0u; bit < 32u; bit++) { if (((state >> bit) & 1u) != 0u) { next ^= generator[1u + level * 32u + bit]; } }
      state = next;
    }
    steps = steps >> 1u; level++;
  }
  return state;
}
@compute @workgroup_size(1) fn grain_jump() {
  var state = generator[0];
  for (var y = 0u; y < params.height; y++) { rows[params.height + y] = state; state = jump(state, rows[y] * 2u); }
  generator[0] = state;
}
`;
/** One row, in pixel order: two draws per non-zero pixel, gate then scale. */
export const REMASTERED_RANDOM_GRAIN_ROWS_WGSL = /* wgsl */ `${PARAMS}
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<uniform> params: Params;
@group(0) @binding(3) var<storage, read> rows: array<u32>;
fn draw(state: u32) -> u32 { var s = state; s ^= s << 13u; s ^= s >> 17u; s ^= s << 5u; return s; }
@compute @workgroup_size(64) fn grain_rows(@builtin(global_invocation_id) id: vec3u) {
  let y = id.x; if (y >= params.height) { return; }
  var state = rows[params.height + y];
  let row = y * params.width;
  for (var x = 0u; x < params.width; x++) {
    let pixel = source[row + x];
    if (pixel == 0u) { destination[row + x] = 0u; continue; }
    state = draw(state); let gate = i32(state & 255u);
    state = draw(state); let scale = state & 255u;
    let channels = vec3u(pixel & 255u, (pixel >> 8u) & 255u, (pixel >> 16u) & 255u);
    var grain = vec3u(0u);
    if (gate < params.threshold) { grain = (channels * scale) >> vec3u(8u); }
    if (params.mode == 1u) { grain = min(vec3u(255u), grain + channels); }
    else if (params.mode == 2u) { grain = (grain >> vec3u(1u)) + (channels >> vec3u(1u)); }
    destination[row + x] = grain.x | (grain.y << 8u) | (grain.z << 16u);
  }
}
`;

/** The three kernels on the CPU, with the generator state they keep between frames. */
export class RemasteredRandomGrainCpu {
  private state: number;
  constructor(readonly config: RemasteredGrainConfig, path: string, readonly width: number, readonly height: number) {
    this.state = remasteredRandomGrainSeed(path, width, height);
  }
  render(source: Uint32Array): Uint32Array {
    const { width, height, config } = this, threshold = remasteredGrainThreshold(config), mode = config.additive ? 1 : config.average ? 2 : 0;
    const out = new Uint32Array(source.length), starts = new Uint32Array(height);
    let state = this.state;
    for (let y = 0; y < height; y++) {
      let count = 0;
      for (let x = 0; x < width; x++) if (source[y * width + x] !== 0) count++;
      starts[y] = state; state = remasteredRandomGrainJump(state, count * 2);
    }
    this.state = state;
    for (let y = 0; y < height; y++) {
      let row = starts[y]!;
      for (let x = 0; x < width; x++) {
        const pixel = source[y * width + x]!;
        if (pixel === 0) continue;
        row = xorshift32(row); const gate = row & 255;
        row = xorshift32(row); const scale = row & 255;
        const channels = [pixel & 255, (pixel >>> 8) & 255, (pixel >>> 16) & 255];
        let grain = gate < threshold ? channels.map(value => (value * scale) >>> 8) : [0, 0, 0];
        if (mode === 1) grain = grain.map((value, index) => Math.min(255, value + channels[index]!));
        else if (mode === 2) grain = grain.map((value, index) => (value >>> 1) + (channels[index]! >>> 1));
        out[y * width + x] = (grain[0]! | (grain[1]! << 8) | (grain[2]! << 16)) >>> 0;
      }
    }
    return out;
  }
}

export class RemasteredRandomGrainGpuPass implements PackedAvsGpuPass {
  readonly capability = CAPABILITY;
  readonly config: RemasteredGrainConfig;
  private readonly count: GPUComputePipeline; private readonly jump: GPUComputePipeline; private readonly walk: GPUComputePipeline;
  private readonly params: GPUBuffer; private readonly rows: GPUBuffer; private readonly generator: GPUBuffer;
  private readonly jumpGroup: GPUBindGroup;
  private readonly groups = new WeakMap<GPUBuffer, { count: GPUBindGroup; targets: WeakMap<GPUBuffer, GPUBindGroup> }>();
  private destroyed = false;
  constructor(device: GPUDevice, readonly component: AvsComponent, private readonly width: number, private readonly height: number) {
    this.config = decodeRemasteredGrain(component);
    if (!this.config.enabled || this.config.staticGrain) throw new Error('Per-frame random Grain pass needs an enabled, non-static Grain');
    const make = (label: string, code: string, entryPoint: string) => device.createComputePipeline({ label, layout: 'auto', compute: { module: device.createShaderModule({ label, code }), entryPoint } });
    this.count = make('REMASTERED Grain count', REMASTERED_RANDOM_GRAIN_COUNT_WGSL, 'grain_count');
    this.jump = make('REMASTERED Grain jump', REMASTERED_RANDOM_GRAIN_JUMP_WGSL, 'grain_jump');
    this.walk = make('REMASTERED Grain rows', REMASTERED_RANDOM_GRAIN_ROWS_WGSL, 'grain_rows');
    this.params = device.createBuffer({ label: 'REMASTERED Grain parameters', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const packed = new ArrayBuffer(16), view = new DataView(packed);
    view.setUint32(0, width, true); view.setUint32(4, height, true);
    view.setInt32(8, Math.max(-0x80000000, Math.min(0x7fffffff, remasteredGrainThreshold(this.config))), true);
    view.setUint32(12, this.config.additive ? 1 : this.config.average ? 2 : 0, true);
    device.queue.writeBuffer(this.params, 0, packed);
    this.rows = device.createBuffer({ label: 'REMASTERED Grain rows', size: height * 8, usage: GPUBufferUsage.STORAGE });
    // The classic handler makes a fresh generator whenever the frame size changes, so a new pass starts from the seed.
    const jumps = remasteredRandomGrainJumps(), words = new Uint32Array(1 + jumps.length);
    words[0] = remasteredRandomGrainSeed(component.path, width, height); words.set(jumps, 1);
    this.generator = device.createBuffer({ label: 'REMASTERED Grain generator', size: words.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.generator, 0, words);
    this.jumpGroup = device.createBindGroup({ label: 'REMASTERED Grain jump', layout: this.jump.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.params } }, { binding: 1, resource: { buffer: this.rows } }, { binding: 2, resource: { buffer: this.generator } }] });
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('REMASTERED Grain pass is destroyed');
    const { device, encoder, source, target } = context;
    let groups = this.groups.get(source);
    if (!groups) {
      groups = { count: device.createBindGroup({ label: 'REMASTERED Grain count', layout: this.count.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: source } }, { binding: 1, resource: { buffer: this.params } }, { binding: 2, resource: { buffer: this.rows } }] }), targets: new WeakMap() };
      this.groups.set(source, groups);
    }
    let walk = groups.targets.get(target);
    if (!walk) {
      walk = device.createBindGroup({ label: 'REMASTERED Grain rows', layout: this.walk.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: source } }, { binding: 1, resource: { buffer: target } }, { binding: 2, resource: { buffer: this.params } }, { binding: 3, resource: { buffer: this.rows } }] });
      groups.targets.set(target, walk);
    }
    const run = (label: string, pipeline: GPUComputePipeline, group: GPUBindGroup, workgroups: number) => {
      const pass = encoder.beginComputePass({ label });
      pass.setPipeline(pipeline); pass.setBindGroup(0, group); pass.dispatchWorkgroups(workgroups); pass.end();
    };
    const rowGroups = Math.ceil(this.height / 64);
    run('REMASTERED Grain count', this.count, groups.count, rowGroups);
    run('REMASTERED Grain jump', this.jump, this.jumpGroup, 1);
    run('REMASTERED Grain rows', this.walk, walk, rowGroups);
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.params.destroy(); this.rows.destroy(); this.generator.destroy();
  }
}
