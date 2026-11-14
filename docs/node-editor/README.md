# Node Studio

Node Studio is the node editor of AAAVS. You build a visualizer preset as a graph of nodes. The graph compiles into the
same thing the AAAVS engine already plays, and the picture above the canvas shows the result live, with your audio.

This page is the entry point. It covers what Node Studio is, what you need, how to open it, a 10-minute first graph, the core
terms, and where the other pages are.

Every statement here describes the build in this repository.
Source references are paths from the repository root, with line numbers where they help. The original design plan
(not part of this repository) describes intent. Where intent and build differ, this page documents
the build and lists the difference in [Design vs build](#design-vs-build).

## Status

AAAVS reports each state on its own. A CPU check is not visual acceptance.

| State | Status |
| --- | --- |
| Implementation | Built. Served at `/studio-next` by the development server. `/studio` still serves the Legacy Studio. |
| Build | `npm run build` writes `dist/studio-next.js` and `dist/studio-next.css` next to the shared engine `dist/main.js` (`package.json` `build`). |
| CPU checks | `npm run check:fast` runs `tools/generate-pass-params.mjs --check`, `tools/run-graph-check.mjs`, `tools/run-graph-signals-phase3-check.mjs`, `tools/run-graph-groups-check.mjs`, `tools/run-video-preset-check.mjs`, `tools/run-studio-next-strobe-check.mjs` and `tools/run-studio-next-model-check.mjs`. They test the graph model, compiler, signals, groups, the VJ Bank files and flash limiting on the CPU. In this repository `tools/run-graph-check.mjs` and `tools/run-studio-next-model-check.mjs` are skipped, because they need the development corpus of AVS presets. |
| GPU evidence | No GPU result is claimed here. The VJ Bank has a capture tool (`tools/node-studio/capture-video-presets.mjs`), and the editor browser harnesses (`tools/node-studio/phase2-browser-check.mjs`, `tools/studio-next-phase3-check.mjs`) need a GPU. |
| Visual review | Pending. All 66 VJ Bank entries are `visualStatus: "draft"`, and the editor has not had a live visual review. |
| These pages | Written from source. Nothing was run in a browser or on a GPU to write them, so no picture claim here is a visual check. |

## Contents

| Page | What it covers |
| --- | --- |
| [README.md](README.md) | This page: overview, requirements, opening Node Studio, quick start, glossary. |
| [editor-guide.md](editor-guide.md) | The workspace in detail: panels, library, canvas, properties, transport, mouse and keyboard, saving, undo, Perform. |
| [node-reference.md](node-reference.md) | Every node kind: structure nodes, the 63 pass types and their parameters, the 19 signal nodes, sockets and connection rules. |
| [signals-and-modulation.md](signals-and-modulation.md) | How signals drive parameters each frame, determinism classes, musical time, the song map, MIDI/OSC controls and lanes. |
| [groups-and-avs.md](groups-and-avs.md) | Groups (subgraphs), their interface and library, and the AVS preset node with its ordered stack. |
| [graph-format.md](graph-format.md) | The graph file (`.aaavs.json`, `.graph.json`), canonical JSON, the `#g1.` URL hash, the compiler and its diagnostics. |
| [cookbook.md](cookbook.md) | Recipes and walkthroughs, including graphs from the VJ Bank. |
| [troubleshooting.md](troubleshooting.md) | Error messages, silent refusals, known defects and limits. |

## What Node Studio is

A preset in Node Studio is a **graph**. The picture is one chain of frame wires. It starts at a **Black** node and ends at
**Output**. Each **layer** on that chain is three nodes: a **pass** node (what is drawn or done to the picture), a **Mix**
node (how it blends) and a **Gate** node (when it is on). A **Palette** node holds the colours. Any number input can hold a
fixed value or take a wire from a **signal** node: audio bands, onsets, beat and bar clocks, song sections, MIDI or OSC,
LFOs, envelopes and math.

The graph never reaches the renderer directly. On every edit Node Studio compiles it into one of two results
(`src/graph/compile.ts:64-73`):

| Lane | What the graph compiles to | What plays it |
| --- | --- | --- |
| Native | A layer-stack `Preset` (ordered `LayerSpec`s) plus a small per-frame *drive program* for the signal wires | The native WebGPU layer engine (`src/layers.ts`, `src/renderer.ts`) |
| AVS | The bytes of one classic Winamp AVS preset (from an AVS preset node) | The AVS compatibility executor (CPU, with GPU lanes) |

One picture uses one lane. A graph cannot mix an AVS preset with native layers.

The compiler refuses a graph it cannot express. It marks the node that is wrong with a message, and the picture keeps
playing the last good result (`src/graph/compile.ts:5-8`).

### What it is for

- **Authoring native presets.** Build a layer stack from the 63 pass types (37 sources, 23 operators, 3 feedback passes),
  then make it musical with signal wires.
- **Editing the native V2 presets.** The 16 bundled V2 presets open as editable graphs. Compiling an unedited one gives back
  the same preset (`src/graph/migrate.ts:6-7`, checked for all bundled native presets by `tools/graph-check.ts`).
- **The VJ Bank.** 66 editable native graphs in `presets/node-video/`: 33 reference studies and 33 original companions.
  They load only in Node Studio.
- **Opening AVS presets.** An `.avs` file opens as one AVS preset node. Its bytes stay exact; you can reorder records and edit
  a few typed fields.
- **Live performance.** The Perform workspace binds MIDI or OSC controls, records control lanes, and edits 16-step patterns.

## Where it fits in AAAVS

Node Studio runs the shared AAAVS engine. The page loads `dist/main.js` (the engine) in *host mode*, then `dist/studio-next.js`
(the editor) (`studio-next.html:11, 42-43`; `src/main.ts:120`). The editor hands each compiled result to the engine
(`src/main.ts:2790-2806`).

| Part of AAAVS | Route | Relation to Node Studio |
| --- | --- | --- |
| Player | `/` (`standalone.html`) | The playback app. It does not open node graphs. Its Studio link opens the Legacy Studio, not Node Studio. |
| Legacy Studio | `/studio`, `/studio-legacy` (`index.html`) | The older layer-panel Studio. Same engine, no nodes. |
| Node Studio | `/studio-next` (`studio-next.html`) | The node editor. Header links go to the Player and the Legacy Studio. |
| Projector | `projector.html` | Opened from Node Studio (Projector button or `O`). It shows the same driven picture. |
| Offline render | Render tab, Render… button or `R` | Opens the shared offline render workbench. It renders AVS presets from the shared sources only, not node graphs. |
| MPC-HC port | separate repository | Consumes this repository. It does not evaluate node graphs. |

Only `src/main.ts`, `src/studio-engine.ts` and `src/studio-next/*` import the graph code (`src/graph/`). No other host plays
graphs.

### Where presets come from

| Source | Library tab | Opens as |
| --- | --- | --- |
| Native V2 bank (16 presets, groups "Native · V2 bank / V2-LAB", V2-GRID, V2-INK, V2-RAVE) | Presets | An editable graph |
| Legacy scenes (20) | Presets ("Native · legacy scenes (play only)") | Play only. No nodes. |
| The seven bundled AVS presets ("AVS · Community Picks") | Presets ("AVS · …") | One AVS preset node wired to Output |
| My AVS (saved in this browser profile) and the full local AVS catalog (when the server has one) | Presets | One AVS preset node |
| VJ Bank (66 graphs from `presets/node-video/manifest.json`) | VJ Bank | An editable graph |
| Your files: graph JSON, preset JSON, `.avs` | Open… (`Ctrl+O`) or drop on the window | A graph |

Your own native graphs persist only as files and URLs. Node Studio has no in-browser library for them, and no button that
exports a compiled graph as a Player preset.

## Requirements

| Need | Detail |
| --- | --- |
| Browser | Microsoft Edge, or another Chromium browser, with a working WebGPU adapter. The engine asks for `navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })` (`src/gpu.ts:22-31`). Its error text names Chrome, Edge, Firefox and Safari 26+. The committed evidence capture used Edge 154. |
| Graphics backend on Windows | Edge's normal ANGLE backend, Direct3D 11. That is where Edge offers a WebGPU adapter. Under ANGLE Vulkan, Edge offers no WebGPU adapter (`start-aaavs.bat:12-13`), so Node Studio cannot draw there. |
| Node.js and npm | To build (`npm run build`, esbuild) and run the local server (`node tools/serve.mjs`). |
| Local server | Listens on `http://127.0.0.1:4300` only (`tools/serve.mjs:28, 280`; `PORT` changes the port). It sends cross-origin isolation headers unless `NO_ISOLATION=1` (`tools/serve.mjs:30-34`). The page loads its scripts from `/dist/`, so open it through the server, not as a file. |
| Audio | A file the browser can decode, or the built-in 128 BPM test signal (`T`). The song-map scan needs Web Workers and skips files longer than 15 minutes (`src/song-map/decode.ts:5`). Node Studio has no microphone or line input. |
| Optional: MIDI | Web MIDI. The Perform panel's "Enable MIDI" asks for permission. |
| Optional: OSC | The server bridges UDP `127.0.0.1:9000` (`AAAVS_OSC_PORT`) to the WebSocket `/osc`. The page connects to it unless it is served over https. |

**Without a WebGPU adapter** the engine shows its error (for example "No WebGPU adapter. A GPU driver may be blocklisted.")
in a red-bordered box and stops (`src/main.ts:727-741`). The editor still draws and graphs still compile, but there is no
picture. The transport bar is drawn but inert (`src/studio-next/index.ts:409-414, 428`): Play, `◀ bar`, `bar ▶`, the seek bar,
Flash, GPU, Projector and Render… call the missing engine and do nothing, and so do the keys Space, T, O and R. Open audio
still opens the file picker, but the chosen file is not loaded. The readout never updates (`src/studio-next/index.ts:419`), so
the tempo, lock, bar and clock fields keep their placeholders `120.0 BPM`, `listening`, `bar 1.1` and `0:00`, and meters read
`—`. See [troubleshooting.md](troubleshooting.md).

## Open Node Studio

1. In the repository root, run:

   ```
   npm run dev
   ```

   This runs `npm run build` and then `npm run serve`. Wait for the line `aaavs  →  http://127.0.0.1:4300`.
   If you built already, `npm run serve` alone is enough.
2. In Edge on its normal backend, open `http://127.0.0.1:4300/studio-next`.

Other ways in:

- **`start-aaavs.bat` has no Node Studio target.** The batch file picks the backend from the resolved page. Only
  `index.html` (the Legacy Studio), reached through `start-aaavs.bat studio` or `start-aaavs.bat index.html`, opens on
  Edge's normal backend (`--use-angle=default`, profile `edge-default`). Every other page opens an Edge window on
  `--use-angle=vulkan`, where WebGPU is not available: `studio-next.html`, and `standalone.html` from `player` or no argument
  (`start-aaavs.bat:16-23`). To use the batch file only as a server, run `set AAAVS_NO_BROWSER=1` in the
  same `cmd` window first, then `start-aaavs.bat`, and open the URL above in a normal Edge window.
- **The VJ gallery.** `http://127.0.0.1:4300/presets/node-video/gallery.html` has a link "Open Node Studio · VJ Bank"
  (it opens `/studio-next` on the Presets tab) and, per graph, an Edit button that opens that graph through a `#g1.` URL.
- **A shared link.** A URL ending in `#g1.<…>` opens that graph at start-up. Node Studio reads the hash once, so a new hash
  in an open tab needs a reload.
- `?notimer=1` turns off the optional GPU timestamp queries (`src/gpu.ts:37-40`).

### What you see first

| Region | Where | What it holds |
| --- | --- | --- |
| Header | Top | "AAAVS Studio", the crumb `Native › <name>`, the workspace tabs Compose, Perform and Render, links Player and Legacy Studio, and `?` for help. |
| Library | Left (248 px; 210 px at a viewport width of 1350 px or less) | Tabs Presets, VJ Bank, Groups and Nodes, a search box (`/` focuses it) and the list. |
| Picture | Centre, top (330 px tall, 16:9) | The live engine picture. Hovering shows the name and bar/beat. `···` opens picture settings. `Ctrl+Space` maximises it. |
| Node editor | Centre, below the picture | A header bar (crumb, menus View, Select, Add and Node, the compile status chip, the seed chip) and the canvas with a grid, a minimap and a zoom label. |
| Properties | Right (324 px; 280 px at a viewport width of 1350 px or less) | Settings of the focused node or socket. With nothing selected, the Preset panel (name and seed). |
| Transport | Bottom | Seek bar and song-map label; Open audio, Play, `◀ bar`, `bar ▶`; LIVE, CUE, Go, Auto; tempo and beat dots; Flash, GPU lane, Projector, Render…; the clock. |

Splitters between the panels drag to resize; a dragged width (160 to 480 px) overrides either default
(`src/studio-next/style.css:90, 505`; `src/studio-next/index.ts:494`). `L` and `N` hide the library and the properties.

The first graph is the V2 preset `cathode-orbit` (`src/studio-next/index.ts:36`). Its nodes: a Palette, Black, four layers
titled `orbit`, `beam-trace`, `tube-burn` and `split-phosphor`, then Post and Output. `tube-burn` is selected.

Canvas basics: middle-button drag pans, the wheel zooms at the pointer, `Home` frames everything and `F` frames the
selection. The hint pill reads "MMB pan · wheel zoom · Shift+A add · Ctrl+drag cut · F6 panels". `?` or `F1` lists every
key; the full map is in [editor-guide.md](editor-guide.md).

## Quick start: a first audio-reactive graph

About ten minutes. You will clear the default preset, add one source layer, make its brightness follow the low band of the
audio, put the layer on the beat, and save the graph.

> **Photosensitivity.** Visualizers can flash. Flash limiting is on by default ("Flash limit" in the transport). It reduces
> large flashes but cannot guarantee a safe picture. Stop watching if you feel unwell.

Keys act on the region that has focus. Click the canvas before using canvas keys. Each step below is one undo step or more;
`Ctrl+Z` undoes and `Ctrl+Shift+Z` or `Ctrl+Y` redoes (up to 64 steps).

### 1. Give it sound

Press `T` (outside a text field). This starts the built-in test signal: a 128 BPM click that alternates a kick (a pitch drop
from 180 Hz to 45 Hz) and a noise hi-hat (`src/audio.ts:268-330`). Or click **Open audio** and pick a file; it starts
playing at once, and the song-map label above the seek bar shows its scan status.

### 2. Clear the stack

There is no "new graph" command. Start from a preset and remove its layers:

1. Click the title bar of the node titled `orbit` in the top row. (A click on a field edits the field instead.)
2. Press `Ctrl+X`. This is *delete and reconnect*: it removes the pass node together with its Mix and its Gate, and joins the
   chain again (`src/studio-next/model.ts:516-528`).
3. Do the same for `beam-trace`, `tube-burn` and `split-phosphor`.
4. Press `Home` to frame what is left: Palette, Black, Post and Output.

The status chip in the editor header still begins with "compiles · 0 layers". The bundled preset itself is unchanged; it is
rebuilt from code each time you load it.

### 3. Add a layer

1. In the library, click the **Nodes** tab.
2. Under **Sources**, click **phosphor-orbit** (the first entry).

Three nodes appear at the centre of the canvas (`src/studio-next/index.ts:432-434`):

| Node | Title | Role |
| --- | --- | --- |
| `phosphor-orbit` | phosphor-orbit | The pass node. A source: it draws a closed orbit trace that the waveform bends. |
| `phosphor-orbit~mix` | Add | Its Mix. The title is the blend mode. |
| `phosphor-orbit~gate` | Sustain | Its Gate, collapsed. It holds the always-on timing. |

The Mix is spliced into the chain just before Post: Black feeds the Mix's **A · under** input, the pass feeds **B · layer**,
the Gate feeds **Gate**, and the Mix output feeds Post. The pass already reacts to audio on its own, because its shader reads
the waveform and the level directly.

A new layer always starts with every parameter unset ("auto"), blend Add, opacity 1, colour slot primary and resolution 0.5.

### 4. Show its parameters

New layers hide parameters that have no stored value. On the `phosphor-orbit` node, click **+ 8 more (defaults)**.
Eight input sockets appear on the left edge: Orbit gain, Orbit scale, Harmonic detail, Waveform bend, Orbit period (bars),
Orbit center x, Orbit center y and Trace thickness. Their fields show "auto": nothing is stored, so the pass uses its own
fallback value.

### 5. Wire a Map Range into Orbit gain

1. Drag from the **Orbit gain** socket (the dot on the node's left edge) into empty canvas and release.
2. The add-node search opens with the title "Add signal connection · Enter to add". It lists only nodes with a compatible
   output. Type `map range` and press `Enter`.
3. A **Map Range** node appears where you released. Its **Result** output is already wired to Orbit gain.
4. On the Map Range node, set **To min** to `0.6` and **To max** to `2.5`. A field commits on `Enter` or when you click away.
   Leave **From min** 0, **From max** 1 and **clamp** checked.

Why: audio band values run from 0 to 1. Map Range turns them into a gain from 0.6 to 2.5. Signal values reach a parameter
unchanged, so put the range in the graph. The pass itself clamps this gain to 0..4.

### 6. Add Audio bands

1. Click empty canvas to the left of Map Range and leave the pointer there.
2. Press `Shift+A` (or `Tab`), type `audio` and press `Enter`. An **Audio bands** node appears at the pointer. Its chip says
   `live`.
3. Drag from its **Low** output to the Map Range **Value** input.

The Audio bands outputs now show small meters and numbers. The Orbit gain row shows the value arriving over the wire. The
low band (80 to 250 Hz) rises on every kick of the test signal, so the driven Orbit gain rises every other beat. Meters
refresh about ten times a second.

### 7. Inspect the drive

Click the **Orbit gain** socket. The Properties pane shows the **Driver** view:

- the chain of nodes that feeds the socket, as chips;
- **Now** (the current value), **Base value** (the stored value, still editable) and **Range** (taken from the Map Range);
- **Last four bars**, a trace of the last 16 beats while audio plays;
- **Evaluation**: "Every frame · before stack update", the socket it writes, and the seek class `live`, with the note
  "Live input is a performance. Record a control lane for reproducible playback."

The wire overrides the base value every frame and never overwrites it. Cut the wire (`Ctrl`+drag across it) and the stored
value is back on the next frame.

### 8. Put the layer on the beat

1. On the Mix node (titled **Add**), drag from its **Gate** input into empty canvas and release.
2. Type `accent` and press `Enter`. The built-in group **Accent pulse** is inserted and its **Gate** output is wired to the
   Mix. An input takes one wire, so this replaces the wire from the old Gate.
3. The old Gate, `phosphor-orbit~gate`, now feeds nothing. Click its title bar and press `X` (or `Delete`).

A Gate (or a group around one) on a Mix's Gate input sets that layer's own timing. Accent pulse fires every beat with
attack 0.02, hold 0.12 and release 0.55 beats (`src/graph/groups.ts:295-301`). The layer now turns on at each beat and
fades out within about 0.7 beat, and its gain still follows the low band. Accent pulse's inputs (Division, Attack, Hold,
Release) are *structural*: you can type new values on the node, but no wire can drive them.

### 9. Name, save and share

1. Click empty canvas so nothing is selected. Properties shows the **Preset** panel with **Name** and **Seed**.
2. Set Name to `first-orbit`.
3. Press `Ctrl+S` (or **Save graph…**). The browser downloads `first-orbit.aaavs.json` (`src/studio-next/index.ts:448`).
4. **Copy URL** puts a link with a `#g1.` hash on the clipboard. It carries the whole graph.
5. Reopen the file later with `Ctrl+O` (**Open…**) or by dropping it on the window.

Save before you load anything else. There is no unsaved-changes prompt. Loading a library entry, a file or a link replaces
the graph and clears undo. So do `,` and `.` (previous and next entry), Random, Go, and Auto when it advances.

### Next steps

- Make the drive reproducible: drive Orbit gain from a **Pulse** into an **Envelope** (both `pure`) instead of Audio bands.
  See [signals-and-modulation.md](signals-and-modulation.md).
- Add an operator (for example `kaleidoscope` or `mirror`). New layers use blend Add. Operators process the whole picture
  so far, and the bundled presets composite them with **Replace**; set it in the Mix's Composite group. See
  [node-reference.md](node-reference.md).
- Open a VJ Bank graph and take it apart. See [cookbook.md](cookbook.md).

## Core concepts

### The picture

| Term | Meaning | More |
| --- | --- | --- |
| Accumulator | The frame buffer the native layers draw into. It is cleared to black every frame. Sources draw into it; operators and feedback passes read it. | [node-reference.md](node-reference.md) |
| Spine | The single chain of frame wires: Black → Mix → Mix → … → (Post) → Output. Order on the spine is draw order: later layers composite over earlier ones. | [node-reference.md](node-reference.md) |
| Black | The start of the spine: the cleared accumulator. | [node-reference.md](node-reference.md) |
| Layer | One pass node, its Mix and its Gate. It compiles to one `LayerSpec`. Adding a pass from the library always creates all three. | [node-reference.md](node-reference.md) |
| Pass node | A node of kind `pass:<type>`, one of 63 types. Families: **source** (draws), **operator** (transforms the picture so far), **feedback** (keeps its own history). Operators and feedback passes have an extra **Picture so far** input. | [node-reference.md](node-reference.md) |
| Mix | Composites a layer onto the spine. Inputs: **A · under**, **B · layer**, **Gate** and **Opacity**. Its blend is one of replace, add, max (Lighten), min (Darken), 50/50, subtract, multiply, xor, adjustable or alpha. The node title is the blend name. | [node-reference.md](node-reference.md) |
| Gate | A layer's timing: a Euclidean pulse grid with probability (trigger), an attack/hold/release envelope in beats, and an anchor (start, peak, end). Wired into a Mix's Gate input, it *is* that layer's timing. The title is "Sustain" when hold is over 4 beats, else "Pulse". | [node-reference.md](node-reference.md) |
| Always on | The timing a layer gets when its Mix's Gate input is unwired or fed by a plain signal: a pulse every bar, attack 0, hold 256 beats, release 0, anchor start (`src/graph/compile.ts:80-85`). The layer stays fully on. | [node-reference.md](node-reference.md) |
| Palette | Exactly one per native graph. Four colour slots, bg, primary, secondary and accent, each in OKLCH with an intensity (above 1 is HDR headroom). A layer's colour is one slot. | [node-reference.md](node-reference.md) |
| Post | Optional finish just before Output: bloom, exposure, vignette and grain. Unset values use the host defaults 0.28, 1, 0.7 and 0.35 (`src/main.ts:2802`). | [node-reference.md](node-reference.md) |
| Output | Exactly one per graph. What reaches it is the picture. Its Properties hold the engine's flash mode (limit, strict, off), which is not saved in the graph. | [node-reference.md](node-reference.md) |
| Lane | Native or AVS. Decided by what feeds Output. One lane per picture. | [graph-format.md](graph-format.md) |
| AVS preset node | One classic AVS preset kept as its exact bytes. Inside is the *ordered stack* of its records. It comes from an `.avs` file, an AVS library entry, or a saved graph file or `#g1.` link that already contains one. The Add menu, the add-node search and the Nodes tab do not offer it: their structure list is Black, Palette, Mix, Gate, Post and Output only (`src/studio-next/index.ts:181, 208, 441, 450, 499`). | [groups-and-avs.md](groups-and-avs.md) |

### Signals and timing

| Term | Meaning | More |
| --- | --- | --- |
| Signal node | A node of kind `sig:<name>`, one of 19: 12 inputs (Value, Time, Beat & bar clock, Pulse, Audio bands, Section, Song features, Onset classes, Tempo, MIDI / OSC control, Step lane, Seed) and 7 math nodes (LFO, Random (seeded), Map Range, Math, Clamp, Switch, Envelope). | [signals-and-modulation.md](signals-and-modulation.md) |
| Base value | The value stored on an input socket. A wire overrides it each frame and never overwrites it. A saved graph holds base values only. | [signals-and-modulation.md](signals-and-modulation.md) |
| Drive | The per-frame evaluation of signal wires. It runs on the CPU before the layer stack updates, and writes layer parameters, layer opacity and the Post values. It cannot change blend, colour slot, timing or resolution. | [signals-and-modulation.md](signals-and-modulation.md) |
| Driven socket | An input with a signal wire. Selecting it opens the Driver view in Properties. | [editor-guide.md](editor-guide.md) |
| Determinism class | Shown as a chip on signal nodes. **pure**: a function of time, beats, seed and settings, plus the song map's bar grid where it covers the current time (Time's Bars, Beat & bar clock, LFO). **map**: reads song-map sections, features or onsets (Section, Song features, and Onset classes or Tempo with source `map`; `src/graph/signals.ts:97`). **lane**: plays a recorded control lane or a step pattern. **live**: live audio, live onsets, live MIDI/OSC or the live tempo tracker; not reproducible. | [signals-and-modulation.md](signals-and-modulation.md) |
| Song map | Beats, downbeats, sections, onsets and feature curves, scanned from the loaded audio file. It is read only where it covers the current time. Map-class nodes read its sections, features and onsets. Time, Beat & bar clock and LFO (pure) and Step lane (lane) also take bar positions and the meter from it, and fall back to beats ÷ 4 with 4 beats per bar when no map covers the time (`src/graph/signals.ts:192, 199-202, 212, 329`). | [signals-and-modulation.md](signals-and-modulation.md) |
| Trigger | A socket type for events (Pulse, onsets, section boundaries). A trigger becomes a value through an Envelope. | [signals-and-modulation.md](signals-and-modulation.md) |
| Perform | A workspace (tab, or `I` / `S`) for live controls: MIDI/OSC Learn, recording control lanes, and 16-step patterns. | [signals-and-modulation.md](signals-and-modulation.md) |

### Editing and files

| Term | Meaning | More |
| --- | --- | --- |
| Socket and wire | Inputs sit on a node's left edge, outputs on the right. A wire joins equal types, or bool and signal. Each input takes one wire; a new wire replaces the old one. | [node-reference.md](node-reference.md) |
| Socket types | frame (gold, square), signal (grey), trigger (green, diamond), audio (teal, ring), color (pink), vector (violet), bool (orange), text (purple, small square). | [node-reference.md](node-reference.md) |
| Seed and seed identity | The graph seed (shown as `seed 0x…`) and each node's id together seed every hashed choice. Renaming the id would change the look, so the editor shows it read-only as "Seed identity". The editable **Label** never seeds anything. | [graph-format.md](graph-format.md) |
| Compile and diagnostics | Every edit recompiles. An error outlines the node in red, lists its message on the node and in Properties, and the header says "<n> errors · last good plan still playing". Warnings are not shown in this build. | [troubleshooting.md](troubleshooting.md) |
| Status chip | "compiles · L layers → P passes · T targets": layers in the compiled preset, GPU passes in a plan where every layer is live, and GPU render targets. Disabled layers are counted; the engine replans every frame. | [graph-format.md](graph-format.md) |
| Group | A subgraph saved inside the graph. An instance is a `group:<id>` node whose sockets are the group's declared ports. A port is **Live** (wireable) or **Structural** (typed only). `Ctrl+G` groups, `Alt+G` ungroups, `Enter` and `Alt+↑` enter and leave. | [groups-and-avs.md](groups-and-avs.md) |
| Session state | Mute and solo (`M`, `S` on a pass) and AVS record power, mute and solo. Not saved and not in undo. The `P` power button on a pass *is* saved. | [editor-guide.md](editor-guide.md) |
| Chain preview | `Ctrl+Shift+click` on a pass, Mix or Black plays the chain up to that point. | [editor-guide.md](editor-guide.md) |
| LIVE, CUE, Go, Auto | `Shift+click` a library row to cue it, Go (`G`) to switch to it. Auto (`P` outside the canvas), while playing, commits the cue on the next bar; with nothing cued it moves to the next entry every 8 bars. | [editor-guide.md](editor-guide.md) |
| Graph file | Canonical JSON, version 1. The editor saves `<name>.aaavs.json`; VJ Bank files are `*.graph.json`. Both open with `Ctrl+O`. | [graph-format.md](graph-format.md) |
| `#g1.` URL | The whole graph as base64url canonical JSON in the URL hash. Read once at start-up. | [graph-format.md](graph-format.md) |
| VJ Bank | The 66 graphs in `presets/node-video/`, listed in the VJ Bank tab as "VJ · Reference studies" and "VJ · Original companions". Read-only server files: keep your edits by saving a file or copying the URL. Not the same thing as the "VJ" show plates in `docs/VJ-LINES-PLATES.md`. | [cookbook.md](cookbook.md) |

## Known limits at a glance

Details and workarounds are in [troubleshooting.md](troubleshooting.md).

- No "new graph" command, and no unsaved-changes prompt. Loading anything replaces the graph and clears undo.
- Refused connections do nothing and show no message. Compile warnings such as "doesn't reach Output" are never shown.
- A parameter cannot be set back to "auto" once it has a value. Undo is the only way back.
- AVS and native layers cannot share a picture. Post has no effect on AVS presets and is refused there.
- Nothing in a graph can drive an AVS field. AVS records can be reordered, but not added or deleted.
- The Render workbench does not render node graphs.
- "— ms" timings, the "previews off" chip and the "snap" chip are fixed placeholders.
- By code reading, the number keys `1`–`9`, `K`, `[` and `]` patch the running layer stack, but the drive restores every
  layer's compiled parameters each frame (`src/graph/drive.ts:125-139`), so on a native graph they have no lasting effect.

## Design vs build

These are the overview-level differences between the design documents and this build. Each other page lists the differences
in its own area.

| Topic | Original design plan | Build |
| --- | --- | --- |
| Phase status | The status table says phase 3 comes later. | Most of phase 3 is built: signal nodes (song-map, onset and section signals, MIDI/OSC controls with recorded lanes, step lanes), groups and a group library, the song map in the Studio, onset classes and control lanes (`src/graph/signals.ts:183-337`, `src/graph/groups.ts`). The design's phase 3 row also lists AVS encoders per effect; those are not built, and neither are AVS field drivers. The UI says so: "AVS field drivers are reserved for phase 3", "effect encoders are planned for phase 3" and "decoded EEL remains a read-only view until dedicated encoders arrive" (`src/studio-next/index.ts:400, 402, 439`). |
| Routes | `/studio-next` for the new Studio; `/studio` switches only after a live visual review. | As designed: `/studio` and `/studio-legacy` still serve `index.html` (`tools/serve.mjs:76`). |
| Header | Breadcrumb "bank › palette › preset › group". | "AAAVS Studio", then `<lane> › <name>` (`src/studio-next/index.ts:198`). |
| Library | Tabs Presets, Groups, Nodes. | Adds a VJ Bank tab (`src/studio-next/index.ts:167`). |
| Gate | Shipped as a built-in group; built-ins include "Phrase rest". | A structure node `gate`. The built-in groups Sustain and Accent pulse each wrap one Gate; Phrase rest is not built. |
| Signal kinds | Prefixed `signal:`. | Prefixed `sig:`. |
| Opening `.avs` | Group input → AVS preset node → Output. | AVS preset node → Output (`src/graph/migrate.ts:77-87`). |
| Graph file | `.aaavs.json` with a `graphVersion` field. | A `version` field (value 1). The editor saves `<name>.aaavs.json`; the VJ Bank uses `*.graph.json`. |
| Sharing | A plain-stack graph can still be copied as the old `#<base64url Preset>` hash. | Copy URL always writes `#g1.` (`src/studio-next/index.ts:449`). Old preset hashes still open. |
| Output | Has a flash-mode field. | Flash mode is an engine setting shown on the Output node; it is not saved in the graph. |
| Render | A workspace. | A tab that opens the existing offline workbench, which renders AVS presets only. |
| Canvas feedback | Optional node previews and per-node GPU time. | Not built; the chips are placeholders. The `Ctrl+Shift+click` chain preview is built. |

## Source map

For developers extending Node Studio. Paths are from the repository root.

| Area | Files |
| --- | --- |
| Page and editor UI | `studio-next.html`, `src/studio-next/index.ts` (UI, keyboard), `src/studio-next/model.ts` (editor model, undo, groups), `src/studio-next/style.css`, `src/studio-next/native-bank.ts` (VJ Bank loader) |
| Engine host | `src/main.ts` (host mode, per-frame drive at 2148-2172, `loadCompiled` at 2790-2806), `src/studio-engine.ts` (the engine contract) |
| Graph core | `src/graph/schema.ts` (types, canonical JSON, parse), `catalogue.ts` (sockets), `compile.ts`, `drive.ts`, `signals.ts`, `groups.ts`, `migrate.ts`, `hash.ts`, `avs-node.ts` |
| Pass parameters | `src/graph/pass-params.ts`, `src/graph/pass-params.generated.ts` (generated by `tools/generate-pass-params.mjs`; do not hand-edit) |
| Native engine | `src/layers.ts`, `src/renderer.ts`, `src/sources/`, `src/ops/`, `src/shaders/` |
| Server | `tools/serve.mjs` |
| VJ Bank | `presets/node-video/`, `tools/node-studio/video-preset-builder.ts`, `tools/node-studio/capture-video-presets.mjs` |
| CPU checks | `tools/graph-check.ts`, `tools/graph-groups-check.ts`, `tools/graph-signals-phase3-check.ts`, `tools/video-preset-check.ts`, `tools/studio-next-model-check.ts` (each run by a `tools/run-*.mjs` wrapper in `check:fast`) |
