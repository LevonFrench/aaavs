# AVS editor model

`src/avs/editor-model.ts` is the seam between the lossless AVS parser and an editor UI. It deliberately does not execute effects.

The model recursively maps every renderer to its parser path, a human renderer name, a compact summary, its original payload, and a tagged decoded inspection. Paths are stable identities during an editing session: reordering siblings moves their paths with them. A fresh parse assigns paths from the new binary order.

The interface exposes immutable transformations for the edits that currently have source-grounded binary behavior:

- Effect List enable/disable changes only the native disable bit.
- Sibling reorder rewrites only the containing list's renderer-record order.
- Leaf payload patching accepts caller-supplied bytes verbatim and refreshes the inspector.
- Typed field patching covers Blur mode/rounding, Buffer Save direction/buffer/blend/alpha, and Set Render Mode enable/blend/alpha/line width. It changes only their native integer fields and rejects truncated payloads.

Individual renderer enable toggles are intentionally absent unless a renderer has a proven native enable field. Unknown renderers and APE payloads remain opaque and serialize byte-for-byte. Effect List header/code bytes and any zero tail are retained around rebuilt children.

Decoded inspections currently cover Effect List settings/code, SuperScope, Movement, Dynamic Movement, Blur, Set Render Mode, Buffer Save, Texer, Texer II, Convolution Filter, and Color Map. The original payload remains authoritative if a decoder cannot interpret it.

Verification:

```powershell
node tools/run-avs-editor-model-check.mjs
node tools/run-avs-editor-model-corpus-check.mjs
```

The focused check covers unchanged serialization, stable-path reorder, list enable edits, leaf payload edits, immutability, and rejected unsafe operations. The corpus check verifies byte-identical unchanged serialization across every parseable preset under `assets/avs-presets`; another root can be supplied as `--root=...`.
