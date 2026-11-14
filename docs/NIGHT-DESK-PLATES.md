# Night Desk: show bible

Working name. Code: `src/shows/night-desk/`. Presets: `show-presets/night-desk/` (folder "Night Desk").
Check: `tools/check-night-desk.mjs`. Long Haul (`src/shows/haul/`) is the
worked example for the plate structure, and the Command Center set is the yardstick for density and movement.

## Where it comes from

This show is a sibling of the Command Center set, drawn from the computer screens and hardware in the work of
Masamune Shirow, Katsuhiro Otomo, Mamoru Oshii and Yoshiaki Kawajiri. The reference catalogue of those interfaces is not part of this repository. Entry ids below (OSH-GITS-01 and so on) are the
catalogue's own ids.

Everything here is original procedural drawing in the manner of those screens. No frame, logo, character, mecha design
or line of on-screen text from the works is reproduced. In-frame text is our own; the subject of every record is the
track that is playing. Public names are neutral.

The evidence is uneven and the plate list says so: Oshii's films and Kawajiri's Cyber City Oedo 808 are well
documented; Otomo has four catalogue entries, all from Akira; nothing drawn by Shirow himself could be sourced, so his
plates rest on the 1995 film made from his manga and, for the walker bay, on a manner that the catalogue does not
document (marked "unsourced manner" below).

## World

The night desk of a city's public-security bureau. One operator, one console, and a patch bay into every system in the
city: optics, air picture, records, vehicles, street cameras, a research lab. Each plate is one channel the desk has
patched in. The song is the shift: sign on, patrol, a trace that closes, a pursuit, the quiet hours, sign off.

## Style bible

- **Ground:** tube black with a fine scanline weave. Screens, not scenes. Each channel is a different tube, so the
  dominant hue changes plate to plate; the jobs of the colours do not.
- **Palette (every colour has one job across the whole set):**

  | Colour | Hex | Job |
  | --- | --- | --- |
  | Phosphor green (`green`) | `#35F07A` | Live sensing: scans, optics, traces, anything the desk is looking at now |
  | Pea green (`pea`) | `#A6D84A` | Predicted or projected: routes ahead, dial bars, vectors |
  | Cyan (`cyan`) | `#3FE6F0` | Data at rest: records, wireframe subjects, text columns, blueprints |
  | Magenta (`magenta`) | `#E64FC8` | Classification: file frames, headings, restricted areas |
  | Amber (`amber`) | `#FFA71A` | Time and position: every clock, counter, LED digit, map tag and sector panel |
  | Signal red (`red`) | `#FF3B30` | Thresholds and hot hardware: the lab's light, alerts, the REC dot |
  | Slate (`slate`) | `#27405E` | Map grounds and dead tubes |
  | White (`white`) | `#F2F7F4` | The cursor, a fresh event, callout text |
  | Blue (`blue`) | `#3D74FF` | Structure: blueprints, panel borders, the one-hue range display |
  | Mint (`mint`) | `#8CF5CF` | Analogue instrument faces (Flight Deck only) |
  | Ice (`ice`) | `#A9D8FF` | Camera pictures (Street Watch only) |

  The Sector Map's four region inks (purple, dark green, blue, olive) are map inks, used nowhere else.

- **Shapes:** wireframe subjects in real 3D (a slab that scans them, depth fade); steep-perspective city blocks; thin
  single-line frames with a tab, never a filled panel; callouts on angled leader lines with a rule under the text;
  triangle track symbols with numeric tags; ring reticles made of broken arcs; tick scales; boxed three-digit readouts;
  rows of micro-text that reads as dense print; lamp banks; round dials with wedge scales.
- **Type, three voices:**
  - Chakra Petch bold caps for headings (the file tab, the plate name);
  - Share Tech Mono for data, tags and logs;
  - the desk's own voice: seven-segment amber digits for every clock and counter, and short Japanese sans labels
    (bundled subset only) beside their Latin twins. `tools/check-night-desk.mjs` fails on a glyph outside the subset.
- **Texture:** a CRT pass (scanlines, phosphor mask, rolling bar), bloom on the line work, light grain.
- **Chrome (every plate, compact):** one header line and one footer line, no boxes.
  - Header: channel chip and plate name, the running timecode with its REC dot, bar number and beat lamps, the shift
    phase from the song map (SIGN ON, PATROL, CLOSING, PURSUIT, NIGHT WATCH, SIGN OFF), bars left in the section.
  - Footer: a 32-band line-level strip, the desk log ticker, tempo.
  Every field is true: nothing in the chrome is filler.
- **Forbidden:** logos and franchise names; hexagon lattices and hazard stripes (they belong to Command Center);
  soft gradients as decoration; filled panel boxes; outcomes that read as failure or harm. Every payoff is positive:
  a fix, a match, a clear picture.

## Motion language

| Music | Desk |
| --- | --- |
| Kick | The refresh: the tube redraws. The scan slab steps, the radar picture re-plots, the cursor moves one cell, line work surges |
| Snare | The lock: brackets snap to a target, a row gets its check mark, an amber tag stamps |
| Hats | Print: number blocks churn, text columns scroll, glyph rows advance |
| Bass | Mass: bars wobble, range rings breathe, needles deflect, the wireframe swells |
| Vocals | The voice channel: callouts appear, the intercept trace rises |
| Spectrum | Always an instrument: block heights, column densities, the range profile, the dial bank, the pattern rings |
| Builds | The trace closes: progress to 100 %, countdown in bars then beats, reticle arcs multiply |
| Last beat before a drop | The tube collapses to a line, then a dot |
| Drop downbeat | Hard cut, flash, punch-in and shake; PURSUIT; the plate opens hot |
| Breaks | NIGHT WATCH: one tube lit, slow sweeps, timecode and breathing |
| Entry | A top-down wipe over one beat (the channel is patched in), not a flicker |

## Arc and rotation

The director changes channel every eight bars (sixteen for a long intro or outro part is allowed to split in two).
Roles: intro `scan`; grooves `trace`, `file`, `sector`, `plot`; builds `lab`, `cluster`; drops `trace`, `cluster`,
`plot`; breaks `watch`, `file`; breakdowns `watch`, `sector`; outro `watch`.

## Plates in this pass (eight)

- **01 scan, Full Scan** (intro; OSH-GITS-01, -02, -12).
  - A green wireframe solid of revolution on black, tilted. Its profile is the mel spectrum, so the object being
    scanned is the sound. A triple-line slab frame sweeps front to back once per bar and leaves a dim trail; the kick
    steps it.
  - Corner legend that stays still; a lower-right number block that churns on the hats; a wobbling bar device on the
    bass with the left and right waveforms; an axis tripod; radial dials whose pea-green bars bounce on the snare.
  - Arc: passes counted against the window. Payoff: SCAN COMPLETE at 100 %.
- **02 trace, Pursuit Trace** (groove, drop; OSH-GITS-03, -05, -17).
  - A green city in steep perspective: roads a yellower green, blocks brighter, block heights from the spectrum's
    history. A pea-green route runs ahead; a white triangle (the unit) closes on an amber gate marker.
  - A translucent green box carries speed (from the tempo), distance and a countdown in bars and beats to the end of
    the window; the snare snaps the brackets; gate numbers float over the road.
  - In a drop: buildings stripped, black ground, double speed. Payoff: the countdown holds 00:00, IN SIGHT.
- **03 plot, Air Picture** (groove, drop; OSH-PAT-01 to -04).
  - A slate map of a fictional coast in thin green line work over a dark grid. Amber sector panels slide and resize on
    the bar. Green triangle tracks with numeric tags and leader lines step once per beat: the picture only redraws
    when the sweep comes round.
  - Side instruments: a one-hue blue range display (arcs, tick scales, two boxed three-digit readouts that are the bar
    and the beat), and a white station list whose check boxes fill on the snare.
  - In a drop the field turns to the amber scanline scope with red track chains. Payoff: PICTURE CLEAR.
- **04 file, Case File** (groove, break; KAW-OEDO-01, -02).
  - A magenta frame with a tab and a heading bar; a cyan number line; a blue-bordered panel with white rows. The
    subject of the file is the track: title, artist, album.
  - Centre: a cyan wireframe figure, unarmed, with white callouts on angled leaders. Each callout measures the music:
    tempo, key, low, mid and high levels, loudness. Vocals raise callouts; the mesh swells with the bass.
  - Payoff: the last row fills and the file is stamped MATCH.
- **05 sector, Sector Map** (groove, breakdown; KAW-OEDO-03, -06, -07).
  - A full-bleed map of stepped, pixel-edged regions in purple, dark green, blue and olive, crossed by two white
    horizontal and two white vertical lines that move one cell per beat. The regions are thresholds of a field the
    bass shifts.
  - An electric-blue blueprint of streets draws over it; a two-screen handheld inset shows the orange street grid
    with cell labels and a compass that turns with the stereo balance.
  - Payoff: the cross hairs meet on the amber cell, POSITION FIXED.
- **06 cluster, Flight Deck** (build, drop; KAW-OEDO-08, -09).
  - An analogue instrument cluster in mint green and orange on black: a large dial with a white needle and red wedge
    scale (loudness), ring gauges (bands), tall tape gauges (bass, treble), a horizon indicator (stereo balance), a
    tempo dial, indicator lamps (kick, snare, hat).
  - Amber LED boards above carry true counters. In builds the needles climb and the lamps flicker faster.
  - Payoff: all lamps steady, CLEARED.
- **07 lab, Pattern Lab** (build; OTO-AKIRA-01, -04).
  - The whole frame red, the screens the only other hues. Centre: a circular pattern display, concentric rings laid
    down one per beat from the spectrum, crude and bright. Around it four small tubes (pink, orange, teal traces),
    keypad blocks and a lamp bank that lights a pattern from the chroma.
  - Arc: the pattern grows ring by ring to the threshold line; the countdown runs in bars, then beats.
  - Payoff: the count lands on 00 and holds, PATTERN STABLE.
- **08 watch, Street Watch** (break, breakdown, outro; OTO-AKIRA-02, OSH-PAT-05, OSH-GITS-13, -19).
  - A two-by-four wall of small tubes in a dark room, pale blue on black. Each tube is a camera on the sound: the
    waveform, the spectrum, the stereo figure, the chroma wheel, the envelopes, the beat grid. Each carries a running
    timecode and a REC dot.
  - One tube is live at a time (it moves on the snare); the others hold their last picture a little longer.
  - Payoff: ALL FEEDS CLEAR. At the end of the song the tubes switch off one by one.

## Plates added in the second pass (three)

- **09 optic, Optic Feed** (build; OSH-GITS-06, -07, -09). A grainy green camera view of a hall (cold blue in a break). The
  reticle is a set of broken white arcs: one more for every eighth of the window, each thicker and steadier, turning against
  each other with the bass; the newest flickers on the hats. A ring of pea ticks is the spectrum. A small tracking reticle
  wanders and converges; the snare snaps its brackets. Gyro spiral, left and right tapes, the count to lock. Payoff: the
  hold dot and LOCK HELD.
- **10 globe, Positioning** (groove; OSH-GITS-04). A pale wireframe globe with its far side dimmed; twelve station dots, each
  sized by one band; a spectrum tick ring; one rim triangle per snare; uplink rings on the vocals. In the last third the view
  turns the selected station to the front and closes on it. Readouts, a boxed mode, the station list. Payoff: FIX ACQUIRED.
- **11 archive, Deep Archive** (break, breakdown; OSH-INN-02 to -04, OSH-AVA-01). Amber on black. A stack of outlined cards
  over a dotted floor, each card's width one band, so the stack is the spectrum on end. Character strings float at several
  depths and change on the hats. Broken rings round a card follow the chroma. An index row with a lens that steps one cell per
  beat. Payoff: RECORD FOUND.

## Plates added in the third pass (three)

- **12 tap, Line Tap** (groove; KAW-OEDO-04, -05). Two narrow strips of dense cyan print with a dark channel between them;
  the print scrolls on the hats. In the channel the carrier is the waveform drawn top to bottom with phosphor ghosts, between
  decode columns whose rows lock one at a time (the newest flashes on the snare). Turning ellipse diagrams (bass), a circuit
  whose nodes are the bands, flat target discs over a white grid (low, mid, high) with a pulse on the kick. Payoff: LINE CLEAN.
- **13 vault, Cold Vault** (break, breakdown; OTO-AKIRA-03). Blue-grey gloom and one red lamp. A wireframe tank wrapped in
  double-line pipes and hung with cables breathes on a two-bar cycle and swells with the bass. A manifold of sixteen sight
  glasses is the spectrum. Four analogue dials: core (colder the quieter the music), pressure, flow, level. Payoff: STABLE.
- **14 bay, Service Bay** (groove; SHI-FUCHI-01 for the idea of a walker only; the manner of a schematic with margin notes is
  not documented in the catalogue). A six-legged walker of our own design in white on a blue floor grid: one leg lifts and
  sets down on every beat, the hull bobs with the bass, callouts follow the knees and read each leg's load (a band), the
  lenses blink on the hats. Service notes, a checklist, the gait panel. Payoff: SERVICE COMPLETE.

## Status

- Built: the kit, the plate base, the grammar and all fourteen plates (eight in the first pass, three in each of the next two); presets in `show-presets/night-desk/`; installer names in
  `tools/install-show-presets.mjs`. The release collection installer (`tools/install-release-collection.mjs`) does not install this show.
- CPU check: `tools/check-night-desk.mjs` (in `check:mpc`) passes: registration, presets, installer names, neutral and original text,
  the Japanese subset, no wall clock, the eight-bar rotation on the reference map, the drop grammar.
- Stills: entry, middle and end of every planned window, software rendered, and one sheet per plate beside Command Center stills
  (`tools/compare-show-stills.py`). Read against Command Center: the frames are full and the payoffs are visible; Air Picture and
  Pursuit Trace carry less small print than their Command Center counterparts, which is the first thing to add if more density is wanted.
- Not done: hardware-GPU frame rate, live mode review and 4K review. Every plate in this bible is built.

## Rendering stills

```
node tools/render-show-stills.mjs --show night-desk --plates --per 3 --out <output dir>
python tools/compare-show-stills.py <night desk stills> <command center stills> <out dir> scan=boot trace=radar plot=city file=magi sector=harmonics cluster=target lab=battery watch=psycho optic=target globe=radar archive=sync tap=harmonics vault=psycho bay=city
```
