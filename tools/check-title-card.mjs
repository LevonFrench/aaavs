// CPU checks for title-card typography (src/show/title-card.ts) and the NERV card texts (src/shows/nerv/show-text.ts), docs/TRACK-INFO.md:
//  - layoutTitle with a fixed-advance measure: fitting, tracking, balanced line breaking, hard breaks, ellipsis, determinism;
//  - resolveGlyphs: case swap, accents, typographic stand-ins, '?', blank cells;
//  - bitmap metrics from a synthetic pack font (glyph grid advances, missing glyphs);
//  - nervText: neutral placeholders only when nothing is known, title-only and artist-only tracks, episode, subtitle, credits.
// Pixels are judged by stills (tools/render-show-stills.mjs --track / --placeholder), not here.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const bundle = await build({
  stdin: { contents: `export * from './src/show/title-card.ts'; export { nervText } from './src/shows/nerv/show-text.ts';`, resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
  // the font stack (opentype, FontFace) is not needed for layout: stub type.ts
  plugins: [{ name: 'stub-type', setup(b) {
    b.onResolve({ filter: /\/type\.ts$/ }, () => ({ path: 'type-stub', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: `export const F = { serif: () => 'Serif' }; export const font = (f, s) => s + 'px ' + f; export const ot = () => { throw new Error('no fonts'); };`, loader: 'js' }));
  } }],
});
const T = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };

/** Every character 0.5 em wide; the face has A-Z, 0-9, space and basic punctuation (an upper-case bitmap font). */
const CAPS = new Set([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,:\'"-!?&()']);
const mono = { measure: (s) => Array.from(s).length * 0.5, has: (c) => CAPS.has(c) };

// ---------------------------------------------------------------- glyph fallback
eq(T.resolveGlyphs('hello', mono.has), 'HELLO', 'lower case set in capitals');
eq(T.resolveGlyphs('Beyoncé Ñandú', mono.has), 'BEYONCE NANDU', 'accents dropped');
eq(T.resolveGlyphs('don’t “stop” — now…', mono.has), 'DON\'T "STOP" - NOW...', 'typographic punctuation to ASCII');
eq(T.resolveGlyphs('Straße', mono.has), 'STRASSE', 'ß to SS (upper-case mapping first)');
eq(T.resolveGlyphs('日本', mono.has), '??', 'unknown characters: ? when the face has it');
eq(T.resolveGlyphs('日本', (c) => /[A-Z]/.test(c)), '  ', 'else blank cells');
eq(T.resolveGlyphs('😀', mono.has), '?', 'an astral character is one glyph');

// ---------------------------------------------------------------- layout
{
  const one = T.layoutTitle('Hello', mono, { maxWidth: 1000, size: 100 });
  eq([one.lines, one.size, one.widths, one.step], [['HELLO'], 100, [250], 100], 'fits at full size');
  const fit = T.layoutTitle('Hello', mono, { maxWidth: 100, size: 100 });
  eq([fit.size, fit.widths[0]], [40, 100], 'shrinks to fit');
  const tr = T.layoutTitle('ABCDE', mono, { maxWidth: 1000, size: 100, tracking: 0.1 });
  eq(tr.widths[0], 290, 'tracking between characters, scaled with size');
  const two = T.layoutTitle('neon overdrive', mono, { maxWidth: 300, size: 100, maxLines: 2 });
  eq([two.lines, two.size], [['NEON', 'OVERDRIVE'], 300 / 4.5], 'two balanced lines when they allow a larger size');
  const keep = T.layoutTitle('ab cd', mono, { maxWidth: 1000, size: 100, maxLines: 3 });
  eq(keep.lines, ['AB CD'], 'no more lines than needed at full size');
  const bal = T.layoutTitle('one two three four five six', mono, { maxWidth: 200, size: 100, maxLines: 3 });
  ok(bal.lines.length === 3 && Math.max(...bal.lines.map((l) => l.length)) === 10, `balanced lines: ${bal.lines.join(' / ')}`);
  const tie = T.layoutTitle('aa bb', mono, { maxWidth: 1, size: 100, maxLines: 2, minSize: 0.0001 });
  eq(tie.lines, ['AA', 'BB'], 'even split');
  const pen = T.layoutTitle('aaaa bbbb', mono, { maxWidth: 400, size: 1000, maxLines: 2, minSize: 1, linePenalty: 10 });
  eq(pen.lines.length, 1, 'the line penalty keeps one line unless more lines are much larger');
  const hard = T.layoutTitle('supercalifragilistic', mono, { maxWidth: 100, size: 100, minSize: 20, maxLines: 3 });
  ok(hard.lines.length > 1 && hard.lines.join('') === 'SUPERCALIFRAGILISTIC' && hard.widths.every((w) => w <= 100 + 1e-9), `a long word broken by characters: ${hard.lines.join(' / ')}`);
  const cut = T.layoutTitle('a very long title that will never fit in such a narrow box', mono, { maxWidth: 100, size: 100, minSize: 20, maxLines: 2 });
  ok(cut.lines.length === 2 && cut.lines[1].endsWith('...') && cut.size === 20 && cut.widths.every((w) => w <= 100 + 1e-9), `ellipsis at the smallest size: ${cut.lines.join(' / ')}`);
  eq(T.layoutTitle('   ', mono, { maxWidth: 100, size: 50 }).lines, [], 'empty text');
  eq(T.layoutTitle('a  b\n c', mono, { maxWidth: 1000, size: 10 }).lines, ['A B C'], 'whitespace collapsed');
  eq(T.layoutTitle('mixed Case', { measure: mono.measure, has: () => true }, { maxWidth: 1000, size: 10, upper: true }).lines, ['MIXED CASE'], 'upper option');
  const a = T.layoutTitle('Determinism Check Title', mono, { maxWidth: 333, size: 120, maxLines: 3, tracking: 0.05 });
  eq(T.layoutTitle('Determinism Check Title', mono, { maxWidth: 333, size: 120, maxLines: 3, tracking: 0.05 }), a, 'deterministic');
  const t0 = performance.now();
  T.layoutTitle(Array.from({ length: 300 }, (_, i) => `w${i}`).join(' '), mono, { maxWidth: 500, size: 80, maxLines: 8 });
  ok(performance.now() - t0 < 2000, 'a long text lays out quickly');
}

// ---------------------------------------------------------------- bitmap metrics
{
  const def = { role: 'title', atlas: 'a', rect: [0, 0, 64, 16], cell: [8, 8], columns: 8, chars: 'ABC ', advance: [6, 7, 8, 4], lineHeight: 8, baseline: 7 };
  const pack = { font: (id) => (id === 'title' ? def : undefined) };
  const m = T.titleMetrics({ save() {}, restore() {} }, { kind: 'bitmap', pack, fontId: 'title' });
  eq([m.measure('ABC'), m.has('A'), m.has('D')], [(6 + 7 + 8) / 8, true, false], 'advances in line heights; missing glyphs reported');
  const lay = T.layoutTitle('abd', m, { maxWidth: 1000, size: 16 });
  eq(lay.lines, ['AB '], 'a bitmap font without lower case or D: capitals and a blank cell');
  const none = T.titleMetrics({ save() {}, restore() {} }, { kind: 'bitmap', pack, fontId: 'missing' });
  eq([none.measure('ABC'), none.has('A')], [0, false], 'a pack without the font measures nothing and never throws');
}

// ---------------------------------------------------------------- NERV card texts
{
  const n = T.nervText;
  const ph = n({});
  eq([ph.title, ph.titleLines, ph.artist, ph.artistKnown, ph.known, ph.episode, ph.credit, ph.titleJp], ['AUDIO SIGNAL', ['AUDIO', 'SIGNAL'], 'UNKNOWN ARTIST', '', false, '01', '', '音声信号'], 'nothing known: the neutral placeholders');
  const full = n({ title: 'Neon Overdrive', artist: 'Band', album: 'LP', year: '1999', episode: '07', subtitle: 'Remix' });
  eq([full.title, full.titleLines, full.artist, full.artistKnown, full.known, full.episode, full.credit, full.titleJp], ['NEON OVERDRIVE', ['NEON', 'OVERDRIVE'], 'Band', 'Band', true, '07', '“LP”  1999', 'Remix'], 'a full track');
  const titleOnly = n({ title: 'Only Title', episode: '12' });
  eq([titleOnly.artist, titleOnly.artistKnown, titleOnly.title], ['', '', 'ONLY TITLE'], 'a title never comes with a made-up artist');
  const artistOnly = n({ artist: 'Lonely Artist' });
  eq([artistOnly.title, artistOnly.artist, artistOnly.artistKnown], ['LONELY ARTIST', '', ''], 'an artist without a title takes the title slot');
  eq([n({ episode: '7' }).episode, n({ episode: 'xx' }).episode, n({ year: '99' }).year, n({ album: 'A' }).credit], ['01', '01', '', '“A”'], 'malformed episode and year are ignored');
  eq(n({ titleJp: 'ネオン' }).titleJp, 'ネオン', 'the fixed Japanese line stays without a subtitle tag');
  eq(n({ title: 'x', unit: 'U' }).unit, 'U');
}

console.log(`title-card checks passed (${checks})`);
