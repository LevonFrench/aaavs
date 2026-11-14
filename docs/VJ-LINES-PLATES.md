# VJ Lines plates

Twenty existing procedural neon-line plates from the VJ bank. Source: src/shows/vj. Presets: show-presets/vj. No private assets are needed.

| Family | Existing variants |
| --- | --- |
| rings | rings-neon, rings-ember-orbit |
| corridor | corridor-octagon, corridor-triangle, corridor-diamond, corridor-hex-twist |
| spokes / beams | spokes-neon, spokes-gold, beams-split |
| contours / lattice | contours-neon, contours-vortex, lattice-prism |
| pillars / ribbons / dots | pillars-ice, pillars-ember, ribbons-rainbow, dots-acid |
| horizon / shards / star | horizon-pink, shards-neon, star-eightfold, star-twelvefold |

Each plate has an eight-bar home span. Rings/corridors/spokes serve builds; beams/stars/shards/contours serve drops; contours/dots/ribbons/horizon serve calmer roles. horizon-pink opens and closes the whole-song plan. Audio and absolute beat/bar time drive shape, palette and motion; role choices are deterministic per song. The Player retains its existing shared clock and adaptive defaults; section-driven cuts are an optional setting.

Validation: npm run check, applicable builds, tools/render-show-stills.mjs --show vj (CPU SwiftShader by default), and separate live judgment. Player support does not establish offline show export.
