/** Title-card typography (AAAVS, docs/TRACK-INFO.md): one primitive that sets a string (a track title, an artist, a credit line)
 *  in a bundled OFL face (src/show/type.ts, drawn with Canvas2D) or in a private pack's bitmap font (a glyph grid,
 *  src/asset-packs/draw.ts drawGlyphs), with:
 *   - fitting: the largest size up to `size` (not below `minSize`) at which every line fits `maxWidth`;
 *   - tracking: letter spacing in em, scaled with the size;
 *   - line breaking: up to `maxLines` balanced lines (the widest line as narrow as possible), a word too long for a line broken
 *     by characters, and an ellipsis when the text still does not fit;
 *   - missing glyphs: each character a face lacks becomes its other case, its unaccented letter, an ASCII stand-in for typographic
 *     punctuation, `?`, or a blank cell, in that order; never a throw or a tofu box.
 *  `layoutTitle` is pure (any measure function), so checks test it without fonts; `drawTitle` draws a layout. Deterministic: no
 *  randomness or time. */
import type { AssetPack } from '../asset-packs/pack.ts';
import { glyphAdvance } from '../asset-packs/pack.ts';
import { drawGlyphs, type SpriteContext } from '../asset-packs/draw.ts';
import { font as cssFont, ot } from './type.ts';

/** A bundled OFL family (type.ts `F.*`), horizontally squeezed by `sx` and emboldened by a stroke of `bold` x size; or a pack bitmap font. */
export type TitleFace =
  | { readonly kind: 'ofl'; readonly family: string; readonly sx?: number; readonly bold?: number }
  | { readonly kind: 'bitmap'; readonly pack: AssetPack; readonly fontId: string; readonly pixelSnap?: boolean };

export { resolveGlyphs, layoutTitle, type TitleOptions, type TitleLayout, type TitleMetrics } from './title-layout.ts';
import { layoutTitle, type TitleOptions, type TitleLayout, type TitleMetrics } from './title-layout.ts';

// ------------------------------------------------------------------------------------------------ faces

/** Metrics of a face (an OFL face needs the engine fonts loaded; a bitmap face reads the pack's glyph grid). */
export function titleMetrics(ctx: SpriteContext & Pick<CanvasRenderingContext2D, 'measureText' | 'font' | 'letterSpacing'>, face: TitleFace): TitleMetrics {
  if (face.kind === 'bitmap') {
    const def = face.pack.font(face.fontId);
    const unit = def ? 1 / def.lineHeight : 1;
    return {
      measure: (s) => (def ? Array.from(s).reduce((w, ch) => w + (glyphAdvance(def, ch) ?? def.cell[0]), 0) * unit : 0),
      has: (ch) => !!def && glyphAdvance(def, ch) !== undefined,
    };
  }
  const sx = face.sx ?? 1;
  let outline: { charToGlyphIndex(c: string): number } | null = null;
  try { outline = ot(face.family); } catch { /* fonts not loaded: trust the canvas */ }
  return {
    measure: (s) => {
      ctx.save(); ctx.font = cssFont(face.family, 100); ctx.letterSpacing = '0px';
      const w = ctx.measureText(s).width / 100;
      ctx.restore();
      return w * sx;
    },
    // the CSS font falls back to the bundled JP sans, which covers kana and the common kanji
    has: (ch) => !outline || outline.charToGlyphIndex(ch) > 0 || /[\u3000-ヿ㐀-鿿＀-￯]/.test(ch),
  };
}

/** Lay out and draw a title at (x, y): y is the first line's baseline (OFL) or top (bitmap); `align` is about x. Returns the layout. */
export function drawTitle(ctx: SpriteContext & Pick<CanvasRenderingContext2D, 'measureText' | 'font' | 'letterSpacing' | 'fillText' | 'strokeText' | 'lineWidth' | 'lineJoin' | 'strokeStyle' | 'fillStyle' | 'textAlign' | 'textBaseline' | 'scale'>,
  text: string, x: number, y: number, face: TitleFace, options: TitleOptions & { readonly color?: string }): TitleLayout {
  const metrics = titleMetrics(ctx, face);
  let lay = layoutTitle(text, metrics, options);
  if (face.kind === 'bitmap' && face.pixelSnap !== false) {
    // pixel art: whole-number scales of the font's own line height when the size allows one
    const def = face.pack.font(face.fontId);
    if (def && lay.size >= def.lineHeight) { const s = Math.floor(lay.size / def.lineHeight) * def.lineHeight; lay = { ...lay, size: s, widths: lay.widths.map((w) => (w * s) / lay.size), width: (lay.width * s) / lay.size, step: (lay.step * s) / lay.size }; }
  }
  const align = options.align ?? 'left', tracking = options.tracking ?? 0;
  lay.lines.forEach((line, i) => {
    const w = lay.widths[i]!, ly = y + i * lay.step;
    const x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    if (face.kind === 'bitmap') {
      const def = face.pack.font(face.fontId), scale = def ? lay.size / def.lineHeight : 1;
      drawGlyphs(ctx, face.pack, face.fontId, line, x0, ly, lay.size, { scale, letterSpacing: def ? tracking * def.lineHeight : 0 });
      return;
    }
    const sx = face.sx ?? 1;
    ctx.save();
    ctx.font = cssFont(face.family, lay.size);
    ctx.letterSpacing = `${tracking * lay.size}px`;
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    ctx.translate(x0, ly); ctx.scale(sx, 1);
    if (options.color) ctx.fillStyle = options.color;
    ctx.fillText(line, 0, 0);
    if ((face.bold ?? 0) > 0) { ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = lay.size * face.bold!; ctx.lineJoin = 'miter'; ctx.strokeText(line, 0, 0); }
    ctx.restore();
  });
  return lay;
}
