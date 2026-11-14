import assert from 'node:assert/strict';
import { AvsExecutor } from '../src/avs/executor.ts';
import { AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { AVS_COLOR_MAP_APE_ID, registerAvsColorMap } from '../src/avs/effects/color-map.ts';
import { assessRemasteredColorMap, RemasteredColorMapState, RemasteredColorMapGpuPass } from '../src/avs/remastered-color-map.ts';
import { buildExactAvsColorMapWgsl } from '../src/avs/effects/color-map-gpu.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

let checks = 0;
const pixels = Uint32Array.from({ length: 256 }, (_, i) => (0xab000000 | (i << 16) | (((i * 71) & 255) << 8) | ((i * 137) & 255)) >>> 0);
const audio = (beat: boolean): AvsAudioFrame => ({ waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum: [new Uint8Array(576), new Uint8Array(576)], beat, beatLevel: 0 });
function fixture(key: number, blend: number, mode: number, dontSkip: boolean, initial: number): Uint8Array {
  const bytes = new Uint8Array(496 + 8 * 3 * 12), view = new DataView(bytes.buffer);
  view.setInt32(0, key, true); view.setInt32(4, blend, true); view.setInt32(8, mode, true);
  bytes[12] = 173; bytes[14] = Number(dontSkip); bytes[15] = 37;
  let tail = 496;
  for (let map = 0; map < 8; map++) {
    view.setInt32(16 + map * 60, Number([0, 2, 5, 7].includes(map)), true);
    view.setInt32(20 + map * 60, 3, true);
    for (const [index, position] of [0, 113, 255].entries()) {
      view.setUint32(tail, position, true);
      view.setUint32(tail + 4, (0x102030 + map * 0x213749 + index * 0x213b19) & 0xffffff, true);
      view.setInt32(tail + 8, initial, true); tail += 12;
    }
  }
  return bytes;
}
function classic(payload: Uint8Array, path = '0/2') {
  const component: AvsComponent = { effectId: 16384, apeId: AVS_COLOR_MAP_APE_ID, payload, path, fileOffset: 0, children: [], list: null, listCode: null };
  const preset: AvsPresetAst = { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', components: [component], clearEveryFrame: false, byteLength: payload.length };
  return new AvsExecutor(preset, registerAvsColorMap());
}
// An independent scalar expression of the existing exact packed GPU kernel.
// This checks CPU scheduling plus key/blend arithmetic against actual classic
// frames; real GPU shader execution is a separate serialized browser lane.
function apply(pixel: number, table: Uint32Array, key: number, blend: number): number {
  const d = [pixel & 255, (pixel >>> 8) & 255, (pixel >>> 16) & 255];
  const sum = d[0]! + d[1]! + d[2]!;
  const k = [d[2]!, d[1]!, d[0]!, Math.min(255, sum >>> 1), Math.max(...d), Math.trunc(sum / 3)][key]!;
  const source = table[k]!;
  const s = [source & 255, (source >>> 8) & 255, (source >>> 16) & 255];
  const c = s.map((v, i) => {
    const w = d[i]!;
    switch (blend) {
      case 0: return v; case 1: return Math.min(255, v + w); case 2: return Math.max(v, w); case 3: return Math.min(v, w);
      case 4: return (v + w) >>> 1; case 5: return Math.max(0, w - v); case 6: return Math.max(0, v - w);
      case 7: return (v * w) >>> 8; case 8: return v ^ w; case 9: return Math.min(255, ((v * 173) >>> 8) + ((w * 83) >>> 8));
      default: throw new Error('bad blend');
    }
  });
  return c[0]! | (c[1]! << 8) | (c[2]! << 16);
}
for (let key = 0; key < 6; key++) for (let blend = 0; blend < 10; blend++) for (let mode = 0; mode < 3; mode++) for (const dontSkip of [false, true]) for (const initial of [-513, 0, 123456789]) {
  const payload = fixture(key, blend, mode, dontSkip, initial);
  const state = new RemasteredColorMapState(payload, '0/2'), executor = classic(payload), framebuffer = new AvsFramebuffer(256, 1);
  assert.equal(assessRemasteredColorMap(state.config).eligible, true); checks++;
  for (let frame = 0; frame < 28; frame++) {
    const beat = frame < 8 || frame % 9 === 0;
    framebuffer.pixels.set(pixels); executor.render(framebuffer, audio(beat));
    const table = state.next(beat);
    const expected = pixels.map(pixel => apply(pixel, table, key, blend));
    assert.deepEqual(framebuffer.pixels, expected, `classic parity key=${key} blend=${blend} mode=${mode} guard=${dontSkip} initial=${initial} frame=${frame}`); checks++;
  }
}

// Mock only the resource/upload contract. It deliberately claims no GPU parity.
(globalThis as any).GPUBufferUsage = { STORAGE: 128, COPY_DST: 8 };
let destroyed = 0, uploaded: Uint32Array | undefined, shader = '', uploadBytes = 0;
const device = {
  createBuffer: ({ size, usage }: { size: number; usage: number }) => { assert.equal(size, 1024); assert.ok(usage & 8); checks += 2; const buffer = new ArrayBuffer(size); return { getMappedRange: () => buffer, unmap() {}, destroy() { destroyed++; } }; },
  createShaderModule: ({ code }: { code: string }) => { shader = code; return {}; }, createComputePipeline: () => ({}),
  queue: { writeBuffer: (_buffer: unknown, _offset: number, values: Uint32Array) => { uploaded = values.slice(); uploadBytes += values.byteLength; } },
} as unknown as GPUDevice;
const payload = fixture(4, 9, 1, true, -513), state = new RemasteredColorMapState(payload, '0/2'), executor = classic(payload), framebuffer = new AvsFramebuffer(256, 1);
let gpu = new RemasteredColorMapGpuPass(device, state);
assert.equal(shader, buildExactAvsColorMapWgsl({ ...state.config, mapCycleMode: 0 })); checks++;
for (let frame = 0; frame < 40; frame++) {
  if (frame === 13) { gpu.destroy(); gpu = new RemasteredColorMapGpuPass(device, state); }
  const beat = frame % 3 === 0;
  gpu.update(beat); framebuffer.pixels.set(pixels); executor.render(framebuffer, audio(beat));
  assert.deepEqual(framebuffer.pixels, pixels.map(pixel => apply(pixel, uploaded!, 4, 9)), `resize retains phase frame=${frame}`); checks++;
}
gpu.destroy(); assert.equal(destroyed, 2); assert.equal(uploadBytes, 40 * 1024); checks += 2;
// All editor flags disabled still selects table zero in the classic scheduler.
for (let mode = 0; mode < 3; mode++) {
  const disabled = fixture(4, 9, mode, true, -513), view = new DataView(disabled.buffer);
  for (let map = 0; map < 8; map++) view.setInt32(16 + map * 60, 0, true);
  const preserved = disabled.slice(), state = new RemasteredColorMapState(disabled, '0/2');
  const executor = classic(disabled), framebuffer = new AvsFramebuffer(256, 1);
  assert.equal(assessRemasteredColorMap(state.config).eligible, true); checks++;
  let pass = new RemasteredColorMapGpuPass(device, state);
  for (let frame = 0; frame < 12; frame++) {
    if (frame === 6) { pass.destroy(); pass = new RemasteredColorMapGpuPass(device, state); }
    const beat = frame % 2 === 0;
    pass.update(beat); framebuffer.pixels.set(pixels); executor.render(framebuffer, audio(beat));
    assert.deepEqual(framebuffer.pixels, pixels.map(pixel => apply(pixel, uploaded!, 4, 9))); checks++;
  }
  assert.deepEqual(disabled, preserved); assert.ok(state.config.maps.every(map => !map.enabled)); checks += 2;
  pass.destroy();
}
console.log(`avs-remastered-color-map-check: PASS (${checks} assertions; 30276 classic parity frames; mock resource contract only)`);
