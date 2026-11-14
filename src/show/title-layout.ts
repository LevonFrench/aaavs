/** Title-card layout, pure (AAAVS, docs/TRACK-INFO.md): fitting, tracking, balanced line breaking and the missing-glyph chain of
 *  src/show/title-card.ts, with no font stack imported, so the main-thread host (src/title-interstitial.ts) and checks can use it.
 *  title-card.ts re-exports everything here and adds the faces (bundled OFL fonts, pack bitmap fonts) and the drawing. */

export interface TitleOptions {
  /** Width every line must fit, px. */
  readonly maxWidth: number;
  /** Largest size, px (OFL: the CSS font size; bitmap: the line height). */
  readonly size: number;
  /** Smallest size before lines are cut with an ellipsis (default size / 4). */
  readonly minSize?: number;
  /** Most lines (default 1). */
  readonly maxLines?: number;
  /** Letter spacing in em (default 0). */
  readonly tracking?: number;
  /** Baseline-to-baseline distance in sizes (default 1). */
  readonly lineHeight?: number;
  readonly align?: 'left' | 'center' | 'right';
  /** Upper-case the text first (locale-independent). */
  readonly upper?: boolean;
  /** More lines win only when they allow a size this much larger (default 1.15: prefer fewer lines). */
  readonly linePenalty?: number;
}

export interface TitleLayout {
  readonly lines: readonly string[];
  readonly size: number;
  /** Width of each line at `size`, px. */
  readonly widths: readonly number[];
  readonly width: number;
  /** Baseline-to-baseline step, px. */
  readonly step: number;
}

/** Width of a string at size 1 without tracking, and whether the face has a character. */
export interface TitleMetrics {
  measure(text: string): number;
  has(char: string): boolean;
}

// ------------------------------------------------------------------------------------------------ glyph fallback

const ASCII_STANDIN: Readonly<Record<string, string>> = {
  '‘': "'", '’': "'", '‚': "'", '′': "'", '“': '"', '”': '"', '„': '"', '″': '"', '«': '"', '»': '"', '–': '-', '—': '-', '‐': '-', '‑': '-', '−': '-',
  '…': '...', '•': '*', '·': '.', '×': 'x', '\u00a0': ' ', '\u2009': ' ', '\u202f': ' ', 'ß': 'ss', 'Æ': 'AE', 'æ': 'ae', 'Œ': 'OE', 'œ': 'oe', 'Ø': 'O', 'ø': 'o', 'Ł': 'L', 'ł': 'l', 'Đ': 'D', 'đ': 'd', 'Þ': 'TH', 'þ': 'th',
};

/** The text a face can set: each missing character replaced by the first stand-in it has (see the module comment). Spaces stay. */
export function resolveGlyphs(text: string, has: (char: string) => boolean): string {
  let out = '';
  for (const ch of Array.from(text)) {
    if (ch === ' ' || has(ch)) { out += ch; continue; }
    const bare = (c: string) => c.normalize('NFD').replace(/[\u0300-\u036f]/g, ''), ascii = ASCII_STANDIN[ch] ?? '';
    const candidates = [ch.toUpperCase(), ch.toLowerCase(), bare(ch), bare(ch.toUpperCase()), bare(ch.toLowerCase()), ascii, ascii.toUpperCase(), ascii.toLowerCase()];
    const swap = candidates.find((c) => c && c !== ch && Array.from(c).every((x) => x === ' ' || has(x)));
    out += swap ?? (has('?') ? '?' : ' ');
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ layout

const ELLIPSIS = '…';

/** Lines of `words` split into `n` balanced lines (the widest as narrow as possible), by dynamic programming over break points.
 *  Spans are summed from word widths (kerning across words ignored), so the search costs O(n k^2) whatever the text. */
function balance(words: readonly string[], n: number, width: (s: string) => number): string[] {
  const k = words.length;
  if (n >= k) return words.slice();
  const space = width('a a') - 2 * width('a'), pre = [0];
  for (const w of words) pre.push(pre[pre.length - 1]! + width(w));
  const span = (i: number, j: number) => pre[j]! - pre[i]! + space * (j - i - 1);
  // best[m][j]: the narrowest widest line setting words[0..j) in m lines; cut[m][j]: where its last line starts
  const best: number[][] = [], cut: number[][] = [];
  for (let m = 0; m <= n; m++) { best.push(new Array(k + 1).fill(Infinity)); cut.push(new Array(k + 1).fill(0)); }
  best[0]![0] = 0;
  for (let m = 1; m <= n; m++) for (let j = m; j <= k; j++) for (let i = m - 1; i < j; i++) {
    const w = Math.max(best[m - 1]![i]!, span(i, j));
    // ties go to the longer last line (NEON / OVERDRIVE: the second line at least as long)
    if (w < best[m]![j]! - 1e-9 || (Math.abs(w - best[m]![j]!) <= 1e-9 && i < cut[m]![j]!)) { best[m]![j] = w; cut[m]![j] = i; }
  }
  const lines: string[] = [];
  for (let m = n, j = k; m > 0; m--) { const i = cut[m]![j]!; lines.unshift(words.slice(i, j).join(' ')); j = i; }
  return lines;
}

/** Characters of a word, cut into pieces that fit `max` (at least one character each). */
function hardBreak(word: string, max: number, width: (s: string) => number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of Array.from(word)) {
    if (cur && width(cur + ch) > max) { out.push(cur); cur = ch; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Lay out `text` (already resolved to the face's glyphs) with a measure at size 1. Pure. */
export function layoutTitle(text: string, metrics: TitleMetrics, options: TitleOptions): TitleLayout {
  const maxLines = Math.max(1, Math.min(8, Math.floor(options.maxLines ?? 1)));
  const size = Math.max(1, options.size), minSize = Math.max(1, Math.min(size, options.minSize ?? size / 4));
  const tracking = options.tracking ?? 0, lineHeight = options.lineHeight ?? 1, penalty = options.linePenalty ?? 1.15;
  const maxWidth = Math.max(1, options.maxWidth);
  const raw = (options.upper ? text.toUpperCase() : text).replace(/\s+/g, ' ').trim();
  const shown = resolveGlyphs(raw, (c) => metrics.has(c));
  // width at size 1 with tracking: every character but the last carries the spacing
  const unit = (s: string) => metrics.measure(s) + tracking * Math.max(0, Array.from(s).length - 1);
  const done = (lines: string[], s: number): TitleLayout => {
    const widths = lines.map((l) => unit(l) * s);
    return { lines, size: s, widths, width: Math.max(0, ...widths), step: s * lineHeight };
  };
  if (!shown) return done([], size);
  // words longer than a line at the smallest size are broken by characters first
  const words = shown.split(' ').flatMap((w) => (unit(w) * minSize > maxWidth ? hardBreak(w, maxWidth / minSize, unit) : [w]));
  let pick: { lines: string[]; size: number } | null = null;
  for (let n = 1; n <= Math.min(maxLines, words.length); n++) {
    const lines = balance(words, n, unit);
    const widest = Math.max(...lines.map(unit));
    const s = Math.min(size, widest > 0 ? maxWidth / widest : size);
    if (!pick || s > pick.size * (n > pick.lines.length ? penalty : 1)) pick = { lines, size: s };
    if (s >= size) break; // already at full size: more lines cannot help
  }
  if (pick && pick.size >= minSize) return done(pick.lines, pick.size);
  // too long even at the smallest size: fill maxLines greedily at minSize and end the last line with an ellipsis
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && unit(next) * minSize > maxWidth) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines || unit(lines[lines.length - 1]!) * minSize > maxWidth) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1] ?? kept[kept.length - 1]!;
    const tail = metrics.has(ELLIPSIS) ? ELLIPSIS : '...';
    while (last && unit(last + tail) * minSize > maxWidth) last = Array.from(last).slice(0, -1).join('').trimEnd();
    kept[kept.length - 1] = last + tail;
    return done(kept, minSize);
  }
  return done(lines, minSize);
}
