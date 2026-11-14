import { avsAudioSample } from '../audio.ts';
import { compileAvsEel } from '../eel/compiler.ts';
import type { AvsEelProgram } from '../eel/types.ts';
import { AvsEelVm, type AvsEelGlobalState } from '../eel/vm.ts';
import { AvsEffectRegistry, type AvsEffectContext } from '../executor.ts';
import { blendPixel } from '../framebuffer.ts';
import type { AvsAudioFrame } from '../types.ts';

const TEXT = new TextDecoder('windows-1252');

export interface AvsDynamicColorModifierConfig {
  readonly level: string;
  readonly frame: string;
  readonly beat: string;
  readonly init: string;
  readonly recompute: boolean;
}

export interface AvsDynamicShiftConfig {
  readonly init: string;
  readonly frame: string;
  readonly beat: string;
  readonly blend: boolean;
  readonly subpixel: boolean;
}

export interface AvsDynamicDistanceModifierConfig {
  readonly point: string;
  readonly frame: string;
  readonly beat: string;
  readonly init: string;
  readonly blend: boolean;
  readonly subpixel: boolean;
}

export interface AvsUniqueToneConfig {
  readonly enabled: boolean;
  /** Packed AVS 0x00RRGGBB target color. */
  readonly color: number;
  readonly additive: boolean;
  readonly average: boolean;
  readonly invert: boolean;
}

/** One frame of Dynamic Shift, resolved from the script's x, y and alpha. */
export interface AvsDynamicShiftFrame {
  /** Bilinear path with the cropped border; otherwise whole pixels. */
  readonly subpixel: boolean;
  /** Blend the shifted image over the frame by alpha (1 to 254). */
  readonly blend: boolean;
  readonly alpha: number;
  /** Whole-pixel shift. On the bilinear path it is already adjusted and clamped. */
  readonly shiftX: number; readonly shiftY: number;
  /** Bilinear path only: the two weights (0 to 255) and the rectangle that is drawn. */
  readonly xPartial: number; readonly yPartial: number;
  readonly startX: number; readonly startY: number; readonly endX: number; readonly endY: number;
}

/** Script state of one Dynamic Color Modifier. The classic handler and the resident pass share it. */
export class AvsDynamicColorModifierState {
  readonly red = new Uint8Array(256);
  readonly green = new Uint8Array(256);
  readonly blue = new Uint8Array(256);
  private readonly vm: AvsEelVm;
  private readonly programs: readonly (AvsEelProgram | null)[];
  private initialized = false;
  private tableValid = false;
  constructor(config: AvsDynamicColorModifierConfig, global: AvsEelGlobalState, path: string) {
    this.vm = new AvsEelVm({ global, seed: hashPath(path) });
    this.programs = compilePrograms([config.level, config.frame, config.beat, config.init]);
  }
  /** One rendered frame: init once, frame, beat, then the three tables when they are due. Returns whether they were rebuilt. */
  next(recompute: boolean, audio: AvsAudioFrame, beat: boolean): boolean {
    bindAudio(this.vm, audio);
    this.vm.set('beat', beat ? 1 : 0);
    if (!this.initialized) { execute(this.programs[3], this.vm); this.initialized = true; }
    execute(this.programs[1], this.vm);
    if (beat) execute(this.programs[2], this.vm);
    if (!recompute && this.tableValid) return false;
    for (let value = 0; value < 256; value++) {
      const normalized = value / 255;
      this.vm.set('red', normalized); this.vm.set('green', normalized); this.vm.set('blue', normalized);
      execute(this.programs[0], this.vm);
      this.red[value] = eelChannel(this.vm.get('red'));
      this.green[value] = eelChannel(this.vm.get('green'));
      this.blue[value] = eelChannel(this.vm.get('blue'));
    }
    this.tableValid = true;
    return true;
  }
}

/** Script state of one Dynamic Shift. The classic handler and the resident pass share it. */
export class AvsDynamicShiftState {
  private readonly vm: AvsEelVm;
  private readonly programs: readonly (AvsEelProgram | null)[];
  private initialized = false;
  private width = 0;
  private height = 0;
  constructor(config: AvsDynamicShiftConfig, global: AvsEelGlobalState, path: string) {
    this.vm = new AvsEelVm({ global, seed: hashPath(path) });
    this.programs = compilePrograms([config.init, config.frame, config.beat]);
  }
  /** Every call, the preinit one included, binds the audio and the frame size. */
  bind(audio: AvsAudioFrame, beat: boolean, width: number, height: number): void {
    bindAudio(this.vm, audio);
    this.vm.set('w', width); this.vm.set('h', height);
    this.vm.set('b', beat ? 1 : 0);
  }
  /** One rendered frame, after bind. Null leaves the frame alone (blend with alpha at or below zero). */
  next(config: Pick<AvsDynamicShiftConfig, 'blend' | 'subpixel'>, beat: boolean, width: number, height: number): AvsDynamicShiftFrame | null {
    if (!this.initialized || this.width !== width || this.height !== height) {
      this.width = width; this.height = height;
      this.vm.set('x', 0); this.vm.set('y', 0); this.vm.set('alpha', 0.5);
      execute(this.programs[0], this.vm);
      this.initialized = true;
    }
    execute(this.programs[1], this.vm);
    if (beat) execute(this.programs[2], this.vm);

    let blend = config.blend;
    const alpha = Math.trunc(this.vm.get('alpha') * 255);
    if (blend && alpha <= 0) return null;
    if (blend && alpha >= 255) blend = false;
    const vx = this.vm.get('x'), vy = this.vm.get('y');
    if (!(config.subpixel && width > 1 && height > 1)) {
      return { subpixel: false, blend, alpha, shiftX: Math.trunc(vx), shiftY: Math.trunc(vy), xPartial: 0, yPartial: 0, startX: 0, startY: 0, endX: 0, endY: 0 };
    }
    // r_shift.cpp's base coordinate and cropped border.
    let shiftX = Math.trunc(vx);
    let shiftY = Math.trunc(vy);
    let xPartial = Math.trunc((vx - shiftX) * 255);
    let yPartial = Math.trunc((vy - shiftY) * 255);
    if (xPartial < 0) xPartial = -xPartial; else { shiftX++; xPartial = 255 - xPartial; }
    if (yPartial < 0) yPartial = -yPartial; else { shiftY++; yPartial = 255 - yPartial; }
    xPartial = clamp(xPartial, 0, 255); yPartial = clamp(yPartial, 0, 255);
    shiftX = clamp(shiftX, 1 - width, width - 1);
    shiftY = clamp(shiftY, 1 - height, height - 1);
    return { subpixel: true, blend, alpha, shiftX, shiftY, xPartial, yPartial,
      startX: Math.max(0, shiftX), startY: Math.max(0, shiftY),
      endX: clamp(width - 1 + shiftX, 0, width - 1), endY: clamp(height - 1 + shiftY, 0, height - 1) };
  }
}

/** Script state of one Dynamic Distance Modifier. The classic handler and the resident pass share it. */
export class AvsDynamicDistanceModifierState {
  private readonly vm: AvsEelVm;
  private readonly programs: readonly (AvsEelProgram | null)[];
  private initialized = false;
  constructor(config: AvsDynamicDistanceModifierConfig, global: AvsEelGlobalState, path: string) {
    this.vm = new AvsEelVm({ global, seed: hashPath(path) });
    this.programs = compilePrograms([config.point, config.frame, config.beat, config.init]);
  }
  /** One rendered frame: init once, frame, beat, then this frame's distance table (r_ddm.cpp), one scale per radius. */
  next(audio: AvsAudioFrame, beat: boolean, width: number, height: number): Int32Array {
    bindAudio(this.vm, audio);
    this.vm.set('b', beat ? 1 : 0);
    if (!this.initialized) { execute(this.programs[3], this.vm); this.initialized = true; }
    execute(this.programs[1], this.vm);
    if (beat) execute(this.programs[2], this.vm);

    const maxDistance = Math.sqrt((width * width + height * height) / 4);
    const tableLength = avsDynamicDistanceTableLength(width, height);
    const distanceTable = new Int32Array(tableLength);
    if (this.programs[0]) {
      const computed = tableLength - 32;
      for (let distance = 0; distance < computed; distance++) {
        this.vm.set('d', distance / (maxDistance - 1));
        execute(this.programs[0], this.vm);
        distanceTable[distance] = Math.trunc(this.vm.get('d') * 256 * maxDistance / (distance + 1));
      }
      const last = distanceTable[Math.max(0, computed - 1)]!;
      for (let distance = computed; distance < tableLength; distance++) distanceTable[distance] = last;
    }
    return distanceTable;
  }
}

/** Entries in the Dynamic Distance Modifier table at a frame size. */
export function avsDynamicDistanceTableLength(width: number, height: number): number {
  return Math.max(33, Math.trunc(Math.sqrt((width * width + height * height) / 4) + 32.9));
}

/** Decode r_dcolormod.cpp's versioned or four-block legacy payload. */
export function decodeAvsDynamicColorModifier(payload: Uint8Array): AvsDynamicColorModifierConfig {
  const decoded = decodeScripts(payload, 4);
  return {
    level: decoded.scripts[0]!, frame: decoded.scripts[1]!,
    beat: decoded.scripts[2]!, init: decoded.scripts[3]!,
    recompute: i32(payload, decoded.offset, 1) !== 0,
  };
}

/** Decode r_shift.cpp's versioned or three-block legacy payload. */
export function decodeAvsDynamicShift(payload: Uint8Array): AvsDynamicShiftConfig {
  const decoded = decodeScripts(payload, 3);
  return {
    init: decoded.scripts[0]!, frame: decoded.scripts[1]!, beat: decoded.scripts[2]!,
    blend: i32(payload, decoded.offset, 0) !== 0,
    subpixel: i32(payload, decoded.offset + 4, 1) !== 0,
  };
}

/** Decode r_ddm.cpp's versioned or four-block legacy payload. */
export function decodeAvsDynamicDistanceModifier(payload: Uint8Array): AvsDynamicDistanceModifierConfig {
  const decoded = decodeScripts(payload, 4);
  return {
    point: decoded.scripts[0]!, frame: decoded.scripts[1]!,
    beat: decoded.scripts[2]!, init: decoded.scripts[3]!,
    blend: i32(payload, decoded.offset, 0) !== 0,
    subpixel: i32(payload, decoded.offset + 4, 0) !== 0,
  };
}

/** Decode r_onetone.cpp's five fixed little-endian integers. */
export function decodeAvsUniqueTone(payload: Uint8Array): AvsUniqueToneConfig {
  return {
    enabled: i32(payload, 0, 1) !== 0,
    color: i32(payload, 4, 0x00ffffff) & 0x00ffffff,
    additive: i32(payload, 8, 0) !== 0,
    average: i32(payload, 12, 0) !== 0,
    invert: i32(payload, 16, 0) !== 0,
  };
}

/** Register Dynamic Color Modifier (45), Dynamic Shift (42), DDM (35), and Unique Tone (38). */
export function registerAvsScriptedTransforms(registry: AvsEffectRegistry): AvsEffectRegistry {
  registerDynamicColorModifier(registry);
  registerDynamicShift(registry);
  registerDynamicDistanceModifier(registry);
  registerUniqueTone(registry);
  return registry;
}

function registerDynamicColorModifier(registry: AvsEffectRegistry): void {
  const states = new Map<string, AvsDynamicColorModifierState>();
  registry.registerBuiltin(45, (context) => {
    const config = decodeAvsDynamicColorModifier(context.component.payload);
    let state = states.get(context.component.path);
    if (!state) {
      state = new AvsDynamicColorModifierState(config, registry.eelGlobal, context.component.path);
      states.set(context.component.path, state);
    }
    if (context.preinit) return;
    state.next(config.recompute, context.audio, context.beat);

    const pixels = context.input.pixels;
    for (let i = 0; i < pixels.length; i++) {
      const pixel = pixels[i]!;
      pixels[i] = state.blue[pixel & 255]!
        | (state.green[(pixel >>> 8) & 255]! << 8)
        | (state.red[(pixel >>> 16) & 255]! << 16);
    }
  });
}

function registerDynamicShift(registry: AvsEffectRegistry): void {
  const states = new Map<string, AvsDynamicShiftState>();
  registry.registerBuiltin(42, (context) => {
    const config = decodeAvsDynamicShift(context.component.payload);
    let state = states.get(context.component.path);
    if (!state) {
      state = new AvsDynamicShiftState(config, registry.eelGlobal, context.component.path);
      states.set(context.component.path, state);
    }
    state.bind(context.audio, context.beat, context.input.width, context.input.height);
    if (context.preinit) return;
    const frame = state.next(config, context.beat, context.input.width, context.input.height);
    if (!frame) return;
    if (frame.subpixel) renderSubpixelShift(context, frame);
    else renderNearestShift(context, frame.shiftX, frame.shiftY, frame.blend, frame.alpha);
    return { swap: true };
  });
}

function renderNearestShift(context: AvsEffectContext, shiftX: number, shiftY: number, blend: boolean, alpha: number): void {
  const { width, height } = context.input;
  const source = context.input.pixels;
  const output = context.output.pixels;
  const mix = blend ? adjustableRows(alpha) : null;
  for (let y = 0; y < height; y++) {
    const sourceY = y - shiftY;
    const rowValid = sourceY >= 0 && sourceY < height;
    const row = y * width;
    const sourceRow = sourceY * width;
    for (let x = 0; x < width; x++) {
      const sourceX = x - shiftX;
      const shifted = rowValid && sourceX >= 0 && sourceX < width ? source[sourceX + sourceRow]! : 0;
      output[row + x] = mix ? adjustableMix(shifted, source[row + x]!, mix) : shifted;
    }
  }
}

/** Preserve r_shift.cpp's base-coordinate and cropped-border bilinear path. */
function renderSubpixelShift(context: AvsEffectContext, frame: AvsDynamicShiftFrame): void {
  const { width, height } = context.input;
  const source = context.input.pixels;
  const output = context.output.pixels;
  const { shiftX, shiftY, xPartial, yPartial, startX, startY, endX, endY, blend, alpha } = frame;

  // The four BLEND4 weights are frame constants, so each tap's
  // table(channel, weight) column is resolved once (same values as
  // sampleBilinear) and the per-pixel work is 12 lookups into 1 KB.
  const tap0 = weightRow(table(255 - xPartial, 255 - yPartial));
  const tap1 = weightRow(table(xPartial, 255 - yPartial));
  const tap2 = weightRow(table(255 - xPartial, yPartial));
  const tap3 = weightRow(table(xPartial, yPartial));
  const mix = blend ? adjustableRows(alpha) : null;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const inside = y >= startY && y < endY;
    const sampleStart = inside ? startX : width;
    const sampleEnd = inside ? Math.max(startX, endX) : width;
    for (let x = 0; x < sampleStart; x++) output[row + x] = mix ? adjustableMix(0, source[row + x]!, mix) : 0;
    let offset = (sampleStart - shiftX) + (y - shiftY) * width;
    for (let x = sampleStart; x < sampleEnd; x++, offset++) {
      const p0 = source[offset]!;
      const p1 = source[offset + 1]!;
      const p2 = source[offset + width]!;
      const p3 = source[offset + width + 1]!;
      const low = tap0[p0 & 255]! + tap1[p1 & 255]! + tap2[p2 & 255]! + tap3[p3 & 255]!;
      const middle = tap0[(p0 >>> 8) & 255]! + tap1[(p1 >>> 8) & 255]! + tap2[(p2 >>> 8) & 255]! + tap3[(p3 >>> 8) & 255]!;
      const high = tap0[(p0 >>> 16) & 255]! + tap1[(p1 >>> 16) & 255]! + tap2[(p2 >>> 16) & 255]! + tap3[(p3 >>> 16) & 255]!;
      const shifted = (low & 255) | ((middle & 255) << 8) | ((high & 255) << 16);
      output[row + x] = mix ? adjustableMix(shifted, source[row + x]!, mix) : shifted;
    }
    for (let x = sampleEnd; x < width; x++) output[row + x] = mix ? adjustableMix(0, source[row + x]!, mix) : 0;
  }
}

/** table(channel, weight) for all 256 channel values. */
function weightRow(weight: number): Uint16Array {
  const row = new Uint16Array(256);
  for (let value = 0; value < 256; value++) row[value] = table(value, weight);
  return row;
}

interface AdjustableRows { readonly source: Uint16Array; readonly destination: Uint16Array }

/** blendPixel(..., 'adjustable', alpha) split into its two per-channel table columns. */
function adjustableRows(alpha: number): AdjustableRows {
  const amount = alpha < 0 ? 0 : alpha > 255 ? 255 : Math.trunc(alpha);
  return { source: weightRow(amount), destination: weightRow(255 - amount) };
}

function adjustableMix(source: number, destination: number, rows: AdjustableRows): number {
  const a = rows.source;
  const b = rows.destination;
  return (a[source & 255]! + b[destination & 255]!)
    | ((a[(source >>> 8) & 255]! + b[(destination >>> 8) & 255]!) << 8)
    | ((a[(source >>> 16) & 255]! + b[(destination >>> 16) & 255]!) << 16);
}

function registerDynamicDistanceModifier(registry: AvsEffectRegistry): void {
  const states = new Map<string, AvsDynamicDistanceModifierState>();
  registry.registerBuiltin(35, (context) => {
    const config = decodeAvsDynamicDistanceModifier(context.component.payload);
    let state = states.get(context.component.path);
    if (!state) {
      state = new AvsDynamicDistanceModifierState(config, registry.eelGlobal, context.component.path);
      states.set(context.component.path, state);
    }
    if (context.preinit) return;
    const distanceTable = state.next(context.audio, context.beat, context.input.width, context.input.height);
    renderDynamicDistance(context, config, distanceTable);
    return { swap: true };
  });
}

function renderDynamicDistance(
  context: AvsEffectContext,
  config: AvsDynamicDistanceModifierConfig,
  distanceTable: Int32Array,
): void {
  const { width, height } = context.input;
  const tableLength = distanceTable.length;

  const source = context.input.pixels;
  const output = context.output.pixels;
  const halfWidth = Math.trunc(width / 2);
  const halfHeight = Math.trunc(height / 2);
  const bilinear = config.subpixel && width > 1 && height > 1;
  for (let y = 0; y < height; y++) {
    const relativeY = y - halfHeight;
    let radiusSquared = halfWidth * halfWidth + halfWidth + relativeY * relativeY + 256;
    let radiusDelta = -2 * halfWidth;
    let relativeX = -halfWidth;
    for (let x = 0; x < width; x++) {
      const scale = distanceTable[Math.min(tableLength - 1, avsIntegerSquareRoot(radiusSquared))]!;
      const scaledX = scale * relativeX + 128;
      const scaledY = scale * relativeY + 128;
      let sourceX = halfWidth + (scaledX >> 8);
      let sourceY = halfHeight + (scaledY >> 8);
      let sampled: number;
      if (bilinear) {
        sourceX = clamp(sourceX, 0, width - 2); sourceY = clamp(sourceY, 0, height - 2);
        sampled = sampleBilinear(source, sourceX + sourceY * width, width, scaledX & 255, scaledY & 255);
      } else {
        sourceX = clamp(sourceX, 0, width - 1); sourceY = clamp(sourceY, 0, height - 1);
        sampled = source[sourceX + sourceY * width]!;
      }
      const index = x + y * width;
      output[index] = config.blend ? averagePixel(sampled, source[index]!) : sampled;
      radiusSquared += radiusDelta; radiusDelta += 2; relativeX++;
    }
  }
}

function registerUniqueTone(registry: AvsEffectRegistry): void {
  registry.registerBuiltin(38, (context) => {
    const config = decodeAvsUniqueTone(context.component.payload);
    if (!config.enabled || context.preinit) return;
    const red = (config.color >>> 16) & 255;
    const green = (config.color >>> 8) & 255;
    const blue = config.color & 255;
    // The tone depends only on the 256 possible depths: build it once per frame.
    const tones = new Uint32Array(256);
    for (let value = 0; value < 256; value++) {
      const depth = config.invert ? 255 - value : value;
      tones[value] = table(depth, blue) | (table(depth, green) << 8) | (table(depth, red) << 16);
    }
    const pixels = context.input.pixels;
    const additive = config.additive;
    const average = config.average;
    for (let i = 0; i < pixels.length; i++) {
      const original = pixels[i]!;
      const c0 = original & 255;
      const c1 = (original >>> 8) & 255;
      const c2 = (original >>> 16) & 255;
      let depth = c0 > c1 ? c0 : c1;
      if (c2 > depth) depth = c2;
      const tone = tones[depth]!;
      if (additive) {
        let b = (tone & 255) + c0;
        let g = ((tone >>> 8) & 255) + c1;
        let r = ((tone >>> 16) & 255) + c2;
        if (b > 255) b = 255;
        if (g > 255) g = 255;
        if (r > 255) r = 255;
        pixels[i] = b | (g << 8) | (r << 16);
      } else {
        pixels[i] = average ? averagePixel(original, tone) : tone;
      }
    }
  });
}

function bindAudio(vm: AvsEelVm, audio: AvsAudioFrame): void {
  vm.setHost({
    getosc: (band, width, channel) => avsAudioSample(audio, 'osc', band, width, channel),
    getspec: (band, width, channel) => avsAudioSample(audio, 'spec', band, width, channel),
  });
}

function decodeScripts(payload: Uint8Array, count: number): { scripts: string[]; offset: number } {
  const scripts = new Array<string>(count).fill('');
  if (payload[0] === 1) {
    let offset = 1;
    for (let i = 0; i < count; i++) {
      if (offset + 4 > payload.length) return { scripts, offset: payload.length };
      const length = i32(payload, offset, 0); offset += 4;
      if (length > 0 && offset + length <= payload.length) {
        scripts[i] = nulText(payload.subarray(offset, offset + length));
        offset += length;
      }
    }
    return { scripts, offset };
  }
  const bytes = count * 256;
  if (payload.length >= bytes) {
    for (let i = 0; i < count; i++) scripts[i] = nulText(payload.subarray(i * 256, (i + 1) * 256));
    return { scripts, offset: bytes };
  }
  return { scripts, offset: 0 };
}

function compilePrograms(sources: readonly string[]): readonly (AvsEelProgram | null)[] {
  return sources.map((source) => {
    if (!source.trim()) return null;
    try { return compileAvsEel(source); } catch { return null; }
  });
}

function execute(program: AvsEelProgram | null | undefined, vm: AvsEelVm): number {
  return program ? vm.execute(program) : 0;
}

/** r_ddm.cpp's lookup-table integer square-root approximation. */
export function avsIntegerSquareRoot(value: number): number {
  const n = value >>> 0;
  const sq = (index: number): number => Math.trunc(Math.sqrt(index) * 16);
  if (n >= 0x10000) {
    if (n >= 0x1000000) {
      if (n >= 0x10000000) return n >= 0x40000000 ? sq(n >>> 24) << 8 : sq(n >>> 22) << 7;
      return n >= 0x4000000 ? sq(n >>> 20) << 6 : sq(n >>> 18) << 5;
    }
    if (n >= 0x100000) return n >= 0x400000 ? sq(n >>> 16) << 4 : sq(n >>> 14) << 3;
    return n >= 0x40000 ? sq(n >>> 12) << 2 : sq(n >>> 10) << 1;
  }
  if (n >= 0x100) {
    if (n >= 0x1000) return n >= 0x4000 ? sq(n >>> 8) : sq(n >>> 6) >>> 1;
    return n >= 0x400 ? sq(n >>> 4) >>> 2 : sq(n >>> 2) >>> 3;
  }
  return Math.trunc(Math.sqrt(n));
}

/** Portable NO_MMX BLEND4, including both blend-table truncation stages. */
function sampleBilinear(source: Uint32Array, offset: number, width: number, xp: number, yp: number): number {
  const weights = [table(255 - xp, 255 - yp), table(xp, 255 - yp), table(255 - xp, yp), table(xp, yp)];
  const pixels = [source[offset]!, source[offset + 1]!, source[offset + width]!, source[offset + width + 1]!];
  let result = 0;
  for (let shift = 0; shift <= 16; shift += 8) {
    let value = 0;
    for (let i = 0; i < 4; i++) value += table((pixels[i]! >>> shift) & 255, weights[i]!);
    result |= (value & 255) << shift;
  }
  return result;
}

function eelChannel(value: number): number { return clamp(Math.trunc(value * 255 + 0.5), 0, 255); }
function averagePixel(a: number, b: number): number {
  return (((a >>> 1) & 0x007f7f7f) + ((b >>> 1) & 0x007f7f7f)) & 0x00ffffff;
}
function table(x: number, y: number): number { return Math.trunc((x / 255) * y); }
function i32(payload: Uint8Array, offset: number, fallback: number): number {
  return offset + 4 <= payload.length
    ? new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getInt32(offset, true)
    : fallback;
}
function nulText(bytes: Uint8Array): string {
  const end = bytes.indexOf(0);
  return TEXT.decode(end < 0 ? bytes : bytes.subarray(0, end));
}
function clamp(value: number, minimum: number, maximum: number): number {
  return value < minimum ? minimum : value > maximum ? maximum : value;
}
function hashPath(path: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}
