# Original Type FX replacements

The release replaces dune, filament, plasma and paint with newly authored GLSL. A fresh writer received only an interface and behavior specification; it did not read the previous four implementations, shader bundle, references, source history, or web examples. Effect ids and host uniforms are preserved.

- Dune: independently composed broad ridge waves and fine cross-ripples.
- Filament: bent stream coordinates and narrow periodic thread families.
- Plasma: a travelling shear field and product of two phase sheets.
- Paint: a directional source-sampling smear and broad pigment pools.

The shaders use sampled RGB intensity for glyph coverage because alpha is the pipeline's focus channel, not opacity. At zero effect progress the source sample is returned unchanged. Every effect is stateless and preserves source alpha.

Source generation and CPU checks are separate from shader execution, software stills, hardware performance, and live visual review. This provenance record alone establishes none of them.

Software evidence: `node tools/check-type-fx-software.mjs` compiled all four effects using SwiftShader at 384 x 216. Zero-envelope identity, seek replay, idle hold, focus-channel preservation, motion and audio-response checks passed with no GL errors. The saved synthetic stills were inspected for visible, coherent output. This does not establish full-show behaviour, hardware performance, or live visual review.

## Other historical technique references

References 12 (fluid particles) and 16 (buffer points) were available only as prose notes and source stubs, not the original shaders. Their described ideas are semi-Lagrangian advection/Jacobi pressure solving, storing structured node data in a small texture, and drawing nearest-neighbour links with a clamped segment projection. The current implementation adds audio-driven forces and link styling, bounded replay epochs, and two neighbours per node. These observations are a source review, not proof of independent provenance: a line-by-line comparison with the absent originals could not be completed. They do not inherit the four-effect clean-room claim above.

Hash without Sine is identified separately in THIRD-PARTY-NOTICES.md; the original header has not been verified. Renaming comments or regenerating the bundle does not resolve that provenance gap.
