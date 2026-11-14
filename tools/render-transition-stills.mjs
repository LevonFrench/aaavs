// Stills of the transitions v3 drawings in real Chromium Canvas2D (docs/design/TRANSITIONS-V3.md), for visual review (CPU checks are not
// visual acceptance, AGENTS.md). For each show-owned transition (crt, iris, scroll, static) a contact sheet of frames at several progress
// values between two source pictures, and the title-card interstitial over the first picture.
//   node tools/render-transition-stills.mjs [--out <dir>] [--old a.png --new b.png] [--chromium <path>] [--width 960 --height 540] [--seed 7]
// Without --old/--new two synthetic pictures are drawn (a cool and a warm test pattern). Nothing private is read or written.
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve, join} from 'node:path';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const OUT = resolve(opt('out', '.tmp/transition-stills')), W = +opt('width', '960'), H = +opt('height', '540'), SEED = +opt('seed', '7');
const T = [0, .12, .25, .38, .5, .62, .75, .88, 1];
mkdirSync(OUT, {recursive: true});
const png = p => p ? `data:image/png;base64,${readFileSync(resolve(p)).toString('base64')}` : null;
const page = await build({stdin: {contents: `
  import { SceneTransition, SCENE_TRANSITION_IDS } from './src/scene-transitions.ts';
  import { drawTitleInterstitial } from './src/title-interstitial.ts';
  import { buildTrackInfo } from './src/track-info.ts';
  const pattern = (w, h, hue, label) => { const c = new OffscreenCanvas(w, h), g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, w, h); grad.addColorStop(0, \`hsl(\${hue},70%,30%)\`); grad.addColorStop(1, \`hsl(\${hue + 40},80%,55%)\`);
    g.fillStyle = grad; g.fillRect(0, 0, w, h); g.strokeStyle = 'rgba(255,255,255,.25)';
    for (let x = 0; x < w; x += w / 16) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); } for (let y = 0; y < h; y += h / 9) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    g.fillStyle = '#fff'; g.font = \`bold \${h / 3}px sans-serif\`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(label, w / 2, h / 2); return c; };
  const load = async (url, w, h, fallback) => { if (!url) return fallback; const b = await createImageBitmap(await (await fetch(url)).blob()); const c = new OffscreenCanvas(w, h); c.getContext('2d').drawImage(b, 0, 0, w, h); return c; };
  const toUrl = async c => { const b = await c.convertToBlob({ type: 'image/png' }); return await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); };
  window.render = async ({ w, h, ts, seed, oldUrl, newUrl }) => {
    const old = await load(oldUrl, w, h, pattern(w, h, 200, 'OLD')), next = await load(newUrl, w, h, pattern(w, h, 10, 'NEXT'));
    const out = {};
    for (const id of SCENE_TRANSITION_IDS) {
      const tr = new SceneTransition(id, { seed, createCanvas: () => new OffscreenCanvas(1, 1), smooth: id === 'crt' || id === 'static' });
      const cols = 3, rows = Math.ceil(ts.length / cols), sheet = new OffscreenCanvas(cols * w, rows * h), sg = sheet.getContext('2d');
      ts.forEach((t, i) => { const c = new OffscreenCanvas(w, h), g = c.getContext('2d'); tr.draw(g, old, next, t, w, h, { bpm: 120, beatsTotal: 4, seconds: 2 });
        sg.drawImage(c, (i % cols) * w, Math.floor(i / cols) * h); sg.fillStyle = 'rgba(0,0,0,.6)'; sg.fillRect((i % cols) * w, Math.floor(i / cols) * h, 120, 34);
        sg.fillStyle = '#fff'; sg.font = '22px monospace'; sg.fillText(\`\${id} \${t.toFixed(2)}\`, (i % cols) * w + 8, Math.floor(i / cols) * h + 24); });
      out[id] = await toUrl(sheet);
    }
    const track = buildTrackInfo({ tags: { title: 'Cruel Angel Overture', artist: 'The Synthetic Choir', album: 'Signals from Tokyo-3', year: 1997, trackNumber: 7 } }, 1);
    const card = new OffscreenCanvas(w * 2, h * 2), cg = card.getContext('2d'); cg.drawImage(old, 0, 0, w * 2, h * 2);
    drawTitleInterstitial(cg, track, 1, w * 2, h * 2); out['title-card'] = await toUrl(card);
    return out;
  };`, resolveDir: resolve('.'), loader: 'ts'}, bundle: true, format: 'iife', write: false, logLevel: 'error'});
const browser = await chromium.launch({headless: true, executablePath: opt('chromium', process.env.SHOW_CHROMIUM) || undefined});
const tab = await browser.newPage();
await tab.setContent(`<!doctype html><meta charset="utf-8"><body></body>`);
await tab.addScriptTag({content: page.outputFiles[0].text});
const images = await tab.evaluate(a => window.render(a), {w: W, h: H, ts: T, seed: SEED, oldUrl: png(opt('old')), newUrl: png(opt('new'))});
await browser.close();
for (const [name, url] of Object.entries(images)) { const file = join(OUT, `${name}.png`); writeFileSync(file, Buffer.from(url.split(',')[1], 'base64')); console.log(file); }
