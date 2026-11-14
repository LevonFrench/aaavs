import {
  AVS_EXACT_BLITTER_FEEDBACK_WGSL, AVS_EXACT_BLUR_WGSL, AVS_EXACT_MOVEMENT_WGSL,
  AVS_EXACT_ROTO_BLITTER_WGSL, buildExactAvsPointwiseWgsl,
  type ExactAvsPointwiseOperation,
} from '../src/avs/gpu-frame-graph.ts';
import {
  buildStaticAvsMovementGpuMap, type AvsMovementConfig,
} from '../src/avs/effects/movement.ts';
import {
  buildStaticAvsBlitterFeedbackGpuParams, buildStaticAvsRotoBlitterGpuParams,
  type AvsBlitterFeedbackConfig, type AvsRotoBlitterConfig,
} from '../src/avs/effects/blitter-gpu.ts';

const operations: readonly ExactAvsPointwiseOperation[] = [
  { kind: 'fade', fade: 13, target: 0x102030 },
  { kind: 'invert' },
  { kind: 'fast-brightness', direction: 1 },
  { kind: 'color-clip', mode: 3, source: 0x405060, replacement: 0xa0b0c0, distanceSquared: 3136 },
  {
    kind: 'brightness', additive: false, average: true,
    redMultiplier: multiplier(1024), greenMultiplier: multiplier(-768), blueMultiplier: multiplier(384),
    reference: 0x8090a0, exclude: true, distance: 11,
  },
];

void run().then(
  message => finish('pass', message),
  error => finish('fail', error instanceof Error ? error.stack ?? error.message : String(error)),
);

async function run(): Promise<string> {
  if (!navigator.gpu) throw new Error('navigator.gpu unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU adapter unavailable');
  const device = await adapter.requestDevice();
  const length = 65_537;
  const source = deterministicPixels(length, 0x47505534);
  const expected = source.map(pixel => operations.reduce(applyPointwise, pixel));
  const bytes = source.byteLength;
  const input = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const output = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const readback = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    device.pushErrorScope('validation');
    const module = device.createShaderModule({ code: buildExactAvsPointwiseWgsl(operations) });
    const compilation = await module.getCompilationInfo();
    const shaderErrors = compilation.messages.filter(message => message.type === 'error');
    if (shaderErrors.length > 0) {
      throw new Error(shaderErrors.map(message =>
        `${message.lineNum}:${message.linePos} ${message.message}`,
      ).join('\n'));
    }
    const pipeline = await device.createComputePipelineAsync({
      layout: 'auto', compute: { module, entryPoint: 'pointwise_main' },
    });
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: input } },
        { binding: 1, resource: { buffer: output } },
      ],
    });
    const validation = await device.popErrorScope();
    if (validation) throw new Error(`WebGPU validation: ${validation.message}`);
    device.queue.writeBuffer(input, 0, source);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(length / 256));
    pass.end();
    encoder.copyBufferToBuffer(output, 0, readback, 0, bytes);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const actual = new Uint32Array(readback.getMappedRange());
    for (let index = 0; index < length; index++) {
      if (actual[index] !== expected[index]) {
        throw new Error(
          `pixel ${index}: GPU 0x${actual[index]!.toString(16)} != CPU 0x${expected[index]!.toString(16)}`,
        );
      }
    }
    readback.unmap();

    const blurWidth = 17, blurHeight = 11, blurLength = blurWidth * blurHeight;
    const blurSource = deterministicPixels(blurLength, 0x424c5552);
    const blurExpected = emulateHeavyBlur(blurSource, blurWidth, blurHeight, true);
    const params = device.createBuffer({
      size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    try {
      device.pushErrorScope('validation');
      const blurModule = device.createShaderModule({ code: AVS_EXACT_BLUR_WGSL });
      const blurCompilation = await blurModule.getCompilationInfo();
      const blurErrors = blurCompilation.messages.filter(message => message.type === 'error');
      if (blurErrors.length > 0) {
        throw new Error(blurErrors.map(message => `${message.lineNum}:${message.linePos} ${message.message}`).join('\n'));
      }
      const blurPipeline = await device.createComputePipelineAsync({
        layout: 'auto', compute: { module: blurModule, entryPoint: 'blur_main' },
      });
      const blurGroup = device.createBindGroup({
        layout: blurPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: input } },
          { binding: 1, resource: { buffer: output } },
          { binding: 2, resource: { buffer: params } },
        ],
      });
      const blurValidation = await device.popErrorScope();
      if (blurValidation) throw new Error(`WebGPU Blur validation: ${blurValidation.message}`);
      device.queue.writeBuffer(input, 0, blurSource);
      device.queue.writeBuffer(params, 0, new Uint32Array([blurWidth, blurHeight, 3, 1]));
      const blurEncoder = device.createCommandEncoder();
      const blurPass = blurEncoder.beginComputePass();
      blurPass.setPipeline(blurPipeline); blurPass.setBindGroup(0, blurGroup);
      blurPass.dispatchWorkgroups(Math.ceil(blurLength / 256)); blurPass.end();
      blurEncoder.copyBufferToBuffer(output, 0, readback, 0, blurSource.byteLength);
      device.queue.submit([blurEncoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const blurActual = new Uint32Array(readback.getMappedRange(), 0, blurLength);
      for (let index = 0; index < blurLength; index++) {
        if (blurActual[index] !== blurExpected[index]) {
          throw new Error(
            `Blur pixel ${index}: GPU 0x${blurActual[index]!.toString(16)} != CPU 0x${blurExpected[index]!.toString(16)}`,
          );
        }
      }
    } finally {
      params.destroy();
    }
    if (readback.mapState === 'mapped') readback.unmap();

    const movementWidth = 23, movementHeight = 13, movementLength = movementWidth * movementHeight;
    const movementSource = deterministicPixels(movementLength, 0x4d4f5645);
    const movementConfig: AvsMovementConfig = {
      effect: 3, expression: '', blend: true, sourceMapped: 0,
      rectangular: false, subpixel: true, wrap: false,
    };
    const movement = buildStaticAvsMovementGpuMap(movementConfig, movementWidth, movementHeight);
    if (!movement) throw new Error('static Movement map unexpectedly ineligible');
    const movementExpected = emulateMovement(movementSource, movementWidth, movement);
    const mapBuffer = device.createBuffer({
      size: movement.packedCoordinates.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const movementParams = device.createBuffer({
      size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    try {
      device.pushErrorScope('validation');
      const movementModule = device.createShaderModule({ code: AVS_EXACT_MOVEMENT_WGSL });
      const movementCompilation = await movementModule.getCompilationInfo();
      const movementErrors = movementCompilation.messages.filter(message => message.type === 'error');
      if (movementErrors.length > 0) {
        throw new Error(movementErrors.map(message => `${message.lineNum}:${message.linePos} ${message.message}`).join('\n'));
      }
      const movementPipeline = await device.createComputePipelineAsync({
        layout: 'auto', compute: { module: movementModule, entryPoint: 'movement_main' },
      });
      const movementGroup = device.createBindGroup({
        layout: movementPipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: input } }, { binding: 1, resource: { buffer: output } },
          { binding: 2, resource: { buffer: mapBuffer } }, { binding: 3, resource: { buffer: movementParams } },
        ],
      });
      const movementValidation = await device.popErrorScope();
      if (movementValidation) throw new Error(`WebGPU Movement validation: ${movementValidation.message}`);
      device.queue.writeBuffer(input, 0, movementSource);
      device.queue.writeBuffer(mapBuffer, 0, movement.packedCoordinates);
      device.queue.writeBuffer(movementParams, 0, new Uint32Array([
        movementWidth, movementLength, movement.bilinear ? 1 : 0, movement.blend ? 1 : 0,
      ]));
      const movementEncoder = device.createCommandEncoder();
      const movementPass = movementEncoder.beginComputePass();
      movementPass.setPipeline(movementPipeline); movementPass.setBindGroup(0, movementGroup);
      movementPass.dispatchWorkgroups(Math.ceil(movementLength / 256)); movementPass.end();
      movementEncoder.copyBufferToBuffer(output, 0, readback, 0, movementSource.byteLength);
      device.queue.submit([movementEncoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const movementActual = new Uint32Array(readback.getMappedRange(), 0, movementLength);
      for (let index = 0; index < movementLength; index++) {
        if (movementActual[index] !== movementExpected[index]) {
          throw new Error(
            `Movement pixel ${index}: GPU 0x${movementActual[index]!.toString(16)} != ` +
            `CPU 0x${movementExpected[index]!.toString(16)}`,
          );
        }
      }
    } finally {
      mapBuffer.destroy(); movementParams.destroy();
    }
    if (readback.mapState === 'mapped') readback.unmap();

    const rotoWidth = 31, rotoHeight = 17, rotoLength = rotoWidth * rotoHeight;
    const rotoSource = deterministicPixels(rotoLength, 0x524f544f);
    const rotoConfig: AvsRotoBlitterConfig = {
      zoom: 40, direction: 18, blend: true, beatReverse: false,
      beatSpeed: 0, beatZoom: 31, beatScale: false, subpixel: true,
    };
    const roto = buildStaticAvsRotoBlitterGpuParams(rotoConfig, rotoWidth, rotoHeight);
    if (!roto) throw new Error('static Roto Blitter unexpectedly ineligible');
    await runPackedShaderDifferential(
      device, input, output, readback, AVS_EXACT_ROTO_BLITTER_WGSL, 'roto_blitter_main',
      rotoSource, emulateRotoBlitter(rotoSource, roto), new Int32Array([
        roto.width, roto.height, roto.pixels, roto.ds, roto.dt, roto.dsDx, roto.dsDy,
        roto.dtDx, roto.dtDy, roto.sStart, roto.tStart, roto.subpixel ? 1 : 0, roto.blend ? 1 : 0, 0, 0, 0,
      ]), 'Roto Blitter',
    );

    const blitterWidth = 29, blitterHeight = 17, blitterLength = blitterWidth * blitterHeight;
    const blitterSource = deterministicPixels(blitterLength, 0x424c4954);
    const blitterConfig: AvsBlitterFeedbackConfig = {
      scale: 30, beatScale: 30, blend: true, changeOnBeat: false, subpixel: false,
    };
    const blitter = buildStaticAvsBlitterFeedbackGpuParams(blitterConfig, blitterWidth, blitterHeight);
    if (!blitter) throw new Error('static Blitter Feedback unexpectedly ineligible');
    await runPackedShaderDifferential(
      device, input, output, readback, AVS_EXACT_BLITTER_FEEDBACK_WGSL, 'blitter_feedback_main',
      blitterSource, emulateBlitterFeedback(blitterSource, blitter), new Int32Array([
        blitter.width, blitter.height, blitter.pixels, blitter.mode, blitter.step,
        blitter.startX, blitter.startY, blitter.regionWidth, blitter.regionHeight,
        blitter.blend ? 1 : 0, blitter.subpixel ? 1 : 0, 0,
      ]), 'Blitter Feedback',
    );
    return `${length} packed pointwise pixels + ${blurLength} Blur pixels + ` +
      `${movementLength} Movement + ${rotoLength} Roto Blitter + ${blitterLength} Blitter Feedback pixels, ` +
      `${operations.length} fused operations, byte-exact`;
  } finally {
    if (readback.mapState === 'mapped') readback.unmap();
    input.destroy(); output.destroy(); readback.destroy(); device.destroy();
  }
}

async function runPackedShaderDifferential(
  device: GPUDevice, input: GPUBuffer, output: GPUBuffer, readback: GPUBuffer,
  shader: string, entryPoint: string, source: Uint32Array, expected: Uint32Array,
  values: Int32Array, label: string,
): Promise<void> {
  const params = device.createBuffer({ size: values.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  try {
    device.pushErrorScope('validation');
    const module = device.createShaderModule({ label, code: shader });
    const compilation = await module.getCompilationInfo();
    const errors = compilation.messages.filter(message => message.type === 'error');
    if (errors.length > 0) {
      throw new Error(errors.map(message => `${message.lineNum}:${message.linePos} ${message.message}`).join('\n'));
    }
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: input } }, { binding: 1, resource: { buffer: output } },
      { binding: 2, resource: { buffer: params } },
    ] });
    const validation = await device.popErrorScope();
    if (validation) throw new Error(`WebGPU ${label} validation: ${validation.message}`);
    device.queue.writeBuffer(input, 0, source); device.queue.writeBuffer(params, 0, values);
    const encoder = device.createCommandEncoder(); const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(source.length / 256)); pass.end();
    encoder.copyBufferToBuffer(output, 0, readback, 0, source.byteLength);
    device.queue.submit([encoder.finish()]); await readback.mapAsync(GPUMapMode.READ);
    const actual = new Uint32Array(readback.getMappedRange(), 0, source.length);
    for (let index = 0; index < source.length; index++) if (actual[index] !== expected[index]) {
      throw new Error(`${label} pixel ${index}: GPU 0x${actual[index]!.toString(16)} != CPU 0x${expected[index]!.toString(16)}`);
    }
    readback.unmap();
  } finally {
    if (readback.mapState === 'mapped') readback.unmap();
    params.destroy();
  }
}

function emulateRotoBlitter(
  source: Uint32Array,
  affine: NonNullable<ReturnType<typeof buildStaticAvsRotoBlitterGpuParams>>,
): Uint32Array {
  const output = new Uint32Array(source.length);
  const modulo = (value: number, divisor: number): number => { const result = value % divisor; return result < 0 ? result + divisor : result; };
  const table = (first: number, second: number): number => Math.trunc((first / 255) * second);
  for (let index = 0; index < source.length; index++) {
    const x = index % affine.width, y = Math.trunc(index / affine.width);
    const s = modulo(affine.sStart + y * affine.dsDy + x * affine.dsDx, affine.ds);
    const t = modulo(affine.tStart + y * affine.dtDy + x * affine.dtDx, affine.dt);
    const offset = (s >> 16) + (t >> 16) * affine.width;
    let sampled = source[offset]!;
    if (affine.subpixel) {
      const fx = (s >> 8) & 255, fy = (t >> 8) & 255;
      const weights = [table(255 - fx, 255 - fy), table(fx, 255 - fy), table(255 - fx, fy), table(fx, fy)];
      const pixels = [source[offset]!, source[offset + 1]!, source[offset + affine.width]!, source[offset + affine.width + 1]!];
      const channel = (shift: number): number => pixels.reduce((sum, pixel, sample) => sum + table((pixel >>> shift) & 255, weights[sample]!), 0) & 255;
      sampled = channel(0) | (channel(8) << 8) | (channel(16) << 16);
    }
    output[index] = affine.blend ? ((source[index]! >>> 1) & 0x007f7f7f) + ((sampled >>> 1) & 0x007f7f7f) : sampled;
  }
  return output;
}

function emulateBlitterFeedback(
  source: Uint32Array,
  blitter: NonNullable<ReturnType<typeof buildStaticAvsBlitterFeedbackGpuParams>>,
): Uint32Array {
  const output = source.slice();
  const nearest = (linear: number): number => linear >= 0 && linear < source.length ? source[linear]! : 0;
  for (let index = 0; index < source.length; index++) {
    const x = index % blitter.width, y = Math.trunc(index / blitter.width);
    if (blitter.mode === 2) {
      const localX = x - blitter.startX, localY = y - blitter.startY;
      if (localX < 0 || localY < 0 || localX >= blitter.regionWidth || localY >= blitter.regionHeight) continue;
      const extra = blitter.blend ? Math.trunc(localX / 4) * blitter.step : 0;
      const sampled = nearest(((32_768 + localY * blitter.step) >> 16) * blitter.width + ((32_768 + localX * blitter.step + extra) >> 16));
      output[index] = blitter.blend ? ((source[index]! >>> 1) & 0x007f7f7f) + ((sampled >>> 1) & 0x007f7f7f) : sampled;
      continue;
    }
    const extra = blitter.blend && !blitter.subpixel ? Math.trunc(x / 4) * blitter.step : 0;
    const fixedX = blitter.startX + x * blitter.step + extra, fixedY = blitter.startY + y * blitter.step;
    const sampled = nearest((fixedY >> 16) * blitter.width + (fixedX >> 16));
    output[index] = blitter.blend ? ((source[index]! >>> 1) & 0x007f7f7f) + ((sampled >>> 1) & 0x007f7f7f) : sampled;
  }
  return output;
}

function applyPointwise(pixel: number, operation: ExactAvsPointwiseOperation): number {
  pixel &= 0x00ffffff;
  const pack = (low: number, middle: number, high: number): number =>
    (low & 255) | ((middle & 255) << 8) | ((high & 255) << 16);
  const values = (): [number, number, number] => [pixel & 255, (pixel >>> 8) & 255, (pixel >>> 16) & 255];
  const clamp = (value: number): number => value < 0 ? 0 : value > 255 ? 255 : Math.trunc(value);
  switch (operation.kind) {
    case 'fade': {
      const approach = (value: number, target: number): number => value <= target - operation.fade
        ? (value + operation.fade) & 255 : value >= target + operation.fade
          ? (value - operation.fade) & 255 : target;
      const [low, middle, high] = values();
      return pack(
        approach(low, operation.target & 255),
        approach(middle, (operation.target >>> 8) & 255),
        approach(high, (operation.target >>> 16) & 255),
      );
    }
    case 'invert': return pixel ^ 0x00ffffff;
    case 'fast-brightness': {
      if (operation.direction === 1) return (pixel >>> 1) & 0x007f7f7f;
      const [low, middle, high] = values();
      return pack(clamp(low * 2), clamp(middle * 2), clamp(high * 2));
    }
    case 'color-clip': {
      const [low, middle, high] = values();
      const sl = operation.source & 255, sm = (operation.source >>> 8) & 255, sh = (operation.source >>> 16) & 255;
      const match = operation.mode === 1 ? low <= sl && middle <= sm && high <= sh
        : operation.mode === 2 ? low >= sl && middle >= sm && high >= sh
          : (low - sl) ** 2 + (middle - sm) ** 2 + (high - sh) ** 2 <= operation.distanceSquared;
      return match ? operation.replacement : pixel;
    }
    case 'brightness': {
      const [low, middle, high] = values();
      if (operation.exclude
        && Math.abs(low - (operation.reference & 255)) <= operation.distance
        && Math.abs(middle - ((operation.reference >>> 8) & 255)) <= operation.distance
        && Math.abs(high - ((operation.reference >>> 16) & 255)) <= operation.distance) return pixel;
      const adjusted = pack(
        clamp(low * operation.blueMultiplier / 65_536),
        clamp(middle * operation.greenMultiplier / 65_536),
        clamp(high * operation.redMultiplier / 65_536),
      );
      if (operation.additive) {
        return pack(
          clamp(low + (adjusted & 255)),
          clamp(middle + ((adjusted >>> 8) & 255)),
          clamp(high + ((adjusted >>> 16) & 255)),
        );
      }
      return operation.average
        ? ((pixel >>> 1) & 0x007f7f7f) + ((adjusted >>> 1) & 0x007f7f7f)
        : adjusted;
    }
  }
}

function multiplier(setting: number): number {
  return Math.trunc((1 + (setting < 0 ? 1 : 16) * (setting / 4096)) * 65_536);
}

function emulateMovement(
  source: Uint32Array,
  width: number,
  movement: NonNullable<ReturnType<typeof buildStaticAvsMovementGpuMap>>,
): Uint32Array {
  const output = new Uint32Array(source.length);
  const table = (first: number, second: number): number => Math.trunc((first / 255) * second);
  for (let index = 0; index < source.length; index++) {
    const packed = movement.packedCoordinates[index]!;
    const offset = packed & 0x003fffff;
    let sampled = source[offset]!;
    if (movement.bilinear) {
      const key = packed >>> 22;
      const xPart = (key >>> 5) << 3, yPart = (key & 31) << 3;
      const weights = [
        table(255 - xPart, 255 - yPart), table(xPart, 255 - yPart),
        table(255 - xPart, yPart), table(xPart, yPart),
      ];
      const pixels = [source[offset]!, source[offset + 1]!, source[offset + width]!, source[offset + width + 1]!];
      const channel = (shift: number): number => pixels.reduce(
        (sum, pixel, sample) => sum + table((pixel >>> shift) & 255, weights[sample]!), 0,
      ) & 255;
      sampled = channel(0) | (channel(8) << 8) | (channel(16) << 16);
    }
    output[index] = movement.blend
      ? ((source[index]! >>> 1) & 0x007f7f7f) + ((sampled >>> 1) & 0x007f7f7f)
      : sampled;
  }
  return output;
}

function deterministicPixels(length: number, seed: number): Uint32Array {
  const output = new Uint32Array(length); let state = seed >>> 0;
  for (let index = 0; index < length; index++) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    output[index] = state & 0x00ffffff;
  }
  return output;
}

function emulateHeavyBlur(source: Uint32Array, width: number, height: number, roundUp: boolean): Uint32Array {
  const destination = new Uint32Array(source.length);
  const shifted = (pixel: number, amount: number): number =>
    (pixel >>> amount) & [0, 0x007f7f7f, 0x003f3f3f][amount]!;
  for (let index = 0; index < source.length; index++) {
    const x = index % width, y = Math.trunc(index / width);
    const leftEdge = x === 0, rightEdge = x + 1 === width;
    const topEdge = y === 0, bottomEdge = y + 1 === height;
    const left = leftEdge ? 0 : source[index - 1]!;
    const right = rightEdge ? 0 : source[index + 1]!;
    const up = topEdge ? 0 : source[index - width]!;
    const down = bottomEdge ? 0 : source[index + width]!;
    let value = leftEdge || rightEdge
      ? shifted(leftEdge ? right : left, 1) : shifted(left, 2) + shifted(right, 2);
    value += topEdge || bottomEdge
      ? shifted(topEdge ? down : up, 1) : shifted(up, 2) + shifted(down, 2);
    const corner = (leftEdge || rightEdge) && (topEdge || bottomEdge);
    const edge = leftEdge || rightEdge || topEdge || bottomEdge;
    const rounding = roundUp ? (corner ? 1 : edge ? 2 : 3) * 0x00010101 : 0;
    destination[index] = (value + rounding) & 0x00ffffff;
  }
  return destination;
}

function finish(status: 'pass' | 'fail', message: string): void {
  document.body.dataset.status = status;
  document.body.textContent = `${status.toUpperCase()}: ${message}`;
}
