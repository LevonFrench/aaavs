# Font library

The 64 curated OFL families in `show-assets/fonts/library/fonts.json` are available
through `src/show/font-library.ts`. Existing Command Center plates retain their
current fonts and drawing code. Importing the library loads only manifest data,
never font bytes. The page and every worker keep independent caches.

```ts
import { fontFor, fontFamily, variationFor, loadFont } from './show/font-library.ts';

const id = fontFor('pixel', showSeed); // deterministic manifest ID
// Inside a frame: returns immediately, using bundled Archivo until ready.
const family = fontFamily(id, mediaTime, energy);
ctx.font = `120px "${family}"`;
ctx.fillText('128 BPM 017.3', 96, 300);
// Optional preparation outside the frame, for a known drive value:
await loadFont(id, mediaTime, energy);
// Exact, continuous values for CSS font-variation-settings or other consumers:
const axes = variationFor(id, mediaTime, energy);
```

The host configures the existing `setAssetBase` adapter with its `show-assets/`
URL, and loads its bundled fonts through `loadEngineFonts` as usual. A page using
this helper outside an engine must do the same for its Archivo fallback. There
is no CDN request, outline-parser work, or wait for `FontFaceSet.ready` in this
library. Every font file is fetched once per realm, including concurrent calls.
Static weights and italic files retain their descriptors. Explicit preparation
rejects on error; a render request keeps Archivo and never starts a retry storm.

Moods: display, tech, readout, pixel, gothic, grunge, colour, serif. An unknown ID
or mood, or nonfinite seed/time/drive, is rejected. Numeric seeds use uint32 bits.
Drive clamps to 0..1 and maps to the declared axis ranges. Time is absolute,
without accumulated animation state: holding drive constant holds the shape;
a time-derived beat envelope supplied as drive animates it. Handjet starts its
ELSH range at 1 because shape 0 draws empty glyphs.

## Canvas variable fonts

In the tested Edge 154.0.4258.48 worker, changing a loaded FontFace's variationSettings
left Canvas2D pixels unchanged. Supplying settings when constructing a face
produced the expected shapes. The helper therefore uses at most 33 lazily
prepared instances per variable family (drive rounded to 1/32), sharing cached
font bytes. Static families use one instance. An unprepared drive uses Archivo
until its instance is ready; callers can prepare known values outside rendering.
The frame path does no font decoding or axis-string construction for a cached
instance. `variationFor` remains continuous and is independent of loading.

The FontFace variationSettings descriptor is specified for Window and Worker:
https://drafts.csswg.org/css-font-loading/#fontfacedescriptors-dictionary
Actual custom-axis Canvas output was verified in Edge; other browser engines
still require pixel verification.

## Verification and stills

`tools/check-font-library.mjs`, included in check:fast, verifies all bundled files,
OFL/source metadata, family sizes, every axis against METADATA.pb (including
negative ranges), deterministic mood coverage, bounded axes, seek purity,
per-realm lazy caches, static styles, bounded instance counts and failure fallback.

`tools/render-font-library-stills.mjs --chromium <browser-path>` uses the actual
`src/show-render.worker.ts?font-test=1` entry point. Its diagnostic messages are
accepted only with that opt-in URL; the plate is absent from the show registry.
Each mood gets one 1920x1080 black plate containing the requested sample at
three drive levels. The tool checks visible glyphs, changed axis pixels,
seek-replay pixel identity, all 64 real page FontFaces, and one request per file
per realm. Generated stills and JSON receipts stay gitignored.

CPU checks, builds, inspected stills and live review are separate gates.
