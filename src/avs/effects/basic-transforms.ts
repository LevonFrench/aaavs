import { AvsEffectRegistry, type AvsEffectContext } from '../executor.ts';
import { blendPixel } from '../framebuffer.ts';
import { decodeRemasteredColorFade, RemasteredColorFadeState } from '../remastered-color-fade.ts';

interface OnBeatClearState { beats: number; quiet: number }
interface InterleaveState { x: number; y: number }
interface MosaicState { quality: number; remaining: number }

/** Small source-grounded AVS transforms whose payloads are fixed int32 fields. */
export function registerAvsBasicTransforms(registry = new AvsEffectRegistry()): AvsEffectRegistry {
  const clears = new Map<string, OnBeatClearState>();
  const interleaves = new Map<string, InterleaveState>();
  const mosaics = new Map<string, MosaicState>();
  const colorFades = new Map<string, RemasteredColorFadeState>();
  const waterFrames = new Map<string, Uint32Array>();

  // Render / OnBeat Clear (ID 5, r_nfclr.cpp).
  registry.registerBuiltin(5, (context) => {
    if (context.preinit) return;
    const color = int(context, 0, 0xffffff) & 0xffffff;
    const average = int(context, 4, 0) !== 0;
    const every = int(context, 8, 1);
    let state = clears.get(context.component.path);
    if (!state) { state = { beats: 0, quiet: 0 }; clears.set(context.component.path, state); }
    if (context.beat) {
      if (every !== 0 && ++state.beats >= every) {
        state.beats = 0; state.quiet = 0;
        if (average) for (let i = 0; i < context.input.pixels.length; i++) {
          context.input.pixels[i] = blendPixel(color, context.input.pixels[i]!, 'average');
        }
        else context.input.clear(color);
      }
    } else if (++state.quiet >= every) state.quiet = 0;
  });

  // Trans / Colorfade (ID 11, r_colorfade.cpp).
  registry.registerBuiltin(11, (context) => {
    if (context.preinit) return;
    const enabled = int(context, 0, 1);
    if (enabled === 0) return;
    let state = colorFades.get(context.component.path);
    if (!state) { state = new RemasteredColorFadeState(context.component); colorFades.set(context.component.path, state); }
    const [first, second, third] = state.update(context.beat, decodeRemasteredColorFade(context.component.payload));
    const table = [[third, second, first], [second, first, third], [first, third, second], [third, third, third]];
    // clampByte(channel + offset) for every (category, channel, byte), so the
    // per-pixel work is the category test and three reads (a NaN clamp
    // stores 0, the value it contributed to the packed word before).
    const clamped = new Uint8Array(4 * 3 * 256);
    for (let category = 0; category < 4; category++) {
      for (let channel = 0; channel < 3; channel++) {
        const offset = table[category]![channel]!;
        const base = (category * 3 + channel) * 256;
        for (let value = 0; value < 256; value++) clamped[base + value] = clampByte(value + offset);
      }
    }
    const pixels = context.input.pixels;
    const length = pixels.length;
    for (let i = 0; i < length; i++) {
      const pixel = pixels[i]!;
      const low = pixel & 255, middle = (pixel >>> 8) & 255, high = (pixel >>> 16) & 255;
      const x = middle - high;
      const y = high - low;
      const base = (x > 0 && x > -y ? 0 : y < 0 && x < -y ? 1 : x < 0 && y > 0 ? 2 : 3) * 768;
      pixels[i] = clamped[base + low]! | (clamped[base + 256 + middle]! << 8) | (clamped[base + 512 + high]! << 16);
    }
  });

  // Trans / Color Clip (ID 12, r_contrast.cpp).
  registry.registerBuiltin(12, (context) => {
    if (context.preinit) return;
    const mode = int(context, 0, 1);
    if (mode === 0) return;
    const source = int(context, 4, 0x202020) & 0xffffff;
    const replacement = int(context, 8, source) & 0xffffff;
    const distanceSquared = Math.pow(int(context, 12, 10) * 2, 2);
    const sr = source & 255, sg = (source >>> 8) & 255, sb = (source >>> 16) & 255;
    const pixels = context.input.pixels;
    const length = pixels.length;
    // One loop per mode (a frame constant).
    if (mode === 1) {
      for (let i = 0; i < length; i++) {
        const pixel = pixels[i]!;
        if ((pixel & 255) <= sr && ((pixel >>> 8) & 255) <= sg && ((pixel >>> 16) & 255) <= sb) pixels[i] = replacement;
      }
    } else if (mode === 2) {
      for (let i = 0; i < length; i++) {
        const pixel = pixels[i]!;
        if ((pixel & 255) >= sr && ((pixel >>> 8) & 255) >= sg && ((pixel >>> 16) & 255) >= sb) pixels[i] = replacement;
      }
    } else {
      // Math.pow(channel - reference, 2) for every byte: the same values.
      const squares = new Float64Array(3 * 256);
      for (let value = 0; value < 256; value++) {
        squares[value] = Math.pow(value - sr, 2);
        squares[256 + value] = Math.pow(value - sg, 2);
        squares[512 + value] = Math.pow(value - sb, 2);
      }
      for (let i = 0; i < length; i++) {
        const pixel = pixels[i]!;
        if (squares[pixel & 255]! + squares[256 + ((pixel >>> 8) & 255)]! + squares[512 + ((pixel >>> 16) & 255)]! <= distanceSquared) {
          pixels[i] = replacement;
        }
      }
    }
  });

  // Trans / Water (ID 20, r_water.cpp): discrete wave equation per channel.
  registry.registerBuiltin(20, (context) => {
    if (context.preinit || int(context, 0, 1) === 0) return;
    const { width, height } = context.input;
    const source = context.input.pixels;
    const destination = context.output.pixels;
    let previous = waterFrames.get(context.component.path);
    if (!previous || previous.length !== source.length) {
      previous = new Uint32Array(source.length);
      waterFrames.set(context.component.path, previous);
    }

    // Separate corners, edges, and interior so the 230k-pixel hot loop has no
    // coordinate tests and creates no neighbor arrays/iterators. The packed
    // helpers preserve the native per-channel sums, truncation, and clamp.
    destination[0] = water2(source[1]!, source[width]!, previous[0]!);
    for (let x = 1; x < width - 1; x++) {
      destination[x] = water3(source[x - 1]!, source[x + 1]!, source[width + x]!, previous[x]!);
    }
    const topRight = width - 1;
    destination[topRight] = water2(source[topRight - 1]!, source[topRight + width]!, previous[topRight]!);

    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      destination[row] = water3(source[row + 1]!, source[row - width]!, source[row + width]!, previous[row]!);
      for (let x = 1; x < width - 1; x++) {
        const index = row + x;
        destination[index] = water4(
          source[index - 1]!, source[index + 1]!, source[index - width]!, source[index + width]!, previous[index]!,
        );
      }
      const right = row + width - 1;
      destination[right] = water3(
        source[right - 1]!, source[right - width]!, source[right + width]!, previous[right]!,
      );
    }

    const bottom = (height - 1) * width;
    destination[bottom] = water2(source[bottom + 1]!, source[bottom - width]!, previous[bottom]!);
    for (let x = 1; x < width - 1; x++) {
      const index = bottom + x;
      destination[index] = water3(
        source[index - 1]!, source[index + 1]!, source[index - width]!, previous[index]!,
      );
    }
    const final = source.length - 1;
    destination[final] = water2(source[final - 1]!, source[final - width]!, previous[final]!);
    previous.set(source);
    return { swap: true };
  });

  // Trans / Interleave (ID 23, r_interleave.cpp).
  registry.registerBuiltin(23, (context) => {
    if (context.preinit || int(context, 0, 1) === 0) return;
    const normalX = int(context, 4, 1);
    const normalY = int(context, 8, 1);
    const color = int(context, 12, 0) & 0xffffff;
    const additive = int(context, 16, 0) !== 0;
    const average = int(context, 20, 0) !== 0;
    const onBeat = int(context, 24, 0) !== 0;
    const beatX = int(context, 28, normalX);
    const beatY = int(context, 32, normalY);
    const duration = int(context, 36, 4);
    let state = interleaves.get(context.component.path);
    if (!state) { state = { x: normalX, y: normalY }; interleaves.set(context.component.path, state); }
    const smoothing = (duration + 448) / 512;
    state.x = state.x * smoothing + normalX * (1 - smoothing);
    state.y = state.y * smoothing + normalY * (1 - smoothing);
    if (context.beat && onBeat) { state.x = beatX; state.y = beatY; }
    const blockX = Math.trunc(state.x);
    const blockY = Math.trunc(state.y);
    if (blockX < 0 || blockY < 0) return;
    let vertical = blockY === 0;
    let yPhase = blockY > 0 ? context.input.height % blockY / 2 : 0;
    const xOffset = blockX > 0 ? Math.trunc((context.input.width % blockX) / 2) : 0;
    const { width, height } = context.input;
    const pixels = context.input.pixels;
    // blendPixel(color, destination, mode) with the mode resolved once.
    const blendMode = additive ? 1 : average ? 2 : 0;
    const colorBlue = color & 255, colorGreen = (color >>> 8) & 255, colorRed = (color >>> 16) & 255;
    const colorHalf = (color >>> 1) & 0x007f7f7f;
    for (let y = 0; y < height; y++) {
      if (blockY > 0 && ++yPhase >= blockY) { vertical = !vertical; yPhase = 0; }
      let horizontal = false;
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const selected = !vertical || (blockX > 0 && !horizontal);
        if (selected) {
          const index = x + row;
          if (blendMode === 0) pixels[index] = color;
          else {
            const destination = pixels[index]!;
            if (blendMode === 2) pixels[index] = colorHalf + ((destination >>> 1) & 0x007f7f7f);
            else {
              let blue = colorBlue + (destination & 255);
              let green = colorGreen + ((destination >>> 8) & 255);
              let red = colorRed + ((destination >>> 16) & 255);
              if (blue > 255) blue = 255;
              if (green > 255) green = 255;
              if (red > 255) red = 255;
              pixels[index] = blue | (green << 8) | (red << 16);
            }
          }
        }
        if (blockX > 0 && ((x + xOffset + 1) % blockX) === 0) horizontal = !horizontal;
      }
    }
  });

  // Trans / Mosaic (ID 30, r_mosaic.cpp).
  registry.registerBuiltin(30, (context) => {
    if (context.preinit || int(context, 0, 1) === 0) return;
    const quality = int(context, 4, 50);
    const beatQuality = int(context, 8, quality);
    const additive = int(context, 12, 0) !== 0;
    const average = int(context, 16, 0) !== 0;
    const onBeat = int(context, 20, 0) !== 0;
    const duration = Math.max(1, int(context, 24, 15));
    let state = mosaics.get(context.component.path);
    if (!state) { state = { quality, remaining: 0 }; mosaics.set(context.component.path, state); }
    if (onBeat && context.beat) { state.quality = beatQuality; state.remaining = duration; }
    else if (state.remaining === 0) state.quality = quality;
    if (state.quality < 100 && state.quality > 0) {
      mosaic(context, state.quality, additive, average);
      if (state.remaining > 0) {
        state.remaining--;
        if (state.remaining > 0) {
          const step = Math.trunc(Math.abs(quality - beatQuality) / duration);
          state.quality += step * (beatQuality > quality ? -1 : 1);
        }
      }
      return { swap: true };
    }
    if (state.remaining > 0) state.remaining--;
  });
  return registry;
}

function water2(a: number, b: number, previous: number): number {
  return waterChannels(
    (a & 255) + (b & 255),
    ((a >>> 8) & 255) + ((b >>> 8) & 255),
    ((a >>> 16) & 255) + ((b >>> 16) & 255),
    previous,
  );
}

function water3(a: number, b: number, c: number, previous: number): number {
  return waterChannels(
    ((a & 255) + (b & 255) + (c & 255)) >> 1,
    (((a >>> 8) & 255) + ((b >>> 8) & 255) + ((c >>> 8) & 255)) >> 1,
    (((a >>> 16) & 255) + ((b >>> 16) & 255) + ((c >>> 16) & 255)) >> 1,
    previous,
  );
}

function water4(a: number, b: number, c: number, d: number, previous: number): number {
  return waterChannels(
    ((a & 255) + (b & 255) + (c & 255) + (d & 255)) >> 1,
    (((a >>> 8) & 255) + ((b >>> 8) & 255) + ((c >>> 8) & 255) + ((d >>> 8) & 255)) >> 1,
    (((a >>> 16) & 255) + ((b >>> 16) & 255) + ((c >>> 16) & 255) + ((d >>> 16) & 255)) >> 1,
    previous,
  );
}

function waterChannels(low: number, middle: number, high: number, previous: number): number {
  return clampByte(low - (previous & 255))
    | (clampByte(middle - ((previous >>> 8) & 255)) << 8)
    | (clampByte(high - ((previous >>> 16) & 255)) << 16);
}

function mosaic(context: AvsEffectContext, quality: number, additive: boolean, average: boolean): void {
  const { width, height } = context.input;
  const incrementX = Math.trunc(width * 65536 / quality);
  const incrementY = Math.trunc(height * 65536 / quality);
  let sourceY = incrementY >> 17;
  let yPosition = 0;
  for (let y = 0; y < height; y++) {
    let sourceX = incrementX >> 17;
    let xPosition = 0;
    let sampled = context.input.pixels[Math.min(height - 1, sourceY) * width + Math.min(width - 1, sourceX)]!;
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      context.output.pixels[index] = additive
        ? blendPixel(sampled, context.input.pixels[index]!, 'additive')
        : average ? blendPixel(sampled, context.input.pixels[index]!, 'average') : sampled;
      xPosition += 65536;
      if (xPosition >= incrementX) {
        sourceX += xPosition >> 16;
        xPosition -= incrementX;
        if (sourceX < width) sampled = context.input.pixels[Math.min(height - 1, sourceY) * width + sourceX]!;
      }
    }
    yPosition += 65536;
    if (yPosition >= incrementY) { sourceY += yPosition >> 16; yPosition -= incrementY; }
  }
}

function int(context: AvsEffectContext, offset: number, fallback: number): number {
  if (offset + 4 > context.component.payload.length) return fallback;
  return new DataView(
    context.component.payload.buffer,
    context.component.payload.byteOffset,
    context.component.payload.byteLength,
  ).getInt32(offset, true);
}
function clampByte(value: number): number { return value < 0 ? 0 : value > 255 ? 255 : Math.trunc(value); }
