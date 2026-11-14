import { avsAudioSample } from '../audio.ts';
import { compileAvsEel } from '../eel/compiler.ts';
import type { AvsEelProgram } from '../eel/types.ts';
import { AvsEelVm, type AvsEelGlobalState } from '../eel/vm.ts';
import type { AvsFrameGraphCapability, AvsGpuPassContext, PackedAvsGpuPass } from '../gpu-frame-graph.ts';
import type { AvsDynamicMovementConfig } from './dynamic-movement.ts';
import type { AvsAudioFrame } from '../types.ts';

export const AVS_GPU_DYNAMIC_MOVEMENT_CAPABILITY: AvsFrameGraphCapability = {
  id: 'dynamic-movement-cpu-map-gpu-resample', backend: 'webgpu', lane: '120', byteExact: true,
  reason: 'CPU preserves EEL/grid state and uploads an exact packed map; WebGPU performs packed-u32 sampling and alpha blend.',
};

export interface AvsDynamicMovementGpuMap {
  readonly packed: Uint32Array;
  readonly bilinear: boolean;
  readonly blend: boolean;
  /** Stable cache slot and revision; a newly constructed GPU pass still uploads both slots. */
  readonly slot: 0 | 1;
  readonly revision: number;
}

interface CachedMap {
  readonly width: number;
  readonly height: number;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly alpha: Float64Array;
  readonly packed: Uint32Array;
  readonly slot: 0 | 1;
  readonly revision: number;
  used: number;
}

/**
 * A Dynamic Movement that samples a saved global buffer (config.buffer 1..8)
 * instead of the current frame. Classic does nothing at all, scripts included,
 * while that buffer does not exist at the frame size, so the owner of the
 * buffer bank answers both questions.
 */
export interface AvsDynamicMovementSavedSource {
  /** CPU side, asked during update: has a Buffer Save created the buffer at this point of the frame? */
  readonly exists: () => boolean;
  /** GPU side, asked during encode: the buffer. Non-null whenever exists() was true in this frame's update. */
  readonly resource: () => GPUBuffer | null;
}

/**
 * Static gate for the exact f64 CPU-map lane. The generator runs the classic
 * VM, script phases and grid loop unchanged, so script content is not
 * restricted here (an uncompilable stage is an empty stage, as in classic).
 * Every sampling mode is covered: current or saved source, nearest or
 * bilinear, and the no-move alpha mask.
 */
export function assessExactDynamicMovementMap(config: AvsDynamicMovementConfig): { eligible: boolean; reason?: string } {
  if (!Number.isInteger(config.buffer) || config.buffer < 0 || config.buffer > 8) return { eligible: false, reason: 'exact Dynamic Movement map source buffer is outside 0..8' };
  return { eligible: true };
}

export class AvsDynamicMovementGpuMapGenerator {
  private readonly vm: AvsEelVm;
  private readonly programs: readonly [AvsEelProgram | null, AvsEelProgram | null, AvsEelProgram | null, AvsEelProgram | null];
  private initialized = false;
  private gridX = new Float64Array(0);
  private gridY = new Float64Array(0);
  private gridAlpha = new Float64Array(0);
  private cellX = new Uint16Array(0);
  private fractionX = new Float64Array(0);
  private cellY = new Uint16Array(0);
  private fractionY = new Float64Array(0);
  private packed: Uint32Array = new Uint32Array(0);
  /** Per-grid-row horizontal terms for x, y and alpha; scratch, rewritten on every map build. */
  private readonly rowTerms: [Float64Array | null, Float64Array | null, Float64Array | null] = [null, null, null];
  private readonly cache: CachedMap[] = [];
  private cacheTick = 0;
  private mapRevision = 0;

  constructor(
    readonly config: AvsDynamicMovementConfig,
    global: AvsEelGlobalState,
    seed: number,
  ) {
    this.vm = new AvsEelVm({ global, seed });
    this.programs = [
      compileOrNull(config.point), compileOrNull(config.frame),
      compileOrNull(config.beat), compileOrNull(config.init),
    ];
  }

  /** One frame: classic script phases and grid, then the (cached) full-resolution packed map. */
  generate(audio: AvsAudioFrame, width: number, height: number): AvsDynamicMovementGpuMap {
    this.evaluateGrid(audio, width, height);
    return this.packEvaluatedGrid(width, height);
  }

  /** Grid node coordinates in pixels and clamped alpha from the latest evaluateGrid, row-major. */
  get nodeX(): Float64Array { return this.gridX; }
  get nodeY(): Float64Array { return this.gridY; }
  get nodeAlpha(): Float64Array { return this.gridAlpha; }
  get columns(): number { return clamp(Math.trunc(this.config.gridWidth) + 1, 2, 256); }
  get rows(): number { return clamp(Math.trunc(this.config.gridHeight) + 1, 2, 256); }

  /**
   * Advance the classic VM exactly once for this frame (init once, frame,
   * beat, then every grid point in order) and leave the f64 grid in
   * nodeX/nodeY/nodeAlpha. Call once per frame, before either consumer.
   */
  evaluateGrid(audio: AvsAudioFrame, width: number, height: number): void {
    if (width <= 0 || height <= 0 || width * height >= 0x00400000) throw new RangeError('Dynamic Movement GPU dimensions unsupported');
    const vm = this.vm;
    vm.setHost({
      getosc: (band, sampleWidth, channel) => avsAudioSample(audio, 'osc', band, sampleWidth, channel),
      getspec: (band, sampleWidth, channel) => avsAudioSample(audio, 'spec', band, sampleWidth, channel),
    });
    vm.set('w', width); vm.set('h', height); vm.set('b', audio.beat ? 1 : 0); vm.set('alpha', 0.5);
    if (!this.initialized) { execute(this.programs[3], vm); this.initialized = true; }
    execute(this.programs[1], vm); if (audio.beat) execute(this.programs[2], vm);
    const columns = this.columns, rows = this.rows;
    const gridSize = columns * rows;
    if (this.gridX.length !== gridSize) {
      this.gridX = new Float64Array(gridSize); this.gridY = new Float64Array(gridSize);
      this.gridAlpha = new Float64Array(gridSize);
    }
    const radius = Math.sqrt(width * width + height * height) * 0.5;
    for (let gy = 0; gy < rows; gy++) {
      const screenY = gy * height / (rows - 1);
      const normalizedY = (screenY - height * 0.5) * (2 / height);
      for (let gx = 0; gx < columns; gx++) {
        const screenX = gx * width / (columns - 1);
        vm.set('x', (screenX - width * 0.5) * (2 / width)); vm.set('y', normalizedY);
        vm.set('d', Math.hypot(screenX - width * 0.5, screenY - height * 0.5) / radius);
        vm.set('r', Math.atan2(screenY - height * 0.5, screenX - width * 0.5) + Math.PI * 0.5);
        execute(this.programs[0], vm);
        const index = gx + gy * columns;
        if (this.config.rectangular) {
          this.gridX[index] = (vm.get('x') + 1) * width * 0.5;
          this.gridY[index] = (vm.get('y') + 1) * height * 0.5;
        } else {
          const distance = vm.get('d') * radius, angle = vm.get('r') - Math.PI * 0.5;
          this.gridX[index] = width * 0.5 + Math.cos(angle) * distance;
          this.gridY[index] = height * 0.5 + Math.sin(angle) * distance;
        }
        this.gridAlpha[index] = clamp(vm.get('alpha'), 0, 1);
      }
    }
  }

  /** Exact f64 full-resolution map for the grid left by evaluateGrid; unchanged grids reuse their map. */
  packEvaluatedGrid(width: number, height: number): AvsDynamicMovementGpuMap {
    const columns = this.columns, rows = this.rows;
    if (this.gridX.length !== columns * rows) throw new Error('Dynamic Movement grid has not been evaluated');
    this.prepareAxes(width, height, columns, rows);
    const used = ++this.cacheTick;
    const hit = this.cache.find(entry => entry.width === width && entry.height === height &&
      sameGrid(entry.x, this.gridX) && sameGrid(entry.y, this.gridY) && sameGrid(entry.alpha, this.gridAlpha));
    if (hit) {
      hit.used = used;
      return { packed: hit.packed, bilinear: this.config.bilinear, blend: this.config.blend,
        slot: hit.slot, revision: hit.revision };
    }
    const evicted = this.cache.length === 2 ? this.cache.reduce((a, b) => a.used <= b.used ? a : b) : null;
    // Animated grids miss every frame. Reuse the evicted storage instead of
    // allocating a full-resolution map every frame and creating GC pressure.
    this.packed = evicted?.packed.length === width * height * 2 ? evicted.packed : new Uint32Array(width * height * 2);
    this.buildPackedMap(width, height, columns);
    const slot = (evicted?.slot ?? this.cache.length) as 0 | 1;
    if (evicted) this.cache.splice(this.cache.indexOf(evicted), 1);
    const entry: CachedMap = { width, height, x: this.gridX.slice(), y: this.gridY.slice(),
      alpha: this.gridAlpha.slice(), packed: this.packed, slot, revision: ++this.mapRevision, used };
    this.cache.push(entry);
    return { packed: entry.packed, bilinear: this.config.bilinear, blend: this.config.blend,
      slot: entry.slot, revision: entry.revision };
  }

  /**
   * Same f64 operations, operands and order as the classic per-pixel
   * interpolation, arranged so an animated grid can be repacked every frame.
   * The horizontal term of each grid row, `left + (right - left) * fx`, is
   * the classic sub-expression and depends only on (grid row, x), so it is
   * evaluated once per grid row. A pixel then needs the classic vertical
   * combination `top * (1 - fy) + bottom * fy`. Alpha is only read by the
   * sampler when the component blends, so it is only packed then. A NaN
   * alpha sets bit 24: classic indexes its blend table with NaN, which reads
   * the zero-weight entry for both operands, so the pixel is black.
   * No-move mode samples nothing: its map carries the alpha only.
   */
  private buildPackedMap(width: number, height: number, columns: number): void {
    if (this.config.noMove) { this.buildPackedAlphaMap(width, height, columns); return; }
    const bilinear = this.config.bilinear, wrap = this.config.wrap, blend = this.config.blend;
    const maxX = Math.max(0, width - (bilinear ? 2 : 1));
    const maxY = Math.max(0, height - (bilinear ? 2 : 1));
    const spanX = Math.max(1, maxX), spanY = Math.max(1, maxY);
    const fractionalX = bilinear && width >= 2, fractionalY = bilinear && height >= 2;
    const rows = this.gridX.length / columns;
    const rowX = this.horizontalTerms(this.gridX, 0, width, columns, rows);
    const rowY = this.horizontalTerms(this.gridY, 1, width, columns, rows);
    const rowAlpha = blend ? this.horizontalTerms(this.gridAlpha, 2, width, columns, rows) : null;
    const cellYs = this.cellY, fractionYs = this.fractionY, packed = this.packed;
    let out = 0;
    for (let y = 0; y < height; y++) {
      const fy = fractionYs[y]!, inverseY = 1 - fy;
      let top = cellYs[y]! * width, bottom = top + width;
      for (let x = 0; x < width; x++, top++, bottom++, out += 2) {
        let mappedX = rowX[top]! * inverseY + rowX[bottom]! * fy;
        let mappedY = rowY[top]! * inverseY + rowY[bottom]! * fy;
        if (wrap) {
          // ((v % span) + span) % span. A value already inside [0, span) is
          // its own remainder. The rounded sum lies in [0, 2*span], where the
          // remainder is the exact difference sum - span (twice only when the
          // sum rounded up to 2*span), so no division is needed in range.
          if (!(mappedX >= 0 && mappedX < spanX)) mappedX %= spanX;
          mappedX += spanX;
          if (mappedX >= spanX) { mappedX -= spanX; if (mappedX >= spanX) mappedX -= spanX; }
          if (!(mappedY >= 0 && mappedY < spanY)) mappedY %= spanY;
          mappedY += spanY;
          if (mappedY >= spanY) { mappedY -= spanY; if (mappedY >= spanY) mappedY -= spanY; }
        } else {
          mappedX = mappedX < 0 ? 0 : mappedX > maxX ? maxX : mappedX;
          mappedY = mappedY < 0 ? 0 : mappedY > maxY ? maxY : mappedY;
        }
        const ix = Math.trunc(mappedX), iy = Math.trunc(mappedY);
        let extra = 0;
        if (fractionalX) extra = Math.trunc((mappedX - ix) * 256) & 255;
        if (fractionalY) extra |= (Math.trunc((mappedY - iy) * 256) & 255) << 8;
        if (rowAlpha) {
          const rawAlpha = rowAlpha[top]! * inverseY + rowAlpha[bottom]! * fy;
          extra |= rawAlpha !== rawAlpha ? AVS_DM_MAP_NAN_ALPHA : Math.trunc((rawAlpha < 0 ? 0 : rawAlpha > 1 ? 1 : rawAlpha) * 255) << 16;
        }
        packed[out] = ix + iy * width;
        packed[out + 1] = extra;
      }
    }
  }

  /** No-move mode: the classic interpolated alpha for every pixel; the offset word is the pixel itself. */
  private buildPackedAlphaMap(width: number, height: number, columns: number): void {
    const rows = this.gridAlpha.length / columns;
    const rowAlpha = this.horizontalTerms(this.gridAlpha, 2, width, columns, rows);
    const cellYs = this.cellY, fractionYs = this.fractionY, packed = this.packed;
    let out = 0;
    for (let y = 0; y < height; y++) {
      const fy = fractionYs[y]!, inverseY = 1 - fy;
      let top = cellYs[y]! * width, bottom = top + width;
      for (let x = 0; x < width; x++, top++, bottom++, out += 2) {
        const rawAlpha = rowAlpha[top]! * inverseY + rowAlpha[bottom]! * fy;
        packed[out] = out >>> 1;
        packed[out + 1] = rawAlpha !== rawAlpha ? AVS_DM_MAP_NAN_ALPHA : Math.trunc((rawAlpha < 0 ? 0 : rawAlpha > 1 ? 1 : rawAlpha) * 255) << 16;
      }
    }
  }

  /** `grid[left] + (grid[left + 1] - grid[left]) * fx` for every (grid row, x). */
  private horizontalTerms(grid: Float64Array, slot: 0 | 1 | 2, width: number, columns: number, rows: number): Float64Array {
    let terms = this.rowTerms[slot];
    if (!terms || terms.length !== rows * width) { terms = new Float64Array(rows * width); this.rowTerms[slot] = terms; }
    const cellXs = this.cellX, fractionXs = this.fractionX;
    let out = 0;
    for (let row = 0; row < rows; row++) {
      const base = row * columns;
      for (let x = 0; x < width; x++, out++) {
        const left = base + cellXs[x]!, value = grid[left]!;
        terms[out] = value + (grid[left + 1]! - value) * fractionXs[x]!;
      }
    }
    return terms;
  }

  private prepareAxes(width: number, height: number, columns: number, rows: number): void {
    if (this.cellX.length !== width) {
      this.cellX = new Uint16Array(width); this.fractionX = new Float64Array(width);
      for (let x = 0; x < width; x++) { const c = x * (columns - 1) / width; const cell = Math.min(columns - 2, Math.trunc(c)); this.cellX[x] = cell; this.fractionX[x] = c - cell; }
    }
    if (this.cellY.length !== height) {
      this.cellY = new Uint16Array(height); this.fractionY = new Float64Array(height);
      for (let y = 0; y < height; y++) { const c = y * (rows - 1) / height; const cell = Math.min(rows - 2, Math.trunc(c)); this.cellY[y] = cell; this.fractionY[y] = c - cell; }
    }
  }
}

/** Bit 24 of a map entry's second word: the classic alpha is NaN, which draws black. */
export const AVS_DM_MAP_NAN_ALPHA = 0x01000000;

/**
 * Sampler for the packed map. `saved` samples a saved global buffer and blends
 * against the current frame; `noMove` samples nothing and blends the saved
 * buffer (black without one) over the current frame by the map's alpha.
 */
export function buildAvsExactDynamicMovementWgsl(saved: boolean, noMove: boolean): string {
  const sample = saved ? 'saved_source' : 'source';
  const body = noMove
    ? `let extra=map[i*2u+1u];
  if((extra&${AVS_DM_MAP_NAN_ALPHA}u)!=0u){destination[i]=0u;return;}
  destination[i]=blend(${saved ? 'saved_source[i]' : '0u'},source[i],(extra>>16u)&255u);`
    : `let offset=map[i*2u];let extra=map[i*2u+1u];
  var sampled=${sample}[offset];
  if(params.bilinear!=0u){sampled=sample4(offset,extra&255u,(extra>>8u)&255u);}
  if(params.blend!=0u){
    if((extra&${AVS_DM_MAP_NAN_ALPHA}u)!=0u){sampled=0u;}else{sampled=blend(sampled,source[i],(extra>>16u)&255u);}
  }
  destination[i]=sampled;`;
  return /* wgsl */ `
struct Params { width: u32, pixels: u32, bilinear: u32, blend: u32 };
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<storage, read> map: array<u32>;
@group(0) @binding(3) var<uniform> params: Params;
${saved ? '@group(0) @binding(4) var<storage, read> saved_source: array<u32>;' : ''}
fn avs_table(a:u32,b:u32)->u32 { var r=(a*b)/255u; let c=(a==147u&&(b==85u||b==170u))||(a==155u&&(b==51u||b==102u||b==153u||b==204u))||(a==171u&&(b==85u||b==170u))||(a==187u&&(b==75u||b==150u||b==165u))||(a==195u&&b==153u); if(c){r-=1u;} return r; }
fn blend(a:u32,b:u32,alpha:u32)->u32 { let inv=255u-alpha; let lo=avs_table(a&255u,alpha)+avs_table(b&255u,inv); let mi=avs_table((a>>8u)&255u,alpha)+avs_table((b>>8u)&255u,inv); let hi=avs_table((a>>16u)&255u,alpha)+avs_table((b>>16u)&255u,inv); return lo|(mi<<8u)|(hi<<16u); }
${noMove ? '' : `fn sample4(offset:u32,fx:u32,fy:u32)->u32 { let ix=255u-fx; let iy=255u-fy; let w=array<u32,4>(avs_table(ix,iy),avs_table(fx,iy),avs_table(ix,fy),avs_table(fx,fy)); let p=array<u32,4>(${sample}[offset],${sample}[offset+1u],${sample}[offset+params.width],${sample}[offset+params.width+1u]); var lo=0u;var mi=0u;var hi=0u;for(var i=0u;i<4u;i++){lo+=avs_table(p[i]&255u,w[i]);mi+=avs_table((p[i]>>8u)&255u,w[i]);hi+=avs_table((p[i]>>16u)&255u,w[i]);}return (lo&255u)|((mi&255u)<<8u)|((hi&255u)<<16u); }`}
@compute @workgroup_size(256) fn dynamic_movement_main(@builtin(global_invocation_id) id:vec3u){
  let i=id.x;if(i>=params.pixels){return;}
  ${body}
}
`;
}
export const AVS_ENHANCED_DYNAMIC_MOVEMENT_WGSL = buildAvsExactDynamicMovementWgsl(false, false);

export class EnhancedDynamicMovementGpuPass implements PackedAvsGpuPass {
  readonly capability = AVS_GPU_DYNAMIC_MOVEMENT_CAPABILITY;
  private readonly pipeline: GPUComputePipeline; private readonly maps: readonly [GPUBuffer, GPUBuffer]; private readonly params: GPUBuffer;
  private readonly groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, [GPUBindGroup?, GPUBindGroup?]>>();
  private readonly uploadedRevisions = [-1, -1];
  private activeSlot: 0 | 1 = 0;
  /** True for a frame whose saved source did not exist at update: classic leaves the frame and the VM untouched. */
  private skipped = false;
  constructor(private readonly device: GPUDevice, readonly generator: AvsDynamicMovementGpuMapGenerator, private readonly width: number, private readonly height: number,
    private readonly saved?: AvsDynamicMovementSavedSource) {
    const config = generator.config;
    if ((config.buffer !== 0) !== (saved !== undefined)) throw new Error('Dynamic Movement saved source must be supplied exactly when the component reads a saved buffer');
    this.pipeline = device.createComputePipeline({ layout:'auto', compute:{ module:device.createShaderModule({code:buildAvsExactDynamicMovementWgsl(saved !== undefined, config.noMove)}), entryPoint:'dynamic_movement_main' } });
    this.maps = [0, 1].map(() => device.createBuffer({ size: width * height * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })) as [GPUBuffer, GPUBuffer];
    this.params = device.createBuffer({ size:16, usage:GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }
  update(audio: AvsAudioFrame): void {
    this.skipped = this.saved !== undefined && !this.saved.exists();
    if (!this.skipped) this.upload(this.generator.generate(audio,this.width,this.height));
  }
  /** Select and, when its revision is new to this pass, upload an already generated map. */
  upload(map: AvsDynamicMovementGpuMap): void { this.skipped=false;this.activeSlot=map.slot; if(this.uploadedRevisions[map.slot]!==map.revision){this.device.queue.writeBuffer(this.maps[map.slot],0,map.packed.buffer as ArrayBuffer,map.packed.byteOffset,map.packed.byteLength);this.uploadedRevisions[map.slot]=map.revision;} this.device.queue.writeBuffer(this.params,0,new Uint32Array([this.width,this.width*this.height,map.bilinear?1:0,map.blend?1:0])); }
  encode(context:AvsGpuPassContext):void {
    if (this.skipped) { context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, this.width * this.height * 4); return; }
    let targets=this.groups.get(context.source);if(!targets){targets=new WeakMap();this.groups.set(context.source,targets);}
    let slots=targets.get(context.target);if(!slots){slots=[];targets.set(context.target,slots);}
    let group=slots[this.activeSlot];
    if(!group){
      const entries: GPUBindGroupEntry[] = [{binding:0,resource:{buffer:context.source}},{binding:1,resource:{buffer:context.target}},{binding:2,resource:{buffer:this.maps[this.activeSlot]}},{binding:3,resource:{buffer:this.params}}];
      if (this.saved) {
        const buffer = this.saved.resource();
        if (!buffer) throw new Error('Dynamic Movement saved source is absent at encode');
        entries.push({binding:4,resource:{buffer}});
      }
      group=context.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),entries});slots[this.activeSlot]=group;
    }
    const pass=context.encoder.beginComputePass();pass.setPipeline(this.pipeline);pass.setBindGroup(0,group);pass.dispatchWorkgroups(Math.ceil(context.width*context.height/256));pass.end();
  }
  destroy():void { this.maps[0].destroy();this.maps[1].destroy();this.params.destroy(); }
}

function sameGrid(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

function compileOrNull(source:string):AvsEelProgram|null { if(!source.trim())return null;try{return compileAvsEel(source);}catch{return null;} }
function execute(program:AvsEelProgram|null,vm:AvsEelVm):number { return program?vm.execute(program):0; }
function clamp(value:number,min:number,max:number):number{return value<min?min:value>max?max:value;}
