# Long Haul: show bible

Code: `src/shows/haul/`. Presets: `show-presets/haul/` (folder "Long Haul"). Check: `tools/check-haul.mjs`.

## World

The flight computer of an ore freighter, the LH-7 KESTREL, carrying 48,200 t of ore from a depot to home with six crew
in cryo. Its computer is AUGUR. The song is the voyage: boot, cruise, transit, home. Each plate is one screen of the
console, and every screen is a real sound visualizer.

## Style bible

- **Ground:** cold console black (`void`) with a faint drafting grid (24 px minor, 120 px major) that thumps on the
  kick. Screens, not scenes.
- **Palette (each colour has one job):**

  | Colour | Hex | Job |
  | --- | --- | --- |
  | Phosphor cyan (`cyan`) | `#5CF2FF` | Every vector line and most text |
  | Hot white (`ice`) | `#E8FDFF` | The brightest strokes, the big numerals, a fresh event |
  | Signal yellow (`yellow`) | `#FFD23F` | Index chips, highlights, countdowns, payoffs |
  | Alert (`red`) | `#FF3355` | Thresholds only |
  | Colour blocks (`teal`, `blue`) | `#14C8A8`, `#3D6BFF` | The systems tiles and waterfall ramps |
  | Transit (`violet`) | `#A47BFF` | Only while a drop plays |

- **Shapes:**
  - real 3D wireframes (ship, planet, station, coils, terrain, pods), projected with depth fade and back faces dimmed;
  - console bays with registration crosses at the corners;
  - solid colour chips with knocked-out labels;
  - chunky segmented block meters;
  - tick rails;
  - 5×7 dot-matrix numerals.
- **Type, three voices:**
  - Michroma, wide extended caps, for names and titles;
  - Share Tech Mono for data and labels;
  - VT323, the computer's own voice, for boot logs and decoded text.

  All three are loaded in `init`.
- **Texture:** a CRT pass (scanlines, phosphor mask, a rolling bar), phosphor bloom, a little grain and fringe.
- **Chrome (every plate):**
  - Header: the index chip and plate name, the mission clock in dot-matrix, the bar number and beat lamps, the 12-block
    chroma key strip, the vessel id.
  - Footer: eight systems tiles (bands; each snare flips the next tile), the ship's log ticker, and the phase chip. The
    phase chip shows the song map: PRE-FLIGHT, CRUISE, SPOOL-UP, TRANSIT, QUIET RUN, APPROACH.
- **Forbidden:** franchise names or logos, soft decorative gradients, any outcome that reads as failure. Every payoff is
  positive.

## Motion language

| Music | Console |
| --- | --- |
| Kick | The thump: the grid and vectors surge, coils throw outward, the reticle boxes pulse, a power packet runs down the ship's spine |
| Snare | The flip: one systems tile lights, brackets snap onto a target, one coil turns yellow, a gate goes yellow |
| Hats | Characters type, glyphs churn, city lights flicker |
| Bass | Mass: engine plumes, needles, sway and roll, the tunnel's roll |
| Vocals | The transmission: decode bursts, the dish rings |
| Spectrum | Always visible as an instrument: the ring, the waterfall, the terrain, the bus meters |
| Builds | The drive spools up, charge climbs to 100 %, the countdown runs in bars and then beats |
| Last beat before a drop | The console collapses to a bright line |
| Drop downbeat | A hard cut, a flash, a punch-in and shake; TRANSIT; the plate opens hot |
| Breaks | QUIET RUN: the crew bay, slow breathing, heartbeats halve |

## Arc

1. **Intro:** wake.
2. **Grooves:** orbit, scope, survey, dock.
3. **Build:** core.
4. **Drop:** jump, survey or dock at full throttle.
5. **Break:** cryo or scope.
6. **Outro:** home, ending in a power-down at the end of the song.

## Plates

- **01 wake, Cold Start.**
  - The boot log types one line per beat in VT323, and the hats advance the characters. The log reads the signal it woke
    for: the track title and artist.
  - The freighter assembles in wireframe one module group at a time, each fresh group flashing white. Kicks pulse power
    down the spine, and the engine plumes follow the bass.
  - Eight power buses show the bands.
  - Payoff: SYSTEMS NOMINAL.
- **02 orbit, Navigation.**
  - The planet turns in wireframe, with its night side darker, its far side dimmed and a 96-bar mel ring around it.
  - The ship's orbit takes eight bars, with a solid trail behind it and a dashed path ahead. The moon's orbit takes
    sixteen bars, and the snare snaps the targeting brackets onto the moon.
  - Panels: orbital elements (the period is the tempo); a burn plan rail with a burn every fourth downbeat and a beat
    countdown to it; thrusters (low, mid and high bands).
- **03 scope, Long-Range Comms.**
  - A mel waterfall in colour-block cells, with the live spectrum traced above it and peak holds.
  - A four-lane scope with persistence: wave, bass, high and kick.
  - The transmission grid decodes the track title and artist. Hats churn the undecoded cells and vocals decode bursts.
  - The dish tracks the signal.
  - Payoff: SIGNAL LOCKED at 100 % on the last bar.
- **04 survey, Terrain Survey.**
  - The landscape is built from the spectrum's history: each row is the spectrum captured when that row crossed the
    horizon. Bass is in the corridor walls and treble on the far ridges.
  - A ringed gas giant sits on the horizon.
  - Flight HUD: heading, Mach and altitude tapes, a pitch ladder that the kick jolts, the flight-path marker, a radar
    altimeter, and a cells-mapped counter that steps per beat.
  - In a drop: double speed and violet terrain (THROTTLE OPEN).
- **05 core, Drive Core.**
  - Eight torus coils spin up around the core column, and the field helices multiply.
  - The charge column fills to 100 % on the last beat.
  - The countdown runs in big dot-matrix bars, switches to beats on the last bar, and lands on 00 with JUMP lit.
- **06 jump, Transit.**
  - A star-streak shader tunnel and a rolling lattice.
  - A ring gate passes the camera exactly on every beat: downbeat gates are white and large, backbeat gates yellow.
  - Readouts: a reticle with a spectrum ring, velocity as a fraction of c, gates passed, and the corridor bar count.
  - Opens hot.
- **07 dock, Docking.**
  - The ring station closes in across the window, with collar strobes on the beat and habitat windows flickering on the
    hats.
  - The ship drifts off axis within each bar, and the RCS burn snaps it back on the downbeat.
  - X, Y and roll error meters, range, closure, and the latches.
  - Payoff: HARD DOCK on the last bar.
- **08 cryo, Crew Bay.**
  - Six cryo pods with frost rising inside, under a breathing ring with a two-bar period.
  - Six heart monitors locked to the tempo: every second beat with drums, every fourth without. Each pod is a hair behind
    the last, so the beats ripple and realign on the downbeat.
  - Tiles: heart rate (the tempo), the sleep cycle in bars, O2 and coolant.
- **09 home, Approach.**
  - The home planet's limb arcs across the frame, its night side carrying city lights.
  - A glide slope with one gate per bar runs down to the landing rings.
  - The voyage summary in tempo counters: bars flown, beats, cargo, crew.
  - Payoff: VOYAGE COMPLETE and LOG CLOSED.
  - At the end of the song the console powers down to a line, then a dot, then black.

## Rendering stills

```
node tools/render-show-stills.mjs --show haul --plates --per 3 --out <output dir>
```
