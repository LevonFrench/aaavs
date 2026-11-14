// Compare two folders of PNG stills pixel by pixel (AAAVS performance work: "render stills of the changed plates on both checkouts at the
// same times and compare them"). Decodes 8-bit non-interlaced PNGs (colour types 2 and 6) with node:zlib; no dependencies.
//
//   node tools/compare-stills.mjs <dir a> <dir b> [--json out.json]
// Prints, per file present in both, the largest channel difference in 8-bit levels and the share of differing pixels. Exit 1 if a file
// is missing on one side or cannot be decoded; differences are reported, not judged (compare them with the renderer's own noise).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let o = 8, w = 0, h = 0, type = 0, depth = 0, interlace = 0;
  const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), kind = buf.toString('ascii', o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (kind === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    o += 12 + len;
  }
  if (depth !== 8 || interlace !== 0 || (type !== 2 && type !== 6)) throw new Error(`unsupported PNG (depth ${depth}, type ${type}, interlace ${interlace})`);
  const bpp = type === 6 ? 4 : 3, stride = w * bpp, raw = inflateSync(Buffer.concat(idat)), out = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), cur = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[x] = (line[x] + p) & 255;
    }
    for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) out[(y * w + x) * 4 + k] = k < bpp ? cur[x * bpp + k] : 255;
    prev = cur;
  }
  return { w, h, data: out };
}

const [A, B] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const ji = process.argv.indexOf('--json'), jsonOut = ji > 0 ? process.argv[ji + 1] : null;
if (!A || !B) { console.error('usage: node tools/compare-stills.mjs <dir a> <dir b> [--json out.json]'); process.exit(2); }
const pngs = (d) => new Set(readdirSync(d).filter((f) => f.endsWith('.png')));
const a = pngs(A), b = pngs(B), rows = [];
let bad = 0;
for (const f of [...new Set([...a, ...b])].sort()) {
  if (!a.has(f) || !b.has(f)) { console.log(`${f}: only in ${a.has(f) ? A : B}`); bad++; continue; }
  try {
    const x = decodePng(readFileSync(join(A, f))), y = decodePng(readFileSync(join(B, f)));
    if (x.w !== y.w || x.h !== y.h) { console.log(`${f}: size ${x.w}x${x.h} vs ${y.w}x${y.h}`); bad++; continue; }
    let max = 0, off = 0;
    for (let i = 0; i < x.data.length; i += 4) { const d = Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]), Math.abs(x.data[i + 2] - y.data[i + 2])); if (d > max) max = d; if (d) off++; }
    const pct = 100 * off / (x.w * x.h);
    rows.push({ file: f, size: `${x.w}x${x.h}`, max, offPct: +pct.toFixed(4) });
    console.log(`${f.padEnd(40)} ${x.w}x${x.h}  max ${String(max).padStart(3)} levels  ${pct.toFixed(4)}% px`);
  } catch (e) { console.log(`${f}: ${e.message}`); bad++; }
}
const identical = rows.filter((r) => r.max === 0).length;
console.log(`compare-stills: ${rows.length} stills compared, ${identical} bit-identical, worst ${Math.max(0, ...rows.map((r) => r.max))} levels${bad ? `, ${bad} missing or unreadable` : ''}`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ a: A, b: B, rows }, null, 1) + '\n');
process.exit(bad ? 1 : 0);
