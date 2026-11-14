/** Opt-in diagnostic plate only, reached through the real show worker's ?font-test=1 path. */
import { setAssetBase } from './canvas.ts';
import { loadEngineFonts } from './engine.ts';
import { FONT_MOODS, FONT_FALLBACK, fontFor, fontFamily, loadFont, libraryFont, fontStatus, variationFor, prepareFontVariations } from './font-library.ts';
let bundled: Promise<void> | undefined;
export async function fontTestPlate(data: unknown) {
  const m = data as { mood?: string; seed?: number; time?: number; wait?: boolean; sequence?: number; assetBase?: string };
  if (!FONT_MOODS.includes(m.mood ?? '') || !Number.isSafeInteger(m.seed) || !Number.isFinite(m.time) ||
      !Number.isSafeInteger(m.sequence) || typeof m.assetBase !== 'string' || typeof m.wait !== 'boolean') throw Error('invalid font test request');
  setAssetBase(m.assetBase);
  await (bundled ??= loadEngineFonts());
  const id = fontFor(m.mood!, m.seed!);
  // Prepare the selected family before the first frame, including every quantized axis drive.
  await prepareFontVariations([id]);
  const firstFamily = fontFamily(id, m.time!, 0);
  const cv = new OffscreenCanvas(1920, 1080), ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#fff'; ctx.textBaseline = 'alphabetic';
  const labels = new OffscreenCanvas(1920, 1080), label = labels.getContext('2d')!;
  label.fillStyle = '#fff'; label.font = `28px "${FONT_FALLBACK}"`;
  label.fillText(`${m.mood!.toUpperCase()} / ${libraryFont(id).family}`, 96, 60);
  for (const [i, drive] of [0, .5, 1].entries()) label.fillText(`drive ${drive.toFixed(1)}`, 96, 130 + i * 320);
  const rows = [];
  for (const [i, drive] of [0, .5, 1].entries()) {
    const family = fontFamily(id, m.time!, drive);
    ctx.font = `150px "${family}", "${FONT_FALLBACK}"`;
    const size = Math.min(150, 150 * 1700 / Math.max(1, ctx.measureText('128 BPM 017.3').width));
    ctx.font = `${size}px "${family}", "${FONT_FALLBACK}"`;
    ctx.fillText('128 BPM 017.3', 96, 285 + i * 320);
    rows.push({ drive, family, axes: variationFor(id, m.time!, drive), size });
  }
  ctx.drawImage(labels, 0, 0);
  const bitmap = cv.transferToImageBitmap();
  return { type: 'font-library-frame', sequence: m.sequence, id, status: fontStatus(id), firstFamily, rows, bitmap };
}
