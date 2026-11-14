// Render one real AVS still on the CPU, for the phase 0 mockups.
//
// Uses the same compatibility runtime the golden corpus gates, fed a
// deterministic 128 BPM test signal (kick on the beat, hat on the off-beat,
// a slow chord underneath), so the picture in docs/design/node-studio/ is the
// preset's own output rather than an illustration. No GPU is involved; the
// native V2 stack is WebGPU-only and cannot be captured in a headless cloud
// container, which is why only AVS pictures are real in phase 0.

import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import {
  AVS_AUDIO_SAMPLES, AvsCompatibilityRuntime, createAvsCompatibilityRegistry, parseAvsPreset,
  registerAvsBeatParticleEffects, type AvsAudioFrame,
} from '../../src/avs/index.ts';

const [file, out, frameArg = '180', sizeArg = '640x360'] = (process.env.AVS_STILL ?? '').split('|');
if (!file || !out) throw new Error('AVS_STILL="in.avs|out.png|frames|WxH"');
const [width, height] = sizeArg.split('x').map(Number) as [number, number];
const frames = Number(frameArg);
const FPS = 60;
const BPM = 128;

function audioFrame(frame: number): AvsAudioFrame {
  const t = frame / FPS;
  const beatPos = (t * BPM) / 60;
  const phase = beatPos % 1;
  const kick = Math.exp(-phase * 9);
  const hat = Math.exp(-((beatPos + 0.5) % 1) * 22);
  const waveform = [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)] as const;
  const spectrum = [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)] as const;
  let level = 0;
  for (let ch = 0; ch < 2; ch++) {
    for (let i = 0; i < AVS_AUDIO_SAMPLES; i++) {
      const s = i / 44100 + t;
      const v = kick * Math.sin(2 * Math.PI * 55 * s * (1 + kick)) * 0.8
        + 0.25 * Math.sin(2 * Math.PI * (220 + ch * 1.5) * s) + 0.18 * Math.sin(2 * Math.PI * 277.2 * s)
        + hat * 0.3 * Math.sin(i * 2.7 + frame * 1.3);
      const b = Math.max(-127, Math.min(127, Math.round(v * 110)));
      waveform[ch][i] = b & 255;
      level = Math.max(level, Math.abs(b));
      const f = i / AVS_AUDIO_SAMPLES;
      const body = 190 * Math.exp(-f * 6) * (0.55 + 0.45 * kick) + 60 * hat * f + 40 * Math.exp(-Math.abs(f - 0.12) * 40);
      spectrum[ch][i] = Math.max(0, Math.min(255, Math.round(body - ch * 6)));
    }
  }
  const beat = phase < FPS ** -1 * (BPM / 60);
  return { waveform, spectrum, beat, beatLevel: level * AVS_AUDIO_SAMPLES / 2 };
}

let tick = 0;
const registry = createAvsCompatibilityRegistry({ randomInt: (n: number) => (tick = (tick * 1103515245 + 12345) >>> 0) % Math.max(1, n) } as never);
registerAvsBeatParticleEffects(registry, { now: () => (frames * 1000) / FPS });
const runtime = new AvsCompatibilityRuntime(parseAvsPreset(new Uint8Array(readFileSync(file))), width, height, registry);
for (let f = 0; f < frames; f++) runtime.render(audioFrame(f), f === 0);

const px = runtime.framebuffer.pixels;
const raw = Buffer.alloc((width * 3 + 1) * height);
for (let y = 0; y < height; y++) {
  raw[y * (width * 3 + 1)] = 0;
  for (let x = 0; x < width; x++) {
    const p = px[y * width + x]!;
    const o = y * (width * 3 + 1) + 1 + x * 3;
    raw[o] = (p >> 16) & 255; raw[o + 1] = (p >> 8) & 255; raw[o + 2] = p & 255;
  }
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Buffer) => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, c]);
};
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
console.log(`wrote ${out} (${width}x${height}, frame ${frames})`);
