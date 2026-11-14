// CPU-only message-level regression: actual bundled render worker and resident
// runtime, with only the GPU graph, bitmap loading and browser surfaces doubled.
import { build } from 'esbuild';
import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'aaavs-remastered-worker-'));
let assertions = 0;
function equal(actual, expected, label) { assertions++; assert.equal(actual, expected, label); }
const graphDouble = `
const device = {
  limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 },
  createBuffer({ size }) { return { words: new Uint32Array(size / 4), destroy() {} }; },
};
export class PackedAvsGpuFrameGraph {
  static async create(options) {
    if (globalThis.testFailCreate) throw new Error('injected creation failure');
    const graph = new this(options);
    globalThis.testGraph = graph;
    globalThis.testCreates = (globalThis.testCreates ?? 0) + 1;
    return graph;
  }
  constructor(options) { this.options = options; this.resize(options.width, options.height, options.lane); }
  resize(width, height, lane) {
    this.width = width; this.height = height; this.lane = lane;
    this.options.canvas.width = width; this.options.canvas.height = height;
    this.target = device.createBuffer({ size: width * height * 4 });
  }
  compileExternalPass(factory) { return factory(device); }
  executeAndPresent(passes) {
    const encoder = {
      clearBuffer(buffer) { buffer.words.fill(0); },
      copyBufferToBuffer(source, from, target, to, size) {
        target.words.set(source.words.slice(from / 4, (from + size) / 4), to / 4);
      },
    };
    for (const pass of passes) pass.encode({ device, encoder, width: this.width, height: this.height, target: this.target });
    return { encodeSubmitMs: 0 };
  }
  uploadExecuteAndPresent() { return { uploadMs: 0, encodeSubmitMs: 0 }; }
  destroy() {}
}
`;
const bootstrap = `
import { parentPort } from 'node:worker_threads';
globalThis.GPUBufferUsage = { STORAGE: 1, COPY_SRC: 2, COPY_DST: 4 };
globalThis.OffscreenCanvas = class {
  constructor(width, height) { this.width = width; this.height = height; }
  getContext() { return { putImageData() {} }; }
  transferToImageBitmap() { return { width: this.width, height: this.height }; }
};
globalThis.ImageData = class {
  constructor(width, height) { this.data = new Uint8ClampedArray(width * height * 4); }
};
globalThis.postMessage = message => parentPort.postMessage(message);
parentPort.on('message', message => {
  if (message.type === 'test-fault') {
    globalThis.testFailCreate = message.failCreate ?? false;
    if (message.kind === 'lost') globalThis.testGraph.options.onDeviceLost('injected');
    if (message.kind === 'uncaptured') globalThis.testGraph.options.onUncapturedError('injected');
    parentPort.postMessage({ type: 'test-fault-applied', creates: globalThis.testCreates });
  } else globalThis.onmessage({ data: message });
});
`;

// Marker-only AVS is valid, exercises real parse/assessment/compile/update/encode,
// and needs no shader-double implementation or private catalog fixture.
const header = new TextEncoder().encode('Nullsoft AVS Preset 0.2\x1a\0');
const text = new TextEncoder().encode('AAAVS REMASTERED resident-v1\nsource-sha256=' + 'a'.repeat(64) + '\0');
const preset = new Uint8Array(header.length + 12 + text.length);
preset.set(header);
const view = new DataView(preset.buffer);
view.setInt32(header.length, 21, true);
view.setUint32(header.length + 4, text.length + 4, true);
view.setUint32(header.length + 8, text.length, true);
preset.set(text, header.length + 12);

let worker;
try {
  const output = join(scratch, 'worker.mjs');
  await build({ entryPoints: [join(root, 'src/avs-render.worker.ts')], outfile: output,
    bundle: true, platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent',
    banner: { js: bootstrap }, plugins: [{ name: 'cpu-worker-boundaries', setup(build) {
      build.onResolve({ filter: /(?:gpu-frame-graph|bundled-bitmaps)\.ts$/ }, args =>
        args.importer.endsWith('avs-render.worker.ts') ? { path: args.path, namespace: 'worker-double' } : undefined);
      build.onLoad({ filter: /.*/, namespace: 'worker-double' }, args => ({ contents: args.path.endsWith('bundled-bitmaps.ts')
        ? 'export async function loadBundledAvsBitmapResolver() { return () => null; }' : graphDouble, loader: 'js' }));
    } }] });
  worker = new Worker(output);
  const inbox = [];
  let pending;
  // The worker reports every device loss to its host as a fatal context-lost notice (the host retries the
  // preset without excluding it). The notice is not a reply: count it apart from the request/response stream.
  const lossNotices = [];
  worker.on('message', message => {
    if (message.type === 'error' && message.code === 'context-lost') { lossNotices.push(message); return; }
    if (pending) { const done = pending; pending = undefined; done.resolve(message); }
    else inbox.push(message);
  });
  worker.on('error', error => pending?.reject(error));
  async function send(message) {
    worker.postMessage(message);
    const result = inbox.length ? inbox.shift() : await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending = undefined; reject(new Error('worker response timeout')); }, 10000);
      pending = { resolve(value) { clearTimeout(timer); resolve(value); }, reject(error) { clearTimeout(timer); reject(error); } };
    });
    if (result.type === 'error') throw new Error(result.message);
    return result;
  }
  let generation = 0, sequence = 0, revision = 0;
  async function load() {
    equal((await send({ type: 'load', generation: ++generation, preset: preset.buffer,
      width: 4, height: 2, gpuLane: 'exact' })).type, 'ready', 'actual worker loads remaster');
  }
  const render = (width = 4, height = 2) => send({ type: 'render', generation, sequence: ++sequence,
    pcm: new Float32Array(1152).buffer, width, height });
  async function controls(values) {
    const response = await send({ type: 'controls', generation, revision: ++revision, controls: values });
    equal(response.type, 'controls-applied', 'controls acknowledged');
    equal(response.revision, revision, 'controls revision preserved');
  }
  function resident(frame, label) {
    equal(frame.presenter, 'webgpu-enhanced', label);
    equal(frame.gpuError, undefined, label + ': healthy telemetry');
    equal(frame.gpuEffectPlan.startsWith('REMASTERED resident-v1'), true, label + ': resident plan');
  }
  await load();
  resident(await render(), 'initial resident');
  await controls([]);
  resident(await render(), 'empty controls retain resident');
  await controls([{ path: '1' }]);
  resident(await render(), 'implicit default controls retain resident');
  await controls([{ path: '1', enabled: true, muted: false, solo: false }]);
  resident(await render(), 'explicit default controls retain resident');
  await controls([{ path: '1', enabled: false }]);
  let frame = await render();
  equal(frame.presenter, 'webgpu-exact', 'bypass uses compatibility');
  equal(frame.gpuEffectPlan.includes('component controls'), true, 'bypass reports compatibility reason');
  await controls([]);
  equal((await render()).presenter, 'webgpu-exact', 'reset remains on full compatibility graph');

  await load();
  resident(await render(), 'new preset restores resident');
  await send({ type: 'test-fault', kind: 'lost' });
  resident(await render(), 'successful device replacement restores resident');
  await load();
  resident(await render(), 'following load on healthy graph remains resident');
  await send({ type: 'test-fault', kind: 'uncaptured' });
  resident(await render(), 'uncaptured error gets healthy replacement');
  await load();
  resident(await render(), 'following load after uncaptured recovery');
  resident(await render(6, 3), 'ordinary resize remains resident');

  // Loss count survives replacements; third loss permanently selects CPU.
  await send({ type: 'test-fault', kind: 'lost' });
  resident(await render(), 'second loss still recovers');
  const before = await send({ type: 'test-fault', kind: 'lost' });
  frame = await render();
  equal(frame.presenter, 'cpu-image-data', 'third loss stops GPU recovery');
  equal(frame.gpuError.includes('(3/3)'), true, 'loss count retained across recreation');
  const after = await send({ type: 'test-fault' });
  equal(after.creates, before.creates, 'third loss creates no replacement device');
  equal(lossNotices.length, 3, 'each injected device loss is reported to the host once');
  equal(lossNotices.every(notice => notice.fatal === true && /device lost \(\d\/3\): injected/.test(notice.message)), true,
    'loss notices are fatal and carry the loss count');
  console.log('REMASTERED actual-worker CPU checks PASS: ' + assertions + ' assertions');
} finally {
  if (worker) await worker.terminate();
  rmSync(scratch, { recursive: true, force: true });
}
