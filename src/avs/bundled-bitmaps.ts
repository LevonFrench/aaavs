import { type AvsBitmapResolver } from './effects/bitmap-assets.ts';

/** The Texer bitmaps of the development corpus are not part of the public tree: no bundled bitmap resolves. */
export async function loadBundledAvsBitmapResolver(): Promise<AvsBitmapResolver> {
  return () => null;
}
