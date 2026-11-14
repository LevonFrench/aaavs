import { AVS_LIST_BLEND_MODES, AvsFramebuffer, AvsCompatibilityRuntime, AvsEelGlobalState, type AvsAudioFrame, type AvsPresetAst, type AvsComponent } from '../src/avs/index.ts';
import { RemasteredListBlendGpuPass, RemasteredUniqueToneGpuPass, decodeAvsUniqueTone } from '../src/avs/remastered-primitives.ts';
import { decodeAvsDynamicMovement } from '../src/avs/effects/dynamic-movement.ts';
import { compileEnhancedDynamicMovementResident, EnhancedDynamicMovementResidentGpuPass, EnhancedDynamicMovementResidentState } from '../src/avs/effects/dynamic-movement-eel-gpu.ts';
import { RemasteredColorMapGpuPass, RemasteredColorMapState } from '../src/avs/remastered-color-map.ts';

declare global { interface Window { primitiveCheck: ReturnType<typeof run> } }
window.primitiveCheck = run();

async function run() {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter');
  const info = adapter.info;
  if (info.isFallbackAdapter || /swiftshader|software|warp/i.test(`${info.description} ${info.device}`)) throw new Error('Hardware adapter required');
  const device = await adapter.requestDevice();
  const errors: string[] = [];
  let destroying = false;
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  void device.lost.then(value => { if (!destroying) errors.push(`device lost: ${value.reason}: ${value.message}`); });
  const width = 31, height = 19, count = width * height;
  let seed = 0x42424242;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  const source = Uint32Array.from({ length: count }, random);
  const destination = Uint32Array.from({ length: count }, random);
  const depth = Uint32Array.from({ length: count }, random);
  source.set([0, 1, 0x010101, 0x7f80ff, 0xffffff, 0xffffffff, 0xff000000]);
  destination.set([0xffffffff, 0xffffff, 0x010101, 0xff0080, 0, 1, 0xff000000]);
  for (let i = 0; i < 256; i++) depth[i] = i | (i << 8) | (i << 16);
  const storage = (values: Uint32Array, label: string) => {
    const buffer = device.createBuffer({ label, size: values.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    device.queue.writeBuffer(buffer, 0, values.buffer); return buffer;
  };
  const sourceBuffer = storage(source, 'test source'), destinationBuffer = storage(destination, 'test destination'), depthBuffer = storage(depth, 'test depth');
  const target = storage(new Uint32Array(count), 'test target');
  const readback = device.createBuffer({ size: source.byteLength, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const cases: { name: string; pixels: number; mismatches: number }[] = [];
  async function check(name: string, expected: Uint32Array, make: () => { encode: (encoder: GPUCommandEncoder) => void; destroy: () => void }) {
    device.pushErrorScope('out-of-memory'); device.pushErrorScope('internal'); device.pushErrorScope('validation');
    let primitive: ReturnType<typeof make> | undefined;
    try {
      primitive = make();
      const encoder = device.createCommandEncoder(); primitive.encode(encoder);
      encoder.copyBufferToBuffer(target, 0, readback, 0, source.byteLength);
      device.queue.submit([encoder.finish()]);
      await device.queue.onSubmittedWorkDone();
      await readback.mapAsync(GPUMapMode.READ);
      const actual = new Uint32Array(readback.getMappedRange().slice(0)); readback.unmap();
      const first = expected.findIndex((value, index) => value !== actual[index]);
      const mismatches = expected.reduce((n, value, index) => n + Number(value !== actual[index]), 0);
      cases.push({ name, pixels: count, mismatches });
      if (first >= 0) throw new Error(`${name}: ${mismatches} mismatches; pixel ${first} expected 0x${expected[first]!.toString(16)} actual 0x${actual[first]!.toString(16)}`);
    } finally {
      primitive?.destroy();
      const validation = await device.popErrorScope(), internal = await device.popErrorScope(), memory = await device.popErrorScope();
      for (const error of [validation, internal, memory]) if (error) errors.push(`${name}: ${error.message}`);
      if (errors.length) throw new Error(errors.join('\n'));
    }
  }
  try {
    for (const mode of Object.values(AVS_LIST_BLEND_MODES)) {
      for (const amount of mode === 'adjustable' ? [-5, 0, 1, 127, 128, 254, 255, 300, 128.9] : [128]) {
        for (const useDepth of mode === 'buffer-depth' ? [false, true] : [false]) {
          for (const invert of mode === 'buffer-depth' ? [false, true] : [false]) {
            const expected = new AvsFramebuffer(width, height, destination.slice());
            expected.blendFrom(new AvsFramebuffer(width, height, source), mode, amount, useDepth ? new AvsFramebuffer(width, height, depth) : undefined, invert);
            await check(`list:${mode}:amount=${amount}:depth=${useDepth}:invert=${invert}`, expected.pixels, () => {
              const primitive = new RemasteredListBlendGpuPass(device, width, height, mode, amount, invert);
              return { encode: encoder => primitive.encode({ device, encoder, width, height, source: sourceBuffer, target }, destinationBuffer, useDepth ? depthBuffer : undefined), destroy: () => primitive.destroy() };
            });
          }
        }
      }
    }
    for (const enabled of [0, 1]) for (const additive of [0, 1]) for (const average of [0, 1]) for (const invert of [0, 1]) for (const color of [0, 0xffffff, 0x0101ff, 0x7f80cc]) {
      const payload = new Uint8Array(20), view = new DataView(payload.buffer);
      [enabled, color, additive, average, invert].forEach((value, index) => view.setInt32(index * 4, value, true));
      const component: AvsComponent = { effectId: 38, apeId: null, payload, path: '0', children: [], fileOffset: 0, list: null, listCode: null };
      const ast: AvsPresetAst = { version: 2, header: 'oracle', clearEveryFrame: false, components: [component], byteLength: 20 };
      const runtime = new AvsCompatibilityRuntime(ast, width, height); runtime.framebuffer.pixels.set(source); runtime.render();
      await check(`tone:enabled=${enabled}:additive=${additive}:average=${average}:invert=${invert}:color=${color.toString(16)}`, runtime.framebuffer.pixels, () => {
        const primitive = new RemasteredUniqueToneGpuPass(device, decodeAvsUniqueTone(payload));
        return { encode: encoder => primitive.encode({ device, encoder, width, height, source: sourceBuffer, target }), destroy: () => primitive.destroy() };
      });
    }
    // No-move is a black mask for buffer 0, regardless of blend/filter/wrap.
    // Use the actual classic handler as the oracle, including its blend LUT.
    const audio: AvsAudioFrame = { waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum: [new Uint8Array(576), new Uint8Array(576)], beat: false, beatLevel: 0 };
    for (const alpha of [0, 0.5, 1]) for (const blend of [0, 1]) for (const bilinear of [0, 1]) for (const wrap of [0, 1]) {
      const payload = new Uint8Array(1056);
      payload.set(new TextEncoder().encode(`x=x+100;y=y-100;alpha=${alpha};`));
      const view = new DataView(payload.buffer);
      [bilinear, 1, 8, 6, blend, wrap, 0, 1].forEach((value, index) => view.setInt32(1024 + index * 4, value, true));
      const component: AvsComponent = { effectId: 43, apeId: null, payload, path: '1', children: [], fileOffset: 0, list: null, listCode: null };
      const ast: AvsPresetAst = { version: 2, header: 'oracle', clearEveryFrame: false, components: [component], byteLength: payload.length };
      const runtime = new AvsCompatibilityRuntime(ast, width, height); runtime.framebuffer.pixels.set(source); runtime.render(audio);
      const config = decodeAvsDynamicMovement(payload), compiled = compileEnhancedDynamicMovementResident(config);
      if (!compiled.eligible) throw new Error(compiled.reason);
      await check(`dm-no-move:alpha=${alpha}:blend=${blend}:bilinear=${bilinear}:wrap=${wrap}`, runtime.framebuffer.pixels, () => {
        const state = new EnhancedDynamicMovementResidentState(config, compiled.program, new AvsEelGlobalState(), 1);
        const primitive = new EnhancedDynamicMovementResidentGpuPass(device, state, width, height);
        primitive.update(audio);
        return { encode: encoder => primitive.encode({ device, encoder, width, height, source: sourceBuffer, target }), destroy: () => primitive.destroy() };
      });
    }
    for(const allDisabled of[false,true])for(let key=0;key<6;key++)for(let blend=0;blend<10;blend++)for(let cycle=0;cycle<3;cycle++)for(const guard of[0,1]){
      const payload=new Uint8Array(496+8*24),view=new DataView(payload.buffer);
      view.setInt32(0,key,true);view.setInt32(4,blend,true);view.setInt32(8,cycle,true);
      payload[12]=173;payload[14]=guard;payload[15]=64;
      for(let map=0;map<8;map++){
        const header=16+map*60,tail=496+map*24;
        view.setInt32(header,!allDisabled&&[0,1,3].includes(map)?1:0,true);view.setInt32(header+4,2,true);
        for(let point=0;point<2;point++){
          view.setUint32(tail+point*12,point*255,true);
          view.setUint32(tail+point*12+4,(0x123456+map*0x234571+point*0x765432)&0xffffff,true);
          view.setInt32(tail+point*12+8,-513,true);
        }
      }
      const component:AvsComponent={effectId:16384,apeId:'Color Map',payload,path:'map',children:[],fileOffset:0,list:null,listCode:null};
      const ast:AvsPresetAst={version:2,header:'oracle',clearEveryFrame:false,components:[component],byteLength:payload.length};
      const runtime=new AvsCompatibilityRuntime(ast,width,height);
      const state=new RemasteredColorMapState(payload,'map');
      let primitive=new RemasteredColorMapGpuPass(device,state);
      try{
        for(let frame=0;frame<8;frame++){
          if(frame===4){primitive.destroy();primitive=new RemasteredColorMapGpuPass(device,state);}
          const beat=frame<3||frame===6;runtime.framebuffer.pixels.set(source);runtime.render({...audio,beat});
          primitive.update(beat);
          await check(`color-map:key=${key}:blend=${blend}:cycle=${cycle}:guard=${guard}:allDisabled=${allDisabled}:frame=${frame}`,runtime.framebuffer.pixels,()=>({
            encode:encoder=>primitive.encode({device,encoder,width,height,source:sourceBuffer,target}),destroy:()=>{},
          }));
        }
      }finally{primitive.destroy();}
    }
    await device.queue.onSubmittedWorkDone();
    if (!cases.length || errors.length) throw new Error('No cases or GPU errors');
    return { status: 'pass', width, height, adapter: { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description, isFallbackAdapter: info.isFallbackAdapter }, cases, pixelComparisons: cases.length * count, errors };
  } finally {
    for (const buffer of [sourceBuffer, destinationBuffer, depthBuffer, target, readback]) buffer.destroy();
    destroying = true; device.destroy();
  }
}
