// Contact sheet for the font library (tools/fetch-font-library.mjs): every family on a dark stage, grouped by mood, with a title, a
// tempo readout and a pangram. Variable fonts with expressive axes animate along them. Generated, gitignored.
//
//   node tools/font-contact-sheet.mjs        -> show-assets/fonts/library/contact-sheet.html (open through tools/serve.mjs)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'show-assets/fonts/library');
const fonts = JSON.parse(readFileSync(join(LIB, 'fonts.json'), 'utf8'));
const SAMPLE = { display: 'SECOND IMPACT', tech: 'SYSTEM ONLINE', readout: 'BAR 017.3', pixel: 'PLAYER ONE READY', gothic: 'Midnight Castle', grunge: 'NO SIGNAL', colour: 'DROP', serif: 'Episode Twelve' };
const WEIGHTS = { Thin: 100, ExtraLight: 200, Light: 300, Regular: 400, Medium: 500, SemiBold: 600, Bold: 700, ExtraBold: 800, Black: 900 };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const faces = [], rows = [], keyframes = [];
let mood = '';
for (const f of fonts) {
  const name = `lib-${f.id}`;
  for (const file of f.files) {
    const italic = /italic/i.test(file);
    const wght = f.axes.find((a) => a.tag === 'wght');
    // static instances carry their weight in the file name (Chakra Petch Light, Space Mono Bold…)
    const style = /-(\w+?)(?:Italic)?\.\w+$/.exec(file)?.[1] ?? 'Regular';
    const weight = wght ? `${wght.min} ${wght.max}` : WEIGHTS[style] ?? 400;
    faces.push(`@font-face{font-family:"${name}";src:url("${f.id}/${encodeURIComponent(file)}");font-style:${italic ? 'italic' : 'normal'};font-weight:${weight};font-display:block}`);
  }
  const expressive = f.axes.filter((a) => !['wght', 'wdth', 'opsz', 'ital', 'slnt'].includes(a.tag));
  const sweep = expressive.length ? expressive : f.axes.filter((a) => a.tag === 'wght' || a.tag === 'wdth');
  let anim = '';
  if (sweep.length) {
    const at = (end) => sweep.map((a) => `"${a.tag}" ${end ? a.max : a.min}`).join(',');
    keyframes.push(`@keyframes ax-${f.id}{0%,100%{font-variation-settings:${at(false)}}50%{font-variation-settings:${at(true)}}}`);
    anim = `animation:ax-${f.id} ${expressive.length ? 3 : 5}s ease-in-out infinite;`;
  }
  const heavy = f.axes.find((a) => a.tag === 'wght');
  if (f.mood[0] !== mood) { mood = f.mood[0]; rows.push(`<h2>${esc(mood)}</h2>`); }
  rows.push(`<section style="font-family:'${name}';"><div class="meta"><b>${esc(f.family)}</b> <span>${esc(f.designer)}</span> <i>${esc(f.why)}</i>${f.axes.length ? ` <em>${f.axes.map((a) => `${a.tag} ${a.min}–${a.max}`).join(' · ')}</em>` : ''}</div>`
    + `<div class="big" style="${anim}${heavy && !anim ? `font-weight:${Math.min(heavy.max, 800)};` : ''}">${esc(SAMPLE[mood] ?? 'AAAVS')}</div>`
    + `<div class="row"><span class="mid">128 BPM · 017.3 · 00:42</span><span class="small">The quick brown fox jumps over the lazy dog 0123456789</span></div></section>`);
}
writeFileSync(join(LIB, 'contact-sheet.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AAAVS font library</title>
<style>${faces.join('\n')}
${keyframes.join('\n')}
:root{color-scheme:dark}body{margin:0;background:#07080c;color:#e8e6f0;font:13px system-ui,sans-serif;padding:24px 32px}
h1{font:600 18px system-ui;margin:0 0 4px}p.lede{color:#8a8aa0;margin:0 0 18px}
h2{font:600 12px system-ui;letter-spacing:.2em;text-transform:uppercase;color:#36b4dc;border-top:1px solid #2a2c38;padding-top:18px;margin:28px 0 6px}
section{padding:14px 0 16px;border-bottom:1px solid #16171f}
.meta{font:12px system-ui,sans-serif;color:#9a98ad}.meta b{color:#fff}.meta i{color:#6f6d82}.meta em{color:#5a8a99;font-style:normal}
.big{font-size:64px;line-height:1.05;margin:6px 0 4px;white-space:nowrap;overflow:hidden;text-overflow:clip}
.row{display:flex;gap:28px;align-items:baseline;flex-wrap:wrap}.mid{font-size:26px;color:#edba69}.small{font-size:16px;color:#b8b6c8}
@media(max-width:600px){body{padding:16px}.big{font-size:40px}}
</style></head><body><h1>AAAVS font library · ${fonts.length} families</h1><p class="lede">OFL fonts from github.com/google/fonts. Variable fonts with expressive axes animate across them.</p>
${rows.join('\n')}</body></html>
`);
console.log(`contact sheet: ${fonts.length} families -> ${join(LIB, 'contact-sheet.html')}`);
