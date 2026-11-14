# Node Studio cookbook

This page teaches Node Studio by example. Part 1 opens eight graphs from the **VJ Bank** and explains, node by node, how each one makes its picture and follows the music. Part 2 gives three recipes that you build yourself from documented nodes.

It describes Node Studio **as built**. Where the original design plan (not part of this repository) says something different, the difference is listed only in [Design and build differences](#design-and-build-differences). There are no screenshots yet, so the UI is described in words.

Related pages:

- [README](README.md): overview of the Node Studio documentation.
- [Editor guide](editor-guide.md): every pane, control and shortcut.
- [Node reference](node-reference.md): every node kind, socket and parameter.
- [Signals and modulation](signals-and-modulation.md): signal nodes, drivers, meters, MIDI/OSC and lanes.
- [Groups and the AVS node](groups-and-avs.md): subgraphs and the classic AVS preset node.
- [Graph format](graph-format.md): the graph file, the URL hash and the compiler.
- [Troubleshooting](troubleshooting.md): error messages and fixes.

Source references are paths relative to the repository root, with line numbers. The compile summaries quoted below ("compiles · 4 layers → 3 passes · 2 targets") come from running the graph compiler on the CPU. They are not visual checks: nobody has looked at a GPU picture for this page.

## Contents

1. [Before you start](#before-you-start)
2. [How every bank graph is built](#how-every-bank-graph-is-built)
3. [Part 1: eight bank graphs](#part-1-eight-bank-graphs)
   1. [Dark vortex · Study](#1-dark-vortex-study)
   2. [Crossed Apertures](#2-crossed-apertures)
   3. [Paired arc corridor · Study](#3-paired-arc-corridor-study)
   4. [Counterphase Gate](#4-counterphase-gate)
   5. [Orbital Loom](#5-orbital-loom)
   6. [Blue polygon iris · Study](#6-blue-polygon-iris-study)
   7. [Random wire triangles · Study](#7-random-wire-triangles-study)
   8. [Prismatic Switchyard](#8-prismatic-switchyard)
4. [Part 2: build it yourself](#part-2-build-it-yourself)
   1. [Recipe A: a breathing spectrum ring](#recipe-a-a-breathing-spectrum-ring)
   2. [Recipe B: a kick that lights the whole picture](#recipe-b-a-kick-that-lights-the-whole-picture)
   3. [Recipe C: a fader you can record](#recipe-c-a-fader-you-can-record)
5. [Patterns to reuse](#patterns-to-reuse)
6. [Quirks found in the bank](#quirks-found-in-the-bank)
7. [Design and build differences](#design-and-build-differences)
8. [Code map](#code-map)

---

## Before you start

### Open a bank graph

1. Open Node Studio at `/studio-next` on the dev server (see [Opening Node Studio](editor-guide.md#opening-node-studio)).
2. In the library on the left, click the **VJ Bank** tab.
3. The rows come in two groups. **VJ · Original companions** rows show the meta text `new`. **VJ · Reference studies** rows show `study`. Rows are sorted by group, then by name.
4. Hover a row to read its summary and its approximation notes. Type in **Search** to filter by name, group or summary.
5. Click a row to load it. The graph file is fetched the first time you choose it.

The top of the VJ Bank tab also has the link **Open paired gallery** (`/presets/node-video/gallery.html`). Each gallery card has an **Edit this graph** button. It opens Node Studio with the graph packed into the URL hash (`#g1.…`).

### Save before you switch

- Loading any entry replaces the document and clears the undo history. There is no "unsaved changes" prompt.
- The bank files on the server are read-only. Keep your edits with **Ctrl+S**, which downloads `<graph name>.aaavs.json`, or with **Copy URL**.
- There is no "new empty graph" command. To start fresh, load a small graph and change it. To rename it, click empty canvas so that nothing is selected, then edit **Name** in the Properties **Preset** group.

### What the bank is

- 66 graphs in 33 pairs, listed in `presets/node-video/manifest.json`.
- Each pair has a **study** (a native reconstruction of a motif from a reference video) and an **original companion** (a deliberate variation with at least one different pass type).
- No footage, images or audio from the reference videos ship with the bank.
- Every entry is marked `"visualStatus": "draft"` in the manifest. Visual review is pending.
- The bank runs only in Node Studio. The Player and the MPC build do not load it.

### Musical time at the capture tempo

The bank was captured at 128 BPM. All its timing is in beats and bars, so it scales with the tempo. At 128 BPM:

| Unit | Length |
|---|---|
| 1 beat | 0.469 s |
| half (2 beats) | 0.938 s |
| 1 bar (4 beats) | 1.875 s |
| 2 bars | 3.75 s |
| 4 bars (16 beats) | 7.5 s |

---

## How every bank graph is built

All 66 graphs were written by one generator, `tools/node-studio/video-preset-builder.ts`. They share one layout. Learn it once and every bank graph reads the same way.

### The structure nodes

| Title on the canvas | Node id | Kind | Role |
|---|---|---|---|
| Palette | `~palette` | palette | The four colours: `bg`, `primary`, `secondary`, `accent`. |
| Black | `~black` | black | The start of the picture chain. |
| Mix 1, Mix 2, … | `<layer>~mix` | mix | One per layer. Holds its blend and opacity. |
| Hold | `<layer>~gate` | gate | One per layer. Always on. |
| Finish | `~post` | post | Bloom, exposure, vignette and grain of the final picture. |
| Protected output | `~output` | output | The picture. |

Every **Hold** gate has the same settings: Pulse `bar`, Euclid 1 / 1, Probability 1, A · H · R 0 · 256 · 0 beats, Lands on `start`. This is the compiler's always-on timing (`src/graph/compile.ts:80-85`). Every layer therefore sits at full strength all the time. **No motion in the bank comes from a Gate.** The label "Hold" replaces the automatic Gate title ("Sustain" or "Pulse").

### The picture chain

- Layers are listed bottom to top. The Mix just above Black is layer 1.
- Sources use the **Add** blend. Operators use **Replace**: an operator draws the whole frame again with its effect applied. Which setting crossfades the effect with the untouched frame depends on the operator. For the modern-FX operators the bank uses (neon, bloom, chromatic), only **Amount** does: the shader returns `mix(plain, effect, clamp(Amount, 0, 1))` (`src/shaders/op-modernfx.wgsl:116`). On some other operators, such as tile, **Mix** is the crossfade (`src/shaders/op-tile.wgsl:232`).
- Every graph ends with the same two operators: **neon** (`video-neon`: Strength 0.45, Radius 0.85, Detail 0.7, Mix 0.2, Speed 0.25) and then **bloom** (`video-glow`: Strength 0.85, Radius 2.1, Mix 1, Speed 0.25). Neon adds a tight halo around bright edges. Bloom adds a glow from pixels brighter than 0.55, sampled 3 × Radius pixels apart. Both glow harder when the music is loud (`src/shaders/op-modernfx.wgsl:31-41, 84-96`). The bank stores no Amount on either, so both run at full strength (Amount 1, `src/ops/modernfx.ts:17, 40`). Neon's Mix 0.2 is not a 20% blend: it only sets how far the halo is tinted toward the layer colour, `tint = mix(1, colour × 1.45, Mix × 0.45)` (`src/shaders/op-modernfx.wgsl:95`). Bloom (mode 0) and chromatic (mode 1) do not read Mix at all (`src/shaders/op-modernfx.wgsl:31-45`).
- Every bank layer runs at **Resolution 1**. Layers you add yourself start at 0.5.

### Cores and shoulders

The generator splits every `scope` layer into two layers that draw the same shape. The one exception is a scope whose id is `core`, such as the centre point in Paired arc corridor.

| Layer | Label ends with | Thickness | Opacity |
|---|---|---|---|
| Shoulder (underneath) | `· shoulder` | 4.4 × the core (0.0616 for a 0.014 core) | low: 0.20 × the scope's authored opacity, 0.06 to 0.2 (`tools/node-studio/video-preset-builder.ts:587`). The 0.06 is Pink crescent horizon and Pink Lens Stage, whose `orbit` scope is authored at 0.3 (`:434`). |
| Core (on top) | `· core` | thin (0.014 to 0.018) | high, 0.9 to 1 |

Both layers receive the same drive wires, so they always move together (`tools/node-studio/video-preset-builder.ts:581`). A faint wide stroke under a thin bright stroke, plus neon and bloom, reads as a glowing tube.

### The musical groups

Every bank graph embeds two group definitions, used or not: **Musical accent** (`video-accent`) and **Musical sweep** (`video-sweep`). The two iris pairs add a third, **Musical aperture** (`video-breathe`). They are defined in `tools/node-studio/video-preset-builder.ts:103-137` and `:314-321`.

**Musical accent.** A value that jumps up on each pulse and decays back.

| Input (label) | Default | Write | Feeds inside |
|---|---|---|---|
| Division | `beat` | Structural | the pulse's division |
| Attack (beats) | 0.025 | Live | Envelope · Attack |
| Hold (beats) | 0.08 | Live | Envelope · Hold |
| Release (beats) | 0.6 | Live | Envelope · Release |
| Rest value | 0.8 | Live | Map Range · To min |
| Accent value | 1.2 | Live | Map Range · To max |

Inside: **Musical pulse** (a Pulse node, Euclid 1 / 1, probability 1) → **Envelope** → **Map Range** (0..1 to Rest value..Accent value, Clamp on). The output **Value** is the Map Range result. With the defaults at 128 BPM the value rises in about 12 ms, holds for about 38 ms and falls back in about 281 ms. Between pulses it sits at Rest value.

**Musical sweep.** A value that ramps once per period.

| Input (label) | Default | Feeds inside |
|---|---|---|
| Period (bars) | 2 | LFO · Period (bars) |
| Phase | 0 | LFO · Phase |
| Start | 0.08 | Map Range · To min |
| End | 2.2 | Map Range · To max |

Inside: **LFO** (shape `saw`) → **Map Range** (Clamp on). The output rises in a straight line from Start to End over one period, then jumps back to Start. If Start is larger than End, the value falls instead.

**Musical aperture.** The same as Musical sweep, but the LFO shape is `triangle`. The value goes Start → End → Start over one period, with no jump.

All three are **pure**: their value depends only on the musical clock, never on the wall clock or on earlier frames. Seeking to a beat gives the same value as playing up to it. Sweeps and apertures follow the song map's bars when a map covers the current time. Accents count beats from beat 0, so a `bar` accent is always 4 beats (see [Signals and modulation](signals-and-modulation.md)).

Do not confuse these with the library's built-in groups **Sustain** and **Accent pulse**. Those wrap a Gate node and output 0..1. On a Mix's **Gate** input they become the layer's own timing. Musical accent contains its own Map Range, so it outputs a value between Rest value and Accent value that you can wire into any parameter.

### Where the motion comes from

A bank picture moves for three reasons:

1. **Drive wires** from the musical groups replace a parameter or a Mix opacity every frame.
2. **Each pass's own clock.** Settings such as Spin period, Rot (bars), Spin turns (/bar) or the V2 "period (bars)" settings turn the picture on the beat clock.
3. **Each pass's own audio reaction**, computed on the GPU. For example, every `scope` stroke thickens with waveform amplitude and the air band, and brightens with waveform amplitude alone (`src/shaders/src-scope.wgsl:84-91`). The graph does not route this reaction. The thickening is `1 + Weight var × (1.8 × amplitude + 0.7 × air − 0.35)`, floored at 0.25. **Weight var** is a stored scope parameter (writer fallback 0.7, clamped to 0..1, `src/sources/scope.ts:102`); set it to 0 for a uniform stroke. The brightening, `0.55 + 0.75 × amplitude`, is the part the graph cannot switch off.

No bank graph uses a live, map or lane signal: no Audio bands, Onset classes, Section, Song features, MIDI / OSC control or Step lane. The CPU check `tools/video-preset-check.ts` confirms that every bank graph compiles for offline export and that its drive values are the same whatever order you seek in.

### Reading a bank graph in the editor

- **Nodes are saved collapsed**, except **Black**, **Finish** and **Protected output**, which are saved expanded in every bank graph. A collapsed node shows only its frame sockets, its wired inputs and its outputs. Click ▸ in its header, or select it and press **H**, to expand it. This is an undoable edit.
- **Select a pass node.** Properties shows **Parameters**, then its Mix's **Composite** group (Blend, Opacity, Colour, Resolution), then its **Gate** group.
- **A wired parameter** shows a row naming its source, such as `Musical accent · value`, above its base-value field. The base value stays stored, but it has no effect while the wire is there.
- **Click a wired input socket** to open the Driver view: the source chain, **Now**, **Base value**, **Range** (only when a Map Range node is in the chain), a **Last four bars** trace while playing, and the **Seek** class. Almost every bank drive wire comes from a group instance (Musical accent, sweep or aperture). The chain stops at the group node and does not look inside it, so for those sockets the chain is a single chip, such as `Musical accent`, the **Seek** chip reads `pure`, and there is no **Range** row (`src/studio-next/index.ts:323, 325, 328`). Range appears only when a raw Map Range node is in the chain, as in Random wire triangles or the Part 2 recipes.
- **Select a group instance** and press **Enter**, or click **Enter group** in Properties, to see its inner nodes. **Alt+↑** leaves.
- **The header chip** shows the compile summary, for example `compiles · 4 layers → 3 passes · 2 targets`. *Passes* counts GPU passes after merging: consecutive source layers with the same resolution draw in one pass, unless a blend needs the picture underneath (only XOR does). *Targets* counts render targets.
- Two comment frames label the canvas: **Picture · <graph name>** around the layers and **Music · editable musical groups** around the group instances. The Music frame's note reads "Absolute beat clock; no wall time and no accumulated parameter writes."

---

## Part 1: eight bank graphs

The walkthroughs go roughly from the simplest idea to the most complex. They are not in size order: Paired arc corridor (#3, 82 nodes) is larger than the three graphs after it. Dark vortex · Study (#1, 17 nodes) ties for smallest with Dot wall stage · Study and Horizontal stripe corridor · Study, and Prismatic Switchyard (#8, 128 nodes) is the largest.

| # | Graph | File in `presets/node-video/` | Layers → passes | What it teaches |
|---|---|---|---|---|
| 1 | Dark vortex · Study | `dark-vortex-study.graph.json` | 4 → 3 | One accent on one parameter |
| 2 | Crossed Apertures | `barcode-hourglass-remix.graph.json` | 6 → 6 | A chain of operators over one source |
| 3 | Paired arc corridor · Study | `paired-arc-corridor-study.graph.json` | 24 → 3 | Phase-offset sweeps, one output to many inputs, a falling range |
| 4 | Counterphase Gate | `diamond-runway-remix.graph.json` | 18 → 5 | Polygons from a scope, a rotating mirror fold |
| 5 | Orbital Loom | `orbital-dash-rings-remix.graph.json` | 10 → 3 | Rings made of spectrum caps, two accents with different shapes |
| 6 | Blue polygon iris · Study | `blue-polygon-iris-study.graph.json` | 10 → 5 | The triangle aperture, a refracting lens |
| 7 | Random wire triangles · Study | `random-wire-triangles-study.graph.json` | 20 → 3 | Raw Random and Map Range nodes, seeds |
| 8 | Prismatic Switchyard | `rainbow-line-grid-remix.graph.json` | 36 → 4 | The largest graph: rails, looms, tiles, three colour slots |

Each walkthrough has the same parts: where to find it, what you see, the layers bottom to top, the music, how it works step by step, edits to try, and what its pair changes.

### 1. Dark vortex · Study

**Open:** VJ Bank › VJ · Reference studies › **Dark vortex · Study**. 17 nodes, 17 links, seed 1314259063. Header chip: `compiles · 4 layers → 3 passes · 2 targets`. Its companion is **Unfolded Current**.

**What you see.** Thin glowing spiral filaments circle a dark centre. A faint rim of rays outlines the centre. The filaments surge brighter on every beat.

**The layers, bottom to top.**

| # | Node (id) | Pass | Colour | Mix | Settings |
|---|---|---|---|---|---|
| 1 | Logarithmic filaments (`vortex`) | ink-vortex | primary | Mix 1: Add, 1 | Vortex scale 1.35, Filament density 0.375, Curl detail 1.1, Filament thickness 2.2, Evolution period 2 bars, centre 0, 0. **Ink gain is driven.** |
| 2 | Dark-center rim (`rim`) | eclipse-corona | secondary | Mix 2: Add, 0.40 | Disk scale 0.6, Corona gain 0.55, Ray density 0.2, Halo detail 1.4, centre 0, 0 |
| 3 | neon (`video-neon`) | neon | primary | Mix 3: Replace, 1 | the shared finishing values |
| 4 | bloom (`video-glow`) | bloom | primary | Mix 4: Replace, 1 | the shared finishing values |

Finish: Bloom 0.22, Exposure 0.75, Vignette 0.35, Grain 0.02. Palette "Vortex ink": primary hue 270, secondary 310, accent 110.

**The music.**

| Instance | Settings | Drives |
|---|---|---|
| `accent` (Musical accent) | Division `beat`, Rest value 1.4, Accent value 2.6. Attack, Hold and Release keep their defaults. | Logarithmic filaments · Ink gain |

**Step by step.**

1. **Black** clears the frame.
2. **Logarithmic filaments** draws 9 spiral filament bands (6 + 8 × Filament density 0.375). A ring mask hides the centre inside a radius of about 0.12 to 0.25 and fades the outside between about 0.97 and 1.46 (0.72 and 1.08 × Vortex scale). The filaments get brighter with bass and mids. The flow advances by 1/32 of a cycle per evolution period, so it drifts slowly on the bar clock (`src/shaders/visual-v2-sources/ink-vortex.wgsl`).
3. **The accent replaces Ink gain every frame.** Between beats Ink gain is 1.4. On each beat it rises to 2.6 and falls back within about 0.3 s. The stored Ink gain, 1.2, has no effect while the wire is there.
4. **Dark-center rim** keeps the inside of its disk (radius 0.30 × Disk scale 0.6 = 0.18) dark, but not empty. At the disk edge it draws a rim lit by the spectrum, about 39 rays (28 + 56 × Ray density) that brighten with treble, and a soft halo. The rim line and the halo are centred on the edge, so a faint glow also falls off inward; only the rays are masked out inside the disk (`src/shaders/visual-v2-sources/eclipse-corona.wgsl:28-36`). Mix 2 lets only 40% of it through. Its Scan period is not stored, so the writer's fallback of 4 bars applies (`src/sources/visual-v2.ts:101-112, 218`).
5. Both sources are Add at Resolution 1, so they draw in **one GPU pass**. Neon and bloom are two more passes: 3 in total.
6. **neon** and **bloom** add the glow. **Finish** then dims the picture (Exposure 0.75), darkens the edges (Vignette 0.35) and adds almost no grain.

**Try this.**

- Select `accent`. In Properties › **Inputs**, type `half` in **Division**. The surge now comes every 2 beats. Division is a typed name. A name that is not a division behaves as one beat (`src/graph/signals.ts:125-128`).
- Set **Rest value** to 0. The filaments vanish between beats.
- Cut the wire into Ink gain: **Ctrl+drag** a line across it. Ink gain returns to its base value, 1.2, on the next frame. **Ctrl+Z** brings the wire back.
- Select `rim` and raise **Composite › Opacity** to 1. The rim becomes a clear ring around the void.

**The companion, Unfolded Current.** Filament density 1.5, Curl detail 2.4, Filament thickness 2.8. Rim opacity 0.025, which almost hides it. The accent moves to `half`. Hues change to 65 and 165. A **polar** layer (`unfold`: Direction `unwrap`, Zoom 0.7, Spin turns 1/32 per bar) is added after the rim. It unrolls the circular spiral into straight bands.

### 2. Crossed Apertures

**Open:** VJ Bank › VJ · Original companions › **Crossed Apertures**. 23 nodes, 26 links, seed 1314259046. Header chip: `compiles · 6 layers → 6 passes · 2 targets`. Its study is **Barcode hourglass · Study**.

**What you see.** A wire cage pinched at its waist like an hourglass, mirrored left to right and shown as two drifting panels. The cage swells on every half note.

**The layers, bottom to top.**

| # | Node (id) | Pass | Mix | Settings |
|---|---|---|---|---|
| 1 | Pinched barcode cage (`cage`) | hypercylinder | Mix 1: Add, 1 | Density 1.1, Detail 2.2, Spread 0.9, Speed 0.5, Scale 1. **Amount is driven.** |
| 2 | mirror (`symmetry`) | mirror | Mix 2: Replace | Mode `horizontal`, Pos x 0.5, Soften 1 px |
| 3 | chromatic (`edges`) | chromatic | Mix 3: Replace | Strength 0.018, Radius 0.45, Mix 0.45 |
| 4 | tile (`panel-repeat`) | tile | Mix 4: Replace | Cols 2, Rows 1, both jitters 0, Rotate drift 0.125, Breathe 0.03, Mix 0.55. Everything else at its default. |
| 5 | neon | neon | Mix 5: Replace | shared |
| 6 | bloom | bloom | Mix 6: Replace | shared |

Finish: Bloom 0.2, Exposure 0.85, Vignette 0.2. Grain is not stored, so the Studio default of 0.35 applies (`src/main.ts:2802`).

**The music.** `accent` (Musical accent): Division `half`, Rest value 0.65, Accent value 1.15 → Pinched barcode cage · **Amount**.

**Step by step.**

1. **hypercylinder** draws a cylinder seen head-on, narrowest at the middle. It has about 25 lengthwise wires (7 + 8 × Detail) and horizontal rings set by Density. A narrow scan band slides up and down, lit by bass. All its motion runs on beats × Speed (`src/shaders/src-generative.wgsl:134-148`). This mode ignores Scale.
2. **The accent replaces Amount.** It is 0.65 at rest and 1.15 on each half note. Amount multiplies the layer's colour and alpha, so the whole cage swells.
3. **mirror** in `horizontal` mode reflects the picture across a vertical line at Pos x 0.5, the centre. Flip is off, so the left half is kept and copied to the right.
4. **chromatic** shifts red one way and blue the other along a slowly turning direction. The shift is under a pixel in quiet passages and grows with loud audio. Chromatic does not use its Mix setting (`src/shaders/op-modernfx.wgsl:42-45`).
5. **tile** draws the frame as a 2 × 1 grid of panels. On every bar it re-chooses each panel's variation from a seeded hash. Because Rotate steps, Rotate chance, Flip chance and Scale jitter are not stored, their defaults apply: a rotation in quarter-turn steps on about half the panels, a mirror flip with chance 0.25 per axis, and a small scale change (`src/ops/tile.ts:87-118`). Rotate drift 0.125 also turns each panel continuously by 1/8 turn per bar, in a direction chosen per panel. Mix 0.55 blends the tiled frame 55% over the untiled frame.
6. **neon** and **bloom** glow. No source sits next to another source, so nothing merges: 6 layers make 6 passes.

**Try this.**

- Select `panel-repeat` and set **Cols** to 3.
- Select `symmetry` and type `vertical` in **Mode**. The picture is now mirrored top to bottom about Pos y (not stored, so 0.5).
- Select `accent` and set **Division** to `bar`. The swell now comes once per bar.

**The study, Barcode hourglass · Study.** Density 2.4, Detail 0.7, Speed 0.25. The accent is on every beat, 0.65 to 0.95. Hues 225 and 315. No tile layer.

### 3. Paired arc corridor · Study

**Open:** VJ Bank › VJ · Reference studies › **Paired arc corridor · Study**. 82 nodes, 97 links, seed 1314258944. Header chip: `compiles · 24 layers → 3 passes · 2 targets`. Its companion is **Arclight Blossom**.

**What you see.** Two walls of warm arcs, one on each side. New arcs appear near the centre and sweep outward, curling tighter, until they leave the frame. A small bright point at the centre flashes on every beat.

**The layers, bottom to top.**

| # | Node (id) | Pass | Colour | Mix | Settings |
|---|---|---|---|---|---|
| 1 | Quiet architectural striations (`wall-striations`) | gridtunnel | primary | Mix 1: Add, 0.055 | Amount 0.8, Density 0.18, Detail 0.25, Speed 0.5 |
| 2–21 | Left arc 1–5 and Right arc 1–5, each as `· shoulder` then `· core` (`arc-0-left` … `arc-4-right`) | scope | primary for arcs 1, 3, 5; secondary for arcs 2, 4 | core: Add, 0.96; shoulder: Add, 0.192 | Mode `circle`, Segments 256, Centre x −2.3 (left) or 2.3 (right), Centre y 0, Gain 0, Weight var 0.2, Spin period 128 beats. Thickness 0.018 (core) or 0.0792 (shoulder). **Radius is driven.** |
| 22 | Luminous vanishing point (`core`) | scope | accent | Mix 22: Add, 0.9. **Opacity is driven.** | Mode `circle`, Segments 64, Radius 0.025, Gain 0.25, Thickness 0.035, centre 0, 0 |
| 23 | neon | neon | primary | Replace | shared |
| 24 | bloom | bloom | primary | Replace | shared |

Finish: Bloom 0.25, Exposure 0.8, Vignette 0.35, Grain 0.015. Palette "Warm corridor": primary hue 30, secondary 95, accent 110.

**The music.**

| Instance | Settings | Drives |
|---|---|---|
| `arc-depth-0` (Musical sweep) | Period 1 bar, Phase 0, Start 2.1, End 0.35 | Radius of Left arc 1 and Right arc 1, core and shoulder (4 wires) |
| `arc-depth-1` … `arc-depth-4` | the same, with Phase 0.2, 0.4, 0.6, 0.8 | arcs 2 to 5, 4 wires each |
| `accent` (Musical accent) | Division `beat`, Rest value 0.65, Accent value 0.95 | Mix 22 · Opacity |

That is 21 drive wires from 6 group instances.

**Step by step.**

1. **wall-striations** draws a faint tunnel of rings and spokes. At Mix opacity 0.055 it is only texture.
2. **Each arc is a big circle whose centre is off-screen.** A scope in `circle` mode draws a circle of the given Radius around (Centre x, Centre y). The frame spans x from about −1.78 to 1.78 at 16:9, and y from −1 to 1. A circle centred at x = ±2.3 shows only its inner edge, which reads as an arc.
3. **Gain 0 keeps the arcs rigid.** The waveform does not bend them. Their strokes still thicken and brighten with the audio, because that part of the scope always reacts.
4. **Each sweep falls from 2.1 to 0.35 once per bar.** Start is larger than End, so the Map Range output falls. As the radius shrinks, the arc's inner edge moves from x = ±0.2 (near the centre) out to x = ±1.95 (just past the frame edge), and the arc curls tighter. Then the sweep jumps back to 2.1 and a new arc appears near the centre.
5. **Phases 0, 0.2, 0.4, 0.6, 0.8 spread the five arcs evenly.** A new arc starts every 1/5 bar on each side, so the wall flows continuously.
6. **One output, many inputs.** Each sweep output feeds four sockets: the left and right arcs, core and shoulder. An output may feed any number of inputs. An input takes only one wire.
7. **The accent drives Mix 22's opacity**, not a parameter. The centre point sits at 0.65 opacity and flashes to 0.95 on each beat.
8. All 22 sources are Add at Resolution 1, so they draw in **one GPU pass**. With neon and bloom that makes 3.

**Try this.**

- Select `arc-depth-2` and set **Period (bars)** to 2. Arc pair 3 now moves at half speed, out of step with the others.
- Select `arc-0-left` (Left arc 1 · core) and set **Gain** to 0.06. Only that core stroke starts to ripple with the waveform. Its shoulder, `arc-0-left-shoulder`, keeps Gain 0. Properties edits one node at a time.
- Swap **Start** and **End** on one sweep. That arc pair now travels inward.

**The companion, Arclight Blossom.** All arcs get Gain 0.06. The sweeps use a 2-bar period. The accent moves to `half` with Accent value 1.15. Hues 25 and 250. A **kaleidoscope** layer (`rotate`: Segments 4, Rot 64 bars, Mix 0.8) after the centre point folds the two walls into a four-sector flower. Note that an opacity above 1 is clamped to 1, so the accent's 1.15 acts as 1 (`src/graph/drive.ts:107`).

### 4. Counterphase Gate

**Open:** VJ Bank › VJ · Original companions › **Counterphase Gate**. 65 nodes, 74 links, seed 1314258995. Header chip: `compiles · 18 layers → 5 passes · 2 targets`. Its study is **Diamond runway · Study**.

**What you see.** Diamonds grow from the centre, one after another, and fly out past the frame. Their outlines ripple with the waveform. The whole picture is folded into eight mirrored sectors that turn slowly.

**The layers, bottom to top.**

| # | Node (id) | Pass | Colour | Mix | Settings |
|---|---|---|---|---|---|
| 1–14 | 4-vertex contour 1–7, each as `· shoulder` then `· core` (`outline-1` … `outline-7`) | scope | primary for odd contours, secondary for even | core: Add, 0.9; shoulder: Add, 0.16 | Mode `circle`, **Segments 4**, centre 0, 0, Gain 0.12, Weight var 0.5, Spin period 128 beats. Thickness 0.014 or 0.0616. **Radius is driven.** |
| 15 | chromatic (`edges`) | chromatic | primary | Replace | Amount 1, Strength 0.018, Radius 0.45, Mix 0.45 |
| 16 | mirror (`fold`) | mirror | primary | Replace | Mode `fold`, Folds 8, Spin turns 1/32 per bar, Soften 1.1 px |
| 17 | neon | neon | primary | Replace | shared |
| 18 | bloom | bloom | primary | Replace | shared |

Finish: Bloom 0.22, Exposure 0.85, Vignette 0.2, Grain 0.015. Palette "Diamond contrast": hues 55, 285, 110.

**The music.** Seven Musical sweep instances, `travel-1` … `travel-7`: Period 4 bars, Start 0.06, End 2.0, Phase k/7 for k = 0 to 6. Each one drives the Radius of its contour's core and shoulder. There is no accent.

**Step by step.**

1. **Segments sets the number of corners.** In `circle` mode the scope joins `Segments` points around a circle. With 4 points it draws a diamond, with 3 a triangle, with 8 an octagon. The first point sits at the current spin angle, so a 4-point scope starts with its corners on the axes (`src/shaders/src-scope.wgsl:60-75`).
2. **Gain 0.12 lets the waveform move the corners.** The radius at each point is Radius × (1 + waveform × Gain).
3. **Spin period 128 beats** turns each diamond once every 32 bars.
4. **Each sweep grows a diamond from 0.06 to 2.0 over 4 bars** (7.5 s at 128 BPM), then restarts it at the centre. The seven phases start a new diamond every 4/7 bar. The radius grows in a straight line; there is no perspective projection.
5. **chromatic** adds a fine colour fringe.
6. **mirror** in `fold` mode folds the picture around the centre (Pos x and Pos y are not stored, so 0.5, 0.5). Folds 8 gives 8 mirrored sectors. The fold axes turn 1/32 turn per bar, once every 32 bars.
7. The 14 contour layers draw in one pass. Chromatic, mirror, neon and bloom are four more: 5 in total.

**Try this.**

- Select `fold` and set **Folds** to 4 or 16. Folds is rounded up to an even number and clamped to 2..16 (`src/ops/mirror.ts:240`).
- Select `outline-1` and change **Segments** to 6. That contour becomes a hexagon, but its shoulder stays a diamond until you change `outline-1-shoulder` too.
- Select `travel-1` … `travel-7` one by one and set **Period (bars)** to 2 for a faster runway.

**The study, Diamond runway · Study.** Gain 0 (rigid outlines), Spin period 1,000,000,000 beats (effectively fixed), a 2-bar period, hues 220 and 305, no mirror. The `octagon-contours` (8 corners), `concentric-rings` (192) and several corridor pairs (`square-doorway-corridor` 4, `segmented-hex-corridor` 6, `triangular-chaos-tunnel` 3) reuse this contour pattern with other corner counts. `rounded-diamonds` uses the same four-corner contours as Diamond runway, plus a lensfield layer (`tools/node-studio/video-preset-builder.ts:228, 234, 422, 426-427, 441, 447, 452`).

### 5. Orbital Loom

**Open:** VJ Bank › VJ · Original companions › **Orbital Loom**. 42 nodes, 42 links, seed 1314258961. Header chip: `compiles · 10 layers → 3 passes · 2 targets`. Its study is **Orbital dash rings · Study**.

**What you see.** Rings of short dashes expand from a small bright centre and fly outward, each ring turning at its own speed. A woven field of threads glows behind them once per bar. The centre breathes on half notes.

**The layers, bottom to top.**

| # | Node (id) | Pass | Colour | Mix | Settings |
|---|---|---|---|---|---|
| 1 | Independent spectrum loom (`loom-counterpoint`) | spectral-loom | secondary | Mix 1: Add, 0.28 | Loom scale 1.4, Warp density 0.4, Weft density 1.8, Weave period 8 bars, Thread thickness 1.2, Stereo spread 1.2, centre 0, 0. **Loom gain is driven.** |
| 2–7 | Cap ring 1–6 (`ring-0` … `ring-5`) | radialbars | primary and secondary alternate | Add, 1 | Bars 24, 32, … 64; **Body level 0**; Cap level 1.2; Cap thickness 0.005 to 0.008; Gap 0.64; Reach 0.09; Sweep 1; Spin period 8, 12, … 28 bars; centre 0, 0. **Inner radius is driven.** |
| 8 | eclipse-corona (`core`) | eclipse-corona | accent | Mix 8: Add, 1 | Disk scale 0.18, centre 0, 0. **Corona gain is driven.** |
| 9 | neon | neon | primary | Replace | shared |
| 10 | bloom | bloom | primary | Replace | shared |

Finish: Bloom 0.2, Exposure 0.85, Vignette 0.25, Grain 0.01. Palette "Orbital ink": hues 160, 40, 110.

**The music.**

| Instance | Settings | Drives |
|---|---|---|
| `depth-0` … `depth-5` (Musical sweep) | Period 4 bars, Phase i/6, Start 0.08, End 1.35 | Inner radius of ring i |
| `accent` (Musical accent) | Division `half`, Rest 0.65, Accent 1.15 | eclipse-corona · Corona gain |
| `loom-phrase` (Musical accent) | Division `bar`, Attack 0.1, Hold 0.4, Release 2, Rest 0.45, Accent 1.25 | Independent spectrum loom · Loom gain |

**Step by step.**

1. **The loom** draws an elliptical woven field. Its vertical threads brighten with the spectrum at their x position, its horizontal threads with the spectrum at their y position, and stereo panning shifts them (`src/shaders/visual-v2-sources/spectral-loom.wgsl`). Mix 1 keeps it at 28%.
2. **`loom-phrase` shapes it once per bar.** It rises over 0.1 beat, holds for 0.4 beat and falls over 2 beats, from 0.45 to 1.25 and back. This is the same group as the centre's accent with different settings: the shape of an accent is set entirely by its inputs.
3. **Each ring is a spectrum wrapped round a circle.** A radialbars layer splits the spectrum into Bars wedges. Body level 0 hides the wedge bodies, so only the peak-hold **caps** remain: short arcs at Inner radius + peak × Reach. Gap 0.64 leaves most of each cell empty, which turns the caps into separate dashes. Sweep 1 closes the ring.
4. **The sweeps push the rings outward.** Inner radius rises from 0.08 to 1.35 over 4 bars, then wraps back. The six phases start a new ring every 2/3 bar. The caps still jump outward with spectrum peaks on top of the sweep.
5. **Each ring spins at its own rate**, from once per 8 bars (ring 1) to once per 28 bars (ring 6).
6. **The core** is a tiny eclipse disk (radius 0.30 × 0.18 = 0.054) with a spectrum-lit rim and rays. The half-note accent swells its Corona gain.
7. All 8 sources draw in one pass. With neon and bloom that makes 3.

**Try this.**

- Select `ring-2` and set **Body level** to 0.55 (the writer's default). That ring shows its full spectrum wedges.
- Select `loom-phrase` and set **Release (beats)** to 0.5. The weave now flashes briefly instead of glowing out over half a bar.

**The study, Orbital dash rings · Study.** Spin period 64 bars on every ring, Reach 0.012, a 2-bar depth period, a beat accent from 0.65 to 0.95, hues 310 and 245, and no loom.

### 6. Blue polygon iris · Study

**Open:** VJ Bank › VJ · Reference studies › **Blue polygon iris · Study**. 37 nodes, 42 links, seed 1314259352. Header chip: `compiles · 10 layers → 5 passes · 2 targets`. Its companion is **Blue Aperture Prism**.

**What you see.** Three cool octagons open and close smoothly, like the iris of a camera. A lens at the centre bends everything inside it and glows at its rim.

**The layers, bottom to top.**

| # | Node (id) | Pass | Colour | Mix | Settings |
|---|---|---|---|---|---|
| 1–6 | 8-vertex contour 1–3, each as `· shoulder` then `· core` (`outline-1` … `outline-3`) | scope | primary, secondary, primary | core: Add, 0.9; shoulder: Add, 0.16 | Mode `circle`, **Segments 8**, Gain 0, Spin period 1,000,000,000 beats, Weight var 0.5. **Radius is driven.** |
| 7 | chromatic (`edges`) | chromatic | primary | Replace | Amount 1, Strength 0.018, Radius 0.45, Mix 0.45 |
| 8 | lensfield (`lens`) | lensfield | primary | Replace | Lens mix 0.85, Lens radius 2.5, Refraction strength 0.65, Refraction mix 1, Rim definition 0.4, centre 0, 0 |
| 9 | neon | neon | primary | Replace | shared |
| 10 | bloom | bloom | primary | Replace | shared |

Finish: Bloom 0.24, Exposure 0.78, Vignette 0.25. Grain is not stored (0.35 applies). Palette "Iris contrast": hues 220, 305, 105.

**The music.** Three **Musical aperture** instances, `travel-1` … `travel-3`. Period 2 bars. Phases 0, 0.12 and 0.24. Ranges 0.15 → 0.5, 0.33 → 0.75 and 0.51 → 1.0. Each drives the Radius of its contour's core and shoulder.

**Step by step.**

1. **Segments 8** makes each scope an octagon. Gain 0 keeps it rigid. The huge Spin period holds it still.
2. **Musical aperture uses a triangle LFO.** Each radius goes from its Start up to its End over one bar and back down over the next. There is no jump, so the rings open and close like an iris instead of flying outward.
3. **The phases stagger the rings.** Each ring runs 0.12 of a period (0.24 bar) ahead of the ring inside it.
4. **lensfield** refracts a disk at the centre. Its radius is 0.18 + 0.17 × Lens radius, about 0.6 here. It bulges the octagons inside it and adds a rim in the primary colour that brightens with the audio.
5. The 6 contour layers draw in one pass. Chromatic, lensfield, neon and bloom make 5.

**Try this.**

- Set **Phase** to 0 on all three apertures. The rings move in step.
- Select `lens` and set **Lens radius** to 4 (the companion's value). The lens grows to about 0.86.
- Select `travel-1` and set **Start** larger than **End**. That ring now closes while the others open.

**The companion, Blue Aperture Prism.** Gain 0.12 and Spin period 128 beats on every contour, a 4-bar period, a **mirror** fold (Folds 16) inserted before the lens, Lens radius 4 and Refraction strength 1.7.

### 7. Random wire triangles · Study

**Open:** VJ Bank › VJ · Reference studies › **Random wire triangles · Study**. 82 nodes, 91 links, seed 1314259420. Header chip: `compiles · 20 layers → 3 passes · 2 targets`. Its companion is **Constellation Switch**.

This is the only bank pair built from raw signal nodes instead of groups. The Musical accent and Musical sweep definitions are embedded but have no instance.

**What you see.** Nine thin triangle outlines in three rows. Each one tumbles at its own slow rate. Every 4 bars all of them jump to new horizontal positions.

**The layers, bottom to top.**

| # | Node (id) | Pass | Colour | Mix | Settings |
|---|---|---|---|---|---|
| 1–18 | Seeded triangle 1–9, each as `· shoulder` then `· core` (`triangle-0` … `triangle-8`) | scope | primary and secondary alternate | core: Add, 0.9; shoulder: Add, 0.13 | Mode `circle`, **Segments 3**, Gain 0, Radius 0.16 + 0.055 × i, Centre y −0.45, 0 or 0.45 (three rows), Spin period 64 + 16 × i beats. Weight var not stored (0.7). **Centre x is driven.** |
| 19 | neon | neon | primary | Replace | shared |
| 20 | bloom | bloom | primary | Replace | shared |

Finish: Bloom 0.18, Exposure 0.8, Vignette 0.25. Palette "Wire tangle": hues 205, 40, 300.

**The music.** For each triangle i there are two raw nodes:

| Node (id) | Kind | Settings | Feeds |
|---|---|---|---|
| Seeded position (`position-i`) | Random (seeded) | Hold (beats) 16 | Horizontal range · Value |
| Horizontal range (`map-i`) | Map Range | From 0..1, To −1.25..1.25, Clamp on | Centre x of triangle i, core and shoulder |

**Step by step.**

1. **Segments 3** makes each scope a triangle. The tumble comes from each triangle's Spin period: triangle 1 turns once per 16 bars, triangle 9 once per 48 bars.
2. **Random (seeded)** outputs a number in [0, 1). It picks a new number every **Hold (beats)** beats, counted from beat 0, and holds it in between. Here that is every 16 beats (4 bars).
3. **The number comes from a hash, not from a random generator.** It depends on the graph seed, the node id and the beat count (`src/graph/signals.ts:215-222`). Every seek lands on the same positions. Each `position-i` has its own id, so each triangle gets its own sequence.
4. **Map Range** turns 0..1 into −1.25..1.25, so every triangle's centre lands well inside the frame, whose x edge is about ±1.78 at 16:9. The largest triangles can still poke past the edge.
5. **Only Centre x is driven.** Centre y stays at its stored row. Each axis of a position is a separate socket.

**Try this.**

- Click empty canvas and change **Seed** in the Properties **Preset** group. Every held position changes at once.
- Select `position-0` and set **Hold (beats)** to 4. Triangle 1 now jumps every bar.
- Select `position-0` and `map-0` together (Shift+click) and press **Shift+D**. The copies keep the wire between them and get new ids (`position-0-2`, `map-0-2`), so they follow a different sequence. Expand `triangle-0` and `triangle-0-shoulder` with ▸, then wire the new Map Range's **Result** into **Centre y** on both. Set its **To min** −0.8 and **To max** 0.8. Triangle 1 now jumps vertically too.

**The companion, Constellation Switch.** Hold (beats) 4 on every Random node, so positions change every bar. A **kaleidoscope** layer (`shards`: Segments 6, Rot 64 bars, Mix 0.7) is added before neon.

### 8. Prismatic Switchyard

**Open:** VJ Bank › VJ · Original companions › **Prismatic Switchyard**. 128 nodes, 144 links, seed 1314259080, the largest bank graph. Header chip: `compiles · 36 layers → 4 passes · 2 targets`. Its study is **Rainbow line grid · Study**.

**What you see.** Fifteen bright horizontal rails in three colours scroll upward through a sparse woven grid. The rails ripple with the waveform. Every 2 bars the frame is re-cut into a new arrangement of rotated panels.

**The layers, bottom to top.**

| # | Node (id) | Pass | Colour | Mix | Settings |
|---|---|---|---|---|---|
| 1–30 | Horizontal lattice rail 1–15, each as `· shoulder` then `· core` (`cross-line-0` … `cross-line-14`) | scope | primary, secondary, accent in turn | core: Add, 1; shoulder: Add, 0.2 | Mode `line`, Segments 128, Spread 1.18, Window 0.2, Gain 0.12, Weight var 0.15, Centre x 0. Thickness 0.014 or 0.0616. **Centre y is driven.** |
| 31–33 | Vertical lattice rails 1–3 (`warp-0` … `warp-2`) | spectral-loom | primary, secondary, accent | Add, 0.48 | Loom scale 4, Warp density 0.10 / 0.15 / 0.20, Weft density 0.1, Thread thickness 0.6, Stereo spread 0.05, Loom gain 1.7, Loom center x −0.08 / 0 / 0.08, Weave period 8 / 16 / 24 bars |
| 34 | tile (`panel`) | tile | primary | Replace | Division `2bar`, Cols 2, Rows 2, Cols jitter 1, Rotate steps 4, Rotate chance 1, Scale jitter 0.05, Breathe 0.03, Mix 0.85 |
| 35 | neon | neon | primary | Replace | shared |
| 36 | bloom | bloom | primary | Replace | shared |

Finish: Bloom 0.22, Exposure 0.72, Vignette 0.15. Grain is not stored (0.35 applies). Palette "Three-color crossing rails": hues 25, 190, 300.

**The music.**

| Instance | Settings | Drives |
|---|---|---|
| `line-travel-0` … `line-travel-14` (Musical sweep) | Period 4 bars, Phase i/15, Start −1.15, End 1.15 | Centre y of rail i, core and shoulder |
| `crossing-accent` (Musical accent) | Division `half`, Rest 1.2, Accent 1.8 | Vertical lattice rails 2 (`warp-1`) · Loom gain |

That is 31 drive wires.

**Step by step.**

1. **A scope in `line` mode draws a horizontal trace** across the frame at Centre y. Spread 1.18 is multiplied by the aspect ratio, so the rail is wider than the frame. Window 0.2 uses only the first 20% of the waveform buffer, which gives a smoother line. Gain 0.12 lets that waveform ripple the rail.
2. **The sweeps scroll the rails upward.** Each Centre y rises from −1.15 (below the frame) to 1.15 (above it) over 4 bars, then wraps to the bottom. The 15 phases keep the rails evenly spaced.
3. **The three looms draw the crossing threads.** Loom scale 4 makes each woven ellipse much larger than the frame, so only a sparse part of the weave shows. Its vertical threads brighten with the spectrum at their x position. Three looms in three colour slots, offset slightly in x, give the three-colour lattice.
4. **The accent lights the middle loom** on every half note, from 1.2 to 1.8.
5. **tile** re-cuts the frame on every 2-bar tick. Cols jitter 1 adds 0 or 1 extra column, chosen by a seeded hash. Rotate steps 4 with Rotate chance 1 gives every panel a seeded rotation in quarter turns. Mix 0.85 shows the tiled frame almost fully.
6. All 33 sources draw in one pass. Tile, neon and bloom make 4.

**Try this.**

- Select `panel` and type `bar` in **Division**. The panels change every bar.
- Select `warp-2` and look at **Weave period (bars)**. It stores 24, but the V2 writers snap periods to a fixed grid (1/16 to 128 bars), and 24 runs as 16, the same as `warp-1` (`src/sources/visual-v2.ts:58-94`).

**The study, Rainbow line grid · Study.** Gain 0 on every rail, a 2-bar sweep period, a beat accent, and no tile layer.

---

## Part 2: build it yourself

These three recipes use only nodes described in the [Node reference](node-reference.md). Each one starts from **Dark vortex · Study**, one of the three smallest bank graphs (17 nodes each, with Dot wall stage · Study and Horizontal stripe corridor · Study), because there is no "new graph" command. Load it, rename it in the Properties **Preset** group, and save often with **Ctrl+S**.

One technique appears in every recipe: **build the signal chain backwards from the target.**

1. Drag from an **input socket** and release the pointer on empty canvas.
2. The popup `Add <socket type> connection · Enter to add` opens: "Add signal connection" from a signal input, "Add trigger connection" from a trigger input such as the Envelope's Trigger in Recipe B (`src/studio-next/index.ts:439`). It lists only nodes with a compatible output.
3. Type part of a name, choose with **↑ / ↓**, press **Enter**.
4. The new node appears where you released, and its first compatible output is wired to the socket you dragged from.

A refused connection does nothing and shows no message. If a wire will not attach, check the socket types in the [Node reference](node-reference.md).

### Recipe A: a breathing spectrum ring

**Goal.** A ring of spectrum bars around the vortex void. Its inner radius opens and closes over two bars, locked to the music.

**You will use.** A `radialbars` layer, a Map Range and an LFO. Everything is **pure**, so seeking is exact.

**Steps.**

1. **Load and rename.** Load **Dark vortex · Study**. Click empty canvas. In Properties › **Preset**, set **Name** to `Vortex ring`.
2. **Add the layer.** In the library, click the **Nodes** tab. Type `radial` in Search. Under **Sources**, click **radialbars** (meta `Layer`).
   - Three nodes appear at the canvas centre: the pass node `radialbars`, a Mix titled **Add** (`radialbars~mix`) and a collapsed Gate titled **Sustain** (`radialbars~gate`).
   - The layer is wired just before **Finish**, so it sits on top of neon and bloom.
   - The header chip reads `compiles · 5 layers → 4 passes · 2 targets`.
3. **Move it under the glow.** Drag the `radialbars` node by its header. Release the pointer on the gold frame wire that runs from **Mix 2** to the **A** input of **Mix 3**. Release within about 24 screen pixels of the wire.
   - The layer is rewired into that position in the chain: its existing Mix, which keeps its pass and Gate links, now sits between Mix 2 and Mix 3. The neon layer's **Picture so far** input is rewired to the `radialbars` Mix (`src/studio-next/model.ts:128-170`).
   - On the canvas only the dragged pass node moves. The Mix and Gate keep the positions they were given in step 2 (`src/studio-next/index.ts:468`, `src/studio-next/model.ts:143-148, 473-476`).
   - Mix 2 has a second frame wire that climbs to the neon node's **Picture so far** input. Dropping there does nothing: a layer can only be dropped onto a wire into a Mix's **A** input, Finish's **Picture** input or the Output.
   - Hold **Alt** while releasing if you want to move a node without inserting it.
4. **Set its base values.** Select `radialbars`. In Properties › **Parameters**, open **+ 16 defaults**. Every field is empty and shows `auto`, because a new layer stores no parameters. Set:
   - **Centre x** 0 and **Centre y** 0. The writer's fallback is −0.18, 0.06, deliberately off-centre (`src/sources/radialbars.ts:92-99`).
   - **Inner radius** 0.3 and **Reach** 0.15.
   - **Sweep** 1, to close the ring (the fallback 0.93 leaves a small opening).
   Each field you set moves out of the defaults list. Once a field has a value, you cannot set it back to `auto`: an empty field is refused with "Enter a finite number."
5. **Set colour and resolution.** In the **Composite** group, set **Colour** to `accent` and **Resolution** to 1. The chip now reads `compiles · 5 layers → 3 passes · 2 targets`. The ring is a source at the same resolution as the two sources under it, so it joins their draw pass.
6. **Add the Map Range.** On the canvas, the node now shows rows for the parameters you set. Drag from the **Inner radius** input socket to empty canvas. Type `map` and choose **Math · Map Range · pure**. Its **Result** is wired to Inner radius.
7. **Set the range.** On the Map Range node, set **To min** 0.25 and **To max** 0.6. Leave From min 0, From max 1 and Clamp on.
8. **Add the LFO.** Drag from the Map Range's **Value** input to empty canvas. Type `lfo` and choose **Math · LFO · pure**.
9. **Shape it.** On the LFO node, set **Shape** to `triangle` and **Period (bars)** to 2.

**Check it.**

- Click the **Inner radius** socket. The Driver view shows the chain **LFO → Map Range**, **Base value** 0.3 and **Range** 0.25 … 0.6. The **Seek** chip reads `pure`.
- Press **Play** with audio loaded. The **Last four bars** trace shows a triangle wave.
- On the CPU, this chain gives 0.25 at bar 0, 0.6 at bar 1 and 0.25 at bar 2.
- Cut the wire (**Ctrl+drag** across it). The ring returns to the base value 0.3.

**Variations.**

- **Give the ring a rhythm with its Gate.** Select `radialbars`. In the **Gate** group set **Pulse** `beat`, **Euclid k / n** 3 / 8 and **A · H · R** 0, 0.25, 0.5. The whole layer now pulses on a Euclidean pattern. The Gate's title changes from **Sustain** to **Pulse**, because Hold is now 4 beats or less. After a seek, a gated layer can stay dark until its next pulse (see [Signals and modulation](signals-and-modulation.md)).
- **Show only the caps.** Set **Body level** to 0, as Orbital Loom does.
- **Use the bank's group.** Select the `accent` instance in the Dark vortex graph and copy it (**Ctrl+C**). Paste it (**Ctrl+V**) and wire its **Value** output into another parameter. The copy carries its definition, and the clipboard survives loading another graph.

**Why not a scope polygon?** A `scope` needs Mode `circle` for polygons. Mode is a text parameter. On a layer added from the library it has no stored value, so the editor shows a **number** field with placeholder `auto`, and typing `circle` is refused with "Enter a finite number." (observed in the code: `src/studio-next/index.ts:90, 99-112`; not checked live). The same applies to the other text parameters: dither Pattern, mirror Mode, polar Direction and tile Division. To get a polygon:

1. Load a bank graph that has one, for example Blue polygon iris · Study.
2. Select a core scope node, such as `outline-1`, and press **Ctrl+C**.
3. Load your own graph again (Ctrl+O on your saved file) and press **Ctrl+V**. The clipboard survives the load.
4. Drag the pasted pass node onto a frame wire that goes into a Mix's **A** input, Finish's **Picture** input or the Output. The editor builds a new Mix and Gate for it and splices the layer in (`src/studio-next/model.ts:149-162`).

### Recipe B: a kick that lights the whole picture

**Goal.** On every kick drum, the whole picture brightens for a moment.

**You will use.** Onset classes → Envelope → Map Range → Finish · **Exposure**. Onset classes is a **live** node with the default source, so this recipe also shows how to make a chain reproducible.

**Steps.**

1. **Load audio.** Load **Dark vortex · Study** (or your graph from Recipe A). Click **Open audio** in the transport and choose a track with a clear kick. Loading starts playback, and the song map starts scanning.
2. **Find the target.** The **Finish** node is not collapsed. It shows **Picture**, **Bloom**, **Exposure**, **Vignette** and **Grain**. Exposure is 0.75 in this graph.
3. **Add the Map Range.** Drag from Finish's **Exposure** input to empty canvas, type `map`, choose **Math · Map Range · pure**. Set **To min** 0.75 (the stored exposure, so the picture rests at its normal brightness) and **To max** 1.1.
4. **Add the Envelope.** Drag from the Map Range's **Value** input to empty canvas, type `envelope`, choose **Math · Envelope · pure**. Its defaults are Attack 0.02, Hold 0 and Release 0.5 beats.
5. **Add the onsets.** Drag from the Envelope's **Trigger** input (a diamond socket) to empty canvas, type `onset`, choose **Input · Onset classes · live**. Its first trigger output, **Kick**, is wired to Trigger.
6. **Play.** Every detected kick lifts Exposure towards 1.1 and lets it fall back over half a beat.

**Why the Envelope?** A trigger is an event, not a value. A trigger cannot feed a signal input: dragging **Kick** straight onto **Exposure** does nothing (`src/studio-next/model.ts:57-66`; the compiler's message for such a wire in a file is "A trigger can't feed a signal input. A trigger becomes a value through an Envelope.", `src/graph/compile.ts:320-323`). The Envelope turns each trigger into a 0..1 shape, and the Map Range scales that shape.

**Check it.**

- In a CPU test with one simulated kick at 1.00 s and 128 BPM, Exposure reads 0.75 at 1.00 s, about 0.90 at 1.05 s and about 0.75 again at 1.2 s.
- Click the **Exposure** socket. The Driver view's **Seek** chip reads `live`, with the note "Live input is a performance. Record a control lane for reproducible playback."
- Finish values are written unclamped. Keep To max modest. Flash limiting still applies to the presented picture; see the Output node's **Photosensitivity** group.

**Make it reproducible.**

1. Select **Onset classes**. In **Signal settings**, set **Source** to `map`.
2. The node's class chip changes to `map`. Kicks now come only from the song map. Where the map does not cover the current time, the outputs never fire; there is no silent fallback to live detection.
3. While the scan is still running, the node shows a **provisional map** chip.
4. With source `map`, the CPU compiler accepts the chain for offline export. With `auto` or `live` it refuses: "Offline render can't reproduce live input. Record it to a lane first." Note that the Studio's **Render…** button does not render node graphs in this build.

**Variations.**

- Use **Snare** or **Hat** instead: drag from that output onto the Envelope's Trigger. The new wire replaces the old one.
- Skip the Envelope and wire the **Strength** output straight into the Map Range. Strength holds the latest onset's strength for a quarter beat, then drops to 0, so the flash is square instead of decaying.
- Drive **Bloom** instead of Exposure for a softer flash.

### Recipe C: a fader you can record

**Goal.** A MIDI fader controls the opacity of the vortex layer. You record a take, then play it back exactly.

**You will use.** One **MIDI / OSC control** node wired into a Mix's **Opacity**, and the Perform workspace.

**Steps.**

1. **Open Perform.** Load your graph. Click **Perform** in the top header. The picture grows and Properties shows **Perform** with the group **Controls · MIDI / OSC**.
2. **Enable MIDI.** Click **Enable MIDI** and allow access in the browser. The **MIDI** chip should read `ready`.
3. **Add a control.** Click **+ Control**. A **MIDI / OSC control** node appears where the pointer last was on the canvas. Its panel in Properties shows **Live**, **Binding** (`midi:cc:1:1`), the buttons **Learn**, **Arm record**, **Playback**, **Live** and **Clear take**, and the status `0 points · live`.
4. **Set a fallback.** On the control node itself, set **Fallback** to 1. The node outputs its fallback until the first controller value arrives, and in Playback before the first recorded point. With 0 the layer would vanish.
5. **Learn.** Click **Learn**. It reads **Learning…**. Move a fader. The binding becomes that controller, for example `midi:cc:1:7` (`midi:cc:<channel>:<controller>`), and a readable form of the learned control, such as `MIDI ch1 CC 7` (or `OSC <address>`), appears under it. It is not the device's name (`src/studio-next/index.ts:317, 319`; the label is built by `describeInputEvent`, `src/main.ts:1677-1680`, `src/input/events.ts:108-117`). A note release does not bind.
6. **Wire it.** Click **Compose** in the header. Expand **Mix 1** (click ▸); like most bank nodes it is saved collapsed. The ▸ works in Perform too: Perform force-collapses only non-signal nodes with no driven input, such as group instances, and every Mix has its Hold gate wired into its **Gate** input (`src/studio-next/index.ts:255, 264`; `src/graph/catalogue.ts:38`). Drag from the control node's **Value** output to Mix 1's **Opacity** input.
7. **Play with it.** Move the fader. The vortex layer fades. Controller values arrive in 0..1 (a CC value divided by 127). The wire replaces Mix 1's stored opacity every frame. At 0 the layer is skipped.

**Record a take.**

1. Click **Perform** again. Start playback with **Play** or **Space**.
2. Click **Arm record**. The notice reads "Recording MIDI / OSC control at media time. Stop commits one undo step." Arming switches the node to `live` mode.
3. Move the fader through the passage.
4. Click **Stop recording**. The status shows the number of points. The whole take is one undo step.
5. Click **Playback**. The node now replays the take by media time.
6. Seek back and play. The moves replay at the same moments. The class chip reads `lane`, and seeking is exact.
7. **Live** returns to the fader. **Clear take** empties the lane.

**Things to know.**

- A point is stored only when the controller sends a value. Between points the value holds (a zero-order hold, `sampleControlLane` in `src/sequencer/control-lane.ts:16-22`).
- A take holds up to 32,768 points. Beyond that, recording stops with "Recording is full (32768 points). Stop and save this lane."
- The take is saved inside the graph file. Save with **Ctrl+S**.
- The take is tied to media time in the loaded track, not to bars.
- With a recorded take in Playback mode, the CPU compiler accepts the graph for offline export. In Live mode it refuses it.

**Variations.**

- **Multiply instead of replace.** Wire the control's Value into Mix 1's **Gate** input instead of Opacity. A non-Gate signal on that input multiplies the stored opacity, so the fader scales the layer from 0 to its stored opacity. The Hold gate that was wired there is disconnected.
- **Use OSC.** The dev server forwards OSC from UDP `127.0.0.1:9000` to the page. Node Studio connects to it automatically unless the page is served over https. OSC bindings look like `osc:cc:0:<address>`.
- **Program a pattern instead.** Click **+ Step lane** in Perform. Toggle its 16 step buttons and wire its **Amount** output into an opacity or parameter. Sixteen steps cover one bar, following the song map's bars when a map covers the time.

---

## Patterns to reuse

| Pattern | Chain | Bank example |
|---|---|---|
| Accent on a pulse | Pulse → Envelope → Map Range → target (packaged as Musical accent) | Dark vortex, Crossed Apertures |
| Ramp once per period | LFO `saw` → Map Range → target (Musical sweep) | Paired arc corridor, Counterphase Gate |
| Open and close | LFO `triangle` → Map Range → target (Musical aperture) | Blue polygon iris |
| Held random value | Random (seeded) → Map Range → target | Random wire triangles |
| A travelling series | Several sweeps with Phase 0, 1/n, 2/n, … | Paired arc corridor, Orbital Loom, Prismatic Switchyard |
| Falling instead of rising | Map Range with To min larger than To max (or Start larger than End) | Paired arc corridor |
| One driver, many targets | One output wired to several inputs | Every core and shoulder pair |
| Event to value | Any trigger → Envelope → Map Range | Recipe B |
| Hand performance | MIDI / OSC control → target, recorded to a lane | Recipe C |

---

## Quirks found in the bank

These are build facts that change what you see. They come from reading the saved graphs and the code.

| Quirk | Where | Effect |
|---|---|---|
| Opacity is clamped to 0..1 after driving (`src/graph/drive.ts:107`) | Arclight Blossom (accent 1.15 on Mix 22) | Values above 1 act as 1. |
| V2 periods snap to 1/16, 1/8, … 64, 128 bars; ties go to the lower value (`src/sources/visual-v2.ts:58-94`) | Prismatic Switchyard and Light pillars (`weavePeriodBars` 24) | 24 bars runs as 16. |
| The V2 period "default" in the generated parameter table is 0.25 (`src/graph/pass-params.generated.ts:81`), but with nothing stored the writer uses 4 bars, snapped (`src/sources/visual-v2.ts:101-112, 218`) | Every V2 source with no period stored, such as the Dark vortex rim's Scan period | Properties shows an empty number field with placeholder `auto` under **+ N defaults** (`src/studio-next/index.ts:90, 108, 342`; `src/graph/pass-params.ts:59-68`). It shows no wrong number, but it does not show the effective 4 bars either. The table's 0.25 is not shown for pass sockets anywhere in Node Studio. |
| radialbars clamps Inner radius to 0.04..1.5 (`src/sources/radialbars.ts:92`) | Radial spoke flight (sweeps to 1.7) | Rings pause at 1.5 for part of each cycle. |
| mirror clamps Folds to 16 (`src/ops/mirror.ts:240`) | Breathing Lens (stores 384) | The fold acts as 16. |
| Grain unset means the Studio default 0.35 (`src/main.ts:2802`) | 58 of 66 graphs | Most bank pictures get grain 0.35, not a value the graph chose. |
| An accent range written for a single stroke drives both core and shoulder | Flowing rainbow ribbons (`trail-accent`, 0.006 to 0.011 → thickness) | That trail is thinner than its neighbours and loses its wide shoulder while wired. |
| A wired accent range far above the stored values | Radial spoke flight (accent 0.65 to 0.95 on one ring's Reach; stored reaches 0.15 to 0.31) | One spoke ring reaches much further than its siblings. |
| Sweeps follow song-map bars; accents count beats from beat 0 | Every graph | With a 3/4 map, or a first downbeat that is not beat 0, the two grids disagree. |
| Loading any bank entry clears undo history | Every graph | Save first. |

---

## Design and build differences

The original design plan describes intent. The build differs in these ways that matter for this page:

1. **Gate and built-in groups.** The design ships the Gate as a built-in group and lists three helpers: Sustain, Accent pulse and **Phrase rest**. The build has a native Gate node, and the library's built-in groups are only Sustain and Accent pulse, each wrapping one Gate with structural timing inputs. The bank's Musical accent, Musical sweep and Musical aperture are not library built-ins: they are embedded in each graph file.
2. **No smoothing, curves or Float Curve.** The design lists Smooth / Lag, Float Curve and Map Range curve modes (linear, smooth, stepped). None is built. All shaping on this page is linear Map Range plus the LFO shapes and the Envelope curve. The design plan's chain "low band → Smooth → Map Range → lens strength" cannot be built.
3. **Vector sockets.** The design folds X and Y parameters into one vector socket. The build gives each axis its own socket, which is why Random wire triangles can drive Centre x alone.
4. **Mix amount socket.** The design gives the Mix an `amount` socket for the `adjustable` blend. The build has no such socket; the amount is the pass's own `mix` value, set in the Composite group.
5. **Refused links.** The design shows a refused link's message on the canvas. The build refuses silently (Recipe B).
6. **Offline export of live drivers.** The design refuses live drivers when rendering offline. The build has this check in the compiler, but only the CPU check tools use it. The Studio's Render… button opens the AVS offline renderer and does not render node graphs.

---

## Code map

| Topic | Source |
|---|---|
| Bank generator: layers, shoulders, musical groups | `tools/node-studio/video-preset-builder.ts:45-100, 103-137, 314-321, 528-609` |
| Bank manifest and graphs | `presets/node-video/manifest.json`, `presets/node-video/*.graph.json` |
| VJ Bank loader and tab | `src/studio-next/native-bank.ts:13-44`, `src/studio-next/index.ts:155-162, 186-191` |
| Loading an entry (resets undo) | `src/studio-next/index.ts:132-145`, `src/studio-next/model.ts:259-262` |
| Adding a layer from the library | `src/studio-next/index.ts:432-434` |
| Moving a layer onto a wire | `src/studio-next/model.ts:128-189`, drop distance in `src/studio-next/index.ts` (node-drag handler, 24 screen px) |
| Add search from a socket | `src/studio-next/index.ts:437-443` |
| Field widgets (`auto`, "Enter a finite number.") | `src/studio-next/index.ts:99-112` |
| Driver view | `src/studio-next/index.ts` (`renderDriverProperties`) |
| Perform, Learn, recording | `src/studio-next/index.ts:315-322`, `src/sequencer/control-lane.ts:1-25` |
| Signal nodes (Pulse, Envelope, LFO, Random, Map Range, Onset classes, Control, Step lane) | `src/graph/signals.ts:183-337` |
| Envelope curve | `src/layers.ts:109-145` |
| Always-on timing | `src/graph/compile.ts:80-85` |
| Drive writes and the opacity clamp | `src/graph/drive.ts:90-139` |
| Live-driver export refusal | `src/graph/compile.ts:349-356` |
| scope geometry and stroke | `src/sources/scope.ts:80-114`, `src/shaders/src-scope.wgsl:60-91, 142-160` |
| radialbars writer | `src/sources/radialbars.ts:75-121` |
| V2 sources and period snapping | `src/sources/visual-v2.ts:55-112`, `src/shaders/visual-v2-sources/*.wgsl` |
| hypercylinder and the generative fields | `src/sources/generative.ts:41-54`, `src/shaders/src-generative.wgsl` |
| mirror, tile, modern FX (neon, bloom, chromatic) | `src/ops/mirror.ts:229-258`, `src/ops/tile.ts:87-118`, `src/shaders/op-modernfx.wgsl` |
| Studio Post defaults | `src/main.ts:181-186, 2802` |
