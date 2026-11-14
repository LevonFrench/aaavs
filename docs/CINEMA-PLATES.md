# Cinema plates

Five neutral procedural film-interface plates; no film logos, names or private artwork. Source: src/shows/cinema. Presets live in show-presets/cinema.

| Plate | Instruments and arc | Director roles |
| --- | --- | --- |
| scanner | Ping-pong scanner bar and three-column voice meter | intro, groove |
| sweep | Hemisphere radar; onset contacts and drop alert | build, drop |
| dial | Beat-ratcheted glyphs, bar chevrons; last-bar gate opening | intro, build, outro |
| surveil | Tracking mosaic; narrows to one subject | groove, break, breakdown |
| spinner | Teal/amber console, rails, gauges and energy ghosting | groove, drop, breakdown |

Home windows span eight bars. planShow uses song sections and song-seeded role choices; the live Player uses its shared scene clock and adaptive boundary styling. Cut on song sections is separately opt-in. The public plates use Canvas2D layers on the shared three.js show engine. Keep all frame decisions tied to media time/audio.

Validation: npm run check and applicable builds; tools/render-show-stills.mjs --show cinema produces CPU SwiftShader stills by default. Stills are separate evidence from the CPU checks. No Cinema offline export is established by Player support.
