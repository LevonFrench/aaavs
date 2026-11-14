import { AvsEffectRegistry, type AvsEffectContext } from '../executor.ts';
import type { AvsSimpleDrawSink } from './low-count-builtins.ts';
import { blendPixel } from '../framebuffer.ts';
import { blendLine } from './core.ts';

interface RotoState { reverse: number; reversePosition: number; scalePosition: number }
interface InterferenceState { rotation: number; status: number }
interface FountainState {
  rotation: number;
  readonly radius: Float32Array; readonly radialVelocity: Float32Array;
  readonly height: Float32Array; readonly heightVelocity: Float32Array;
  readonly axisX: Float32Array; readonly axisY: Float32Array; readonly color: Uint32Array;
}

/** Final preserved-source low-count ports: Roto Blitter, Dot Fountain, Interferences. */
export function registerAvsFinalLowCountBuiltins(registry = new AvsEffectRegistry(), fountainSink?: AvsSimpleDrawSink): AvsEffectRegistry {
  const rotoStates = new Map<string, RotoState>();
  const interferenceStates = new Map<string, InterferenceState>();
  const fountainStates = new Map<string, FountainState>();

  // Trans / Roto Blitter (ID 9, r_rotblit.cpp).
  registry.registerBuiltin(9, (context) => {
    if (context.preinit) return;
    const zoom = int(context, 0, 31), direction = int(context, 4, 31), blend = int(context, 8, 0) !== 0;
    const beatReverse = int(context, 12, 0) !== 0, beatSpeed = int(context, 16, 0);
    const beatZoom = int(context, 20, 31), beatScale = int(context, 24, 0) !== 0, subpixel = int(context, 28, 0) !== 0;
    let state = rotoStates.get(context.component.path);
    if (!state) { state = { reverse: 1, reversePosition: 1, scalePosition: zoom }; rotoStates.set(context.component.path, state); }
    if (context.beat && beatReverse) state.reverse = -state.reverse;
    if (!beatReverse) state.reverse = 1;
    state.reversePosition += (state.reverse - state.reversePosition) / (1 + beatSpeed * 4);
    if (state.reverse > 0 && state.reversePosition > state.reverse) state.reversePosition = state.reverse;
    if (state.reverse < 0 && state.reversePosition < state.reverse) state.reversePosition = state.reverse;
    if (context.beat && beatScale) state.scalePosition = beatZoom;
    let scale: number;
    if (zoom < beatZoom) { scale = Math.max(state.scalePosition, zoom); if (state.scalePosition > zoom) state.scalePosition -= 3; }
    else { scale = Math.min(state.scalePosition, zoom); if (state.scalePosition < zoom) state.scalePosition += 3; }
    rotoBlit(context, 1 + (scale - 31) / 31, (direction - 32) * state.reversePosition, blend, subpixel);
    return { swap: true };
  });

  // Render / Dot Fountain (ID 19, r_dotfnt.cpp).
  registry.registerBuiltin(19, (context) => {
    if (context.preinit) return;
    let state = fountainStates.get(context.component.path);
    if (!state) { state = createFountain(int(context, 28, 0) / 32); fountainStates.set(context.component.path, state); }
    renderFountain(context, state, int(context, 0, 16), readFiveColors(context), int(context, 24, -20), fountainSink);
  });

  // Trans / Interferences (ID 41, r_interf.cpp).
  registry.registerBuiltin(41, (context) => {
    if (context.preinit || int(context, 0, 1) === 0) return;
    const count = Math.max(0, Math.min(8, int(context, 4, 2)));
    if (count === 0) return;
    let state = interferenceStates.get(context.component.path);
    if (!state) { state = { rotation: int(context, 8, 0), status: Math.PI }; interferenceStates.set(context.component.path, state); }
    const onBeat = int(context, 48, 1) !== 0;
    if (onBeat && context.beat && state.status >= Math.PI) state.status = 0;
    const wave = Math.sin(state.status);
    const rotationIncrement = int(context, 20, 0) + Math.trunc((int(context, 40, 25) - int(context, 20, 0)) * wave);
    const alpha = int(context, 16, 128) + Math.trunc((int(context, 36, 192) - int(context, 16, 128)) * wave);
    const distance = int(context, 12, 10) + Math.trunc((int(context, 32, 32) - int(context, 12, 10)) * wave);
    const points = Array.from({ length: count }, (_, index) => {
      const angle = state!.rotation / 255 * Math.PI * 2 + Math.PI * 2 * index / count;
      return [Math.trunc(Math.cos(angle) * distance), Math.trunc(Math.sin(angle) * distance)] as const;
    });
    interference(context, points, alpha, int(context, 44, 1) !== 0);
    state.rotation += rotationIncrement;
    state.rotation = state.rotation > 255 ? state.rotation - 255 : state.rotation < -255 ? state.rotation + 255 : state.rotation;
    state.status = Math.min(Math.PI, state.status + float(context, 52, 0.2));
    if (state.status < -Math.PI) state.status = Math.PI;
    const additive = int(context, 24, 0) !== 0, average = int(context, 28, 0) !== 0;
    if (!additive && !average) return { swap: true };
    const blockLength = Math.trunc(context.input.pixels.length / 4) * 4;
    const input = context.input.pixels, output = context.output.pixels;
    // blendPixel(output[i], input[i], average ? 'average' : 'additive'), inlined.
    if (average) {
      for (let i = 0; i < blockLength; i++) input[i] = ((output[i]! >>> 1) & 0x007f7f7f) + ((input[i]! >>> 1) & 0x007f7f7f);
    } else {
      for (let i = 0; i < blockLength; i++) {
        const a = output[i]!, b = input[i]!;
        let blue = (a & 255) + (b & 255), green = ((a >>> 8) & 255) + ((b >>> 8) & 255), red = ((a >>> 16) & 255) + ((b >>> 16) & 255);
        if (blue > 255) blue = 255;
        if (green > 255) green = 255;
        if (red > 255) red = 255;
        input[i] = blue | (green << 8) | (red << 16);
      }
    }
  });
  return registry;
}

function rotoBlit(context: AvsEffectContext, zoom: number, degrees: number, blend: boolean, subpixel: boolean): void {
  const width = context.input.width, height = context.input.height;
  const ds = (width - 1) << 16, dt = (height - 1) << 16;
  if (ds === 0 || dt === 0) { context.output.copyFrom(context.input); return; }
  const cosine = Math.cos(degrees * Math.PI / 180) * zoom, sine = Math.sin(degrees * Math.PI / 180) * zoom;
  const dsDx = Math.trunc(cosine * 65536), dtDy = Math.trunc(cosine * 65536);
  const dsDy = -Math.trunc(sine * 65536), dtDx = Math.trunc(sine * 65536);
  if (dsDx <= -ds || dsDx >= ds || dtDx <= -dt || dtDx >= dt) return;
  let sStart = -Math.trunc((width - 1) / 2) * dsDx - Math.trunc((height - 1) / 2) * dsDy + (width - 1) * (32768 + (1 << 20));
  let tStart = -Math.trunc((width - 1) / 2) * dtDx - Math.trunc((height - 1) / 2) * dtDy + (height - 1) * (32768 + (1 << 20));
  let output = 0;
  for (let row = height; row > 0; row--) {
    let s = modulo(sStart, ds), t = modulo(tStart, dt);
    for (let x = width; x > 0; x--) {
      const sample = subpixel ? bilinear(context, s, t) : context.input.pixels[(s >> 16) + (t >> 16) * width]!;
      context.output.pixels[output] = blend ? blendPixel(sample, context.input.pixels[output]!, 'average') : sample;
      output++; s = modulo(s + dsDx, ds); t = modulo(t + dtDx, dt);
    }
    sStart += dsDy; tStart += dtDy;
  }
}
function bilinear(context: AvsEffectContext, s: number, t: number): number {
  const x = s >> 16, y = t >> 16, fx = (s >> 8) & 255, fy = (t >> 8) & 255, width = context.input.width;
  const pixels = context.input.pixels, base = x + y * width;
  const weights = [table(255 - fx, 255 - fy), table(fx, 255 - fy), table(255 - fx, fy), table(fx, fy)];
  const samples = [pixels[base]!, pixels[base + 1]!, pixels[base + width]!, pixels[base + width + 1]!];
  return channels(samples, weights);
}

function interference(context: AvsEffectContext, points: readonly (readonly [number, number])[], alpha: number, rgb: boolean): void {
  const width = context.input.width, height = context.input.height;
  const input = context.input.pixels, output = context.output.pixels;
  const count = points.length;
  const offsetX = new Float64Array(count), offsetY = new Float64Array(count);
  for (let index = 0; index < count; index++) { offsetX[index] = points[index]![0]; offsetY[index] = points[index]![1]; }
  // table(channel, alpha) for every channel byte: the same expression, evaluated
  // once per frame instead of three times per point per pixel.
  const scaled = new Float64Array(256);
  let negative = false;
  for (let value = 0; value < 256; value++) { scaled[value] = table(value, alpha); if (scaled[value]! < 0) negative = true; }
  const separate = rgb && (count === 3 || count === 6);
  let integral = true;
  for (let index = 0; index < count; index++) if (!Number.isInteger(offsetX[index]) || !Number.isInteger(offsetY[index])) integral = false;
  // Saturating after every addition equals saturating the sum only when no
  // term is negative; otherwise the RGB path keeps its per-pixel order below.
  if (integral && !(separate && negative)) { interferenceSpans(context, offsetX, offsetY, scaled, separate); return; }
  if (separate) {
    // Point i feeds channel i % 3, saturating after every addition.
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        let blue = 0, green = 0, red = 0;
        for (let index = 0; index < count; index++) {
          const sx = x - offsetX[index]!, sy = y - offsetY[index]!;
          const pixel = sx >= 0 && sy >= 0 && sx < width && sy < height ? input[sx + sy * width]! : 0;
          const channel = index % 3;
          if (channel === 0) blue = Math.min(255, blue + scaled[pixel & 255]!);
          else if (channel === 1) green = Math.min(255, green + scaled[(pixel >>> 8) & 255]!);
          else red = Math.min(255, red + scaled[(pixel >>> 16) & 255]!);
        }
        output[row + x] = blue | (green << 8) | (red << 16);
      }
    }
    return;
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let red = 0, green = 0, blue = 0;
      for (let index = 0; index < count; index++) {
        const sx = x - offsetX[index]!, sy = y - offsetY[index]!;
        const pixel = sx >= 0 && sy >= 0 && sx < width && sy < height ? input[sx + sy * width]! : 0;
        blue += scaled[pixel & 255]!; green += scaled[(pixel >>> 8) & 255]!; red += scaled[(pixel >>> 16) & 255]!;
      }
      output[row + x] = Math.min(255, blue) | (Math.min(255, green) << 8) | (Math.min(255, red) << 16);
    }
  }
}

/**
 * interference() with each point applied to the row span where it lands inside
 * the frame. Per pixel the sums still add the points in index order; a point
 * outside the frame read pixel 0, whose scaled value is a zero, so skipping it
 * leaves every sum unchanged. Integer offsets only (the caller checks).
 */
function interferenceSpans(
  context: AvsEffectContext, offsetX: Float64Array, offsetY: Float64Array, scaled: Float64Array, separate: boolean,
): void {
  const width = context.input.width, height = context.input.height;
  const input = context.input.pixels, output = context.output.pixels;
  const count = offsetX.length;
  if (!separate) { interferenceRows(context, offsetX, offsetY, scaled); return; }
  const blueSum = new Float64Array(width), greenSum = new Float64Array(width), redSum = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    blueSum.fill(0); greenSum.fill(0); redSum.fill(0);
    for (let index = 0; index < count; index++) {
      const ox = offsetX[index]!, sy = y - offsetY[index]!;
      if (!(sy >= 0 && sy < height)) continue;
      const start = ox > 0 ? ox : 0;
      const end = ox < 0 ? width + ox : width;
      const base = sy * width - ox;
      const channel = separate ? index % 3 : -1;
      if (channel === -1) {
        for (let x = start; x < end; x++) {
          const pixel = input[base + x]!;
          blueSum[x] = blueSum[x]! + scaled[pixel & 255]!;
          greenSum[x] = greenSum[x]! + scaled[(pixel >>> 8) & 255]!;
          redSum[x] = redSum[x]! + scaled[(pixel >>> 16) & 255]!;
        }
      } else if (channel === 0) {
        for (let x = start; x < end; x++) blueSum[x] = blueSum[x]! + scaled[input[base + x]! & 255]!;
      } else if (channel === 1) {
        for (let x = start; x < end; x++) greenSum[x] = greenSum[x]! + scaled[(input[base + x]! >>> 8) & 255]!;
      } else {
        for (let x = start; x < end; x++) redSum[x] = redSum[x]! + scaled[(input[base + x]! >>> 16) & 255]!;
      }
    }
    const row = y * width;
    for (let x = 0; x < width; x++) {
      output[row + x] = Math.min(255, blueSum[x]!) | (Math.min(255, greenSum[x]!) << 8) | (Math.min(255, redSum[x]!) << 16);
    }
  }
}

/**
 * The summed (non-RGB) form row by row: the points whose row lands in the
 * frame are listed in index order, and between the largest left edge and the
 * smallest right edge every listed point reads inside the frame, so that
 * interior needs no per-point bounds test.
 */
function interferenceRows(
  context: AvsEffectContext, offsetX: Float64Array, offsetY: Float64Array, scaled: Float64Array,
): void {
  const width = context.input.width, height = context.input.height;
  const input = context.input.pixels, output = context.output.pixels;
  const count = offsetX.length;
  const bases = new Int32Array(count), lefts = new Int32Array(count), rights = new Int32Array(count);
  for (let y = 0; y < height; y++) {
    let valid = 0, interiorStart = 0, interiorEnd = width;
    for (let index = 0; index < count; index++) {
      const ox = offsetX[index]!, sy = y - offsetY[index]!;
      if (!(sy >= 0 && sy < height)) continue;
      const left = ox > 0 ? ox : 0, right = ox < 0 ? width + ox : width;
      bases[valid] = sy * width - ox; lefts[valid] = left; rights[valid] = right; valid++;
      if (left > interiorStart) interiorStart = left;
      if (right < interiorEnd) interiorEnd = right;
    }
    const row = y * width;
    if (interiorStart > width) interiorStart = width;
    if (interiorEnd < interiorStart) interiorEnd = interiorStart;
    for (let x = 0; x < width; x++) {
      if (x === interiorStart) {
        for (; x < interiorEnd; x++) {
          let blue = 0, green = 0, red = 0;
          for (let k = 0; k < valid; k++) {
            const pixel = input[bases[k]! + x]!;
            blue += scaled[pixel & 255]!; green += scaled[(pixel >>> 8) & 255]!; red += scaled[(pixel >>> 16) & 255]!;
          }
          output[row + x] = Math.min(255, blue) | (Math.min(255, green) << 8) | (Math.min(255, red) << 16);
        }
        if (x >= width) break;
      }
      let blue = 0, green = 0, red = 0;
      for (let k = 0; k < valid; k++) {
        if (x < lefts[k]! || x >= rights[k]!) continue;
        const pixel = input[bases[k]! + x]!;
        blue += scaled[pixel & 255]!; green += scaled[(pixel >>> 8) & 255]!; red += scaled[(pixel >>> 16) & 255]!;
      }
      output[row + x] = Math.min(255, blue) | (Math.min(255, green) << 8) | (Math.min(255, red) << 16);
    }
  }
}

function createFountain(rotation: number): FountainState {
  const length = 256 * 30;
  return { rotation, radius: new Float32Array(length), radialVelocity: new Float32Array(length), height: new Float32Array(length), heightVelocity: new Float32Array(length), axisX: new Float32Array(length), axisY: new Float32Array(length), color: new Uint32Array(length) };
}
function renderFountain(context: AvsEffectContext, state: FountainState, velocity: number, colors: readonly number[], tilt: number, sink?: AvsSimpleDrawSink): void {
  const columns = 30;
  for (let row = 254; row >= 0; row--) for (let column = 0; column < columns; column++) {
    const source = row * columns + column, target = source + columns, acceleration = 1.3 / (row + 100);
    state.radius[target] = state.radius[source]! + state.radialVelocity[source]!;
    state.heightVelocity[target] = state.heightVelocity[source]! + 0.05;
    state.radialVelocity[target] = state.radialVelocity[source]! + acceleration;
    state.height[target] = state.height[source]! + state.heightVelocity[target]!;
    state.axisX[target] = state.axisX[source]!; state.axisY[target] = state.axisY[source]!; state.color[target] = state.color[source]!;
  }
  const colorTable = fountainColors(colors);
  for (let column = 0; column < columns; column++) {
    let energy = Math.trunc((context.audio.waveform[0][column]! ^ 128) * 5 / 4) - 64;
    if (context.beat) energy += 128; energy = Math.min(255, energy);
    const radial = Math.abs(energy / 200) + 1, index = column;
    state.radius[index] = 1; state.height[index] = 250;
    state.heightVelocity[index] = -radial * (100 + (state.heightVelocity[index]! - state.heightVelocity[index]!)) / 100 * 2.8;
    state.color[index] = colorTable[Math.min(63, Math.trunc(energy / 4))] ?? 0;
    const angle = column * Math.PI * 2 / columns; state.axisX[index] = Math.sin(angle); state.axisY[index] = Math.cos(angle); state.radialVelocity[index] = 0;
  }
  const rotateZ = rotationMatrix(2, state.rotation), rotateY = rotationMatrix(1, tilt), translated = translationMatrix(0, -20, 400);
  const matrix = multiplyMatrices(multiplyMatrices(rotateZ, rotateY), translated);
  const projection = Math.min(context.input.width * 440 / 640, context.input.height * 440 / 480);
  for (let index = 0; index < state.radius.length; index++) {
    const [x, y, z] = applyMatrix(matrix, state.axisX[index]! * state.radius[index]!, state.height[index]!, state.axisY[index]! * state.radius[index]!);
    const scale = projection / z; if (scale <= 1e-7) continue;
    const px = Math.trunc(x * scale) + Math.trunc(context.input.width / 2), py = Math.trunc(y * scale) + Math.trunc(context.input.height / 2);
    if (px >= 0 && py >= 0 && px < context.input.width && py < context.input.height) { const at = px + py * context.input.width; if (sink) sink.point(at, state.color[index]!, context.line.blendMode, context.line.adjustableAlpha); else context.input.pixels[at] = blendLine(state.color[index]!, context.input.pixels[at]!, context.line.blendMode, context.line.adjustableAlpha); }
  }
  state.rotation += velocity / 5; if (state.rotation >= 360) state.rotation -= 360; if (state.rotation < 0) state.rotation += 360;
}
function fountainColors(colors: readonly number[]): Uint32Array {
  const tableOut = new Uint32Array(64);
  for (let segment = 0; segment < 4; segment++) for (let step = 0; step < 16; step++) tableOut[segment * 16 + step] = mixColor(colors[segment]!, colors[segment + 1]!, step, 16);
  return tableOut;
}
function readFiveColors(context: AvsEffectContext): number[] { const defaults = [0x1c6b18, 0xff0a23, 0x2a1d74, 0x9036d9, 0x6b88ff]; return defaults.map((fallback, index) => int(context, 4 + index * 4, fallback) & 0xffffff); }

function rotationMatrix(axis: number, degrees: number): number[] { const m = new Array<number>(16).fill(0), m1 = axis % 3, m2 = (m1 + 1) % 3, c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180); m[(axis - 1) * 4 + axis - 1] = 1; m[15] = 1; m[m1 * 4 + m1] = c; m[m1 * 4 + m2] = s; m[m2 * 4 + m2] = c; m[m2 * 4 + m1] = -s; return m; }
function translationMatrix(x: number, y: number, z: number): number[] { return [1,0,0,x, 0,1,0,y, 0,0,1,z, 0,0,0,1]; }
function multiplyMatrices(destination: readonly number[], source: readonly number[]): number[] { const out = new Array<number>(16); for (let row = 0; row < 4; row++) for (let column = 0; column < 4; column++) out[row * 4 + column] = source[row * 4]! * destination[column]! + source[row * 4 + 1]! * destination[4 + column]! + source[row * 4 + 2]! * destination[8 + column]! + source[row * 4 + 3]! * destination[12 + column]!; return out; }
function applyMatrix(m: readonly number[], x: number, y: number, z: number): readonly [number, number, number] { return [x*m[0]!+y*m[1]!+z*m[2]!+m[3]!, x*m[4]!+y*m[5]!+z*m[6]!+m[7]!, x*m[8]!+y*m[9]!+z*m[10]!+m[11]!]; }
function channels(samples: readonly number[], weights: readonly number[]): number { let out = 0; for (let channel = 0; channel < 3; channel++) { let value = 0; for (let i = 0; i < 4; i++) value += table((samples[i]! >>> (channel * 8)) & 255, weights[i]!); out |= (value & 255) << (channel * 8); } return out; }
function mixColor(a: number, b: number, numerator: number, denominator: number): number { let out = 0; for (let channel = 0; channel < 3; channel++) out |= Math.trunc((((a >>> (channel*8))&255)*(denominator-numerator)+((b >>> (channel*8))&255)*numerator)/denominator) << (channel*8); return out; }
function table(x: number, y: number): number { return Math.trunc(x / 255 * y); }
function modulo(value: number, divisor: number): number { const result = value % divisor; return result < 0 ? result + divisor : result; }
function int(context: AvsEffectContext, offset: number, fallback: number): number { return offset + 4 <= context.component.payload.length ? new DataView(context.component.payload.buffer, context.component.payload.byteOffset, context.component.payload.byteLength).getInt32(offset, true) : fallback; }
function float(context: AvsEffectContext, offset: number, fallback: number): number { return offset + 4 <= context.component.payload.length ? new DataView(context.component.payload.buffer, context.component.payload.byteOffset, context.component.payload.byteLength).getFloat32(offset, true) : fallback; }
