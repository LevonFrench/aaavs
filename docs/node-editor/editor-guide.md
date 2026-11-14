# Node Studio editor guide

This page describes every pane, control and interaction of Node Studio, the node editor at `/studio-next`. It covers the inspector, the picture, the transport and audio input, saving and sharing, the preset banks, undo and redo, and every keyboard shortcut.

It describes the editor **as built**. Where the original design plan (not part of this repository) says something different, the difference is listed only in [Design and build differences](#design-and-build-differences). There are no screenshots yet, so the UI is described in words.

Related pages:

- [README](README.md): overview of the Node Studio documentation.
- [Node reference](node-reference.md): every node kind, socket and parameter.
- [Signals and modulation](signals-and-modulation.md): signal nodes, drivers, meters, MIDI/OSC and lanes.
- [Groups and the AVS node](groups-and-avs.md): subgraphs and the classic AVS preset node in depth.
- [Graph format](graph-format.md): the `.aaavs.json` / `.graph.json` file, the URL hash and the compiler.
- [Cookbook](cookbook.md): step-by-step recipes.
- [Troubleshooting](troubleshooting.md): error messages and fixes.

Source references in this page are paths relative to the repository root, with line numbers. Most of `src/studio-next/index.ts` is written as long single lines, so one line number often covers a whole function.

## Contents

1. [Opening Node Studio](#opening-node-studio)
2. [Screen layout](#screen-layout)
3. [Top header](#top-header)
4. [Library pane](#library-pane)
5. [Preset banks](#preset-banks)
6. [Picture pane](#picture-pane)
7. [Node editor header](#node-editor-header)
8. [The canvas](#the-canvas)
9. [Properties pane (the inspector)](#properties-pane-the-inspector)
10. [Compile status and errors](#compile-status-and-errors)
11. [Transport and audio input](#transport-and-audio-input)
12. [Perform workspace](#perform-workspace)
13. [Working inside a group](#working-inside-a-group)
14. [Working inside an AVS stack](#working-inside-an-avs-stack)
15. [Saving, loading, exporting and sharing](#saving-loading-exporting-and-sharing)
16. [Undo and redo](#undo-and-redo)
17. [Keyboard and mouse reference](#keyboard-and-mouse-reference)
18. [Known gaps and quirks](#known-gaps-and-quirks)
19. [Design and build differences](#design-and-build-differences)

---

## Opening Node Studio

### Requirements

- **A browser with WebGPU.** The engine stops with one of these messages when WebGPU is missing:
  - "WebGPU is not available. aaavs is WebGPU-only by design (plan §4.9) — use Chrome, Edge, Firefox or Safari 26+."
  - "No WebGPU adapter. A GPU driver may be blocklisted."
  - "Could not acquire a webgpu canvas context."

  The message appears in a red-bordered box over the page. The editor itself still opens and edits still compile, but there is no picture, no transport, no meters and no readout. Buttons such as Play and Projector do nothing.
- **The AAAVS dev server.** Run `npm run dev` (build, then serve) or `npm run build` followed by `npm run serve`. The server listens on port 4300 unless `PORT` is set, and accepts loopback requests only.

### Address

Open `http://127.0.0.1:4300/studio-next`.

| Route | Page |
|---|---|
| `/studio-next` | Node Studio (`studio-next.html`) |
| `/studio`, `/studio-legacy` | The legacy Studio (`index.html`) |
| `/` | The Player (`standalone.html`) |

Nothing in the Player or the legacy Studio links to Node Studio. The Player's Studio button opens the legacy Studio. `start-aaavs.bat studio` also opens the legacy Studio, and other pages start Edge with ANGLE Vulkan, where Edge offers no WebGPU adapter. Type the address into a normal browser window instead.

URL options:

| Option | Effect |
|---|---|
| `#g1.<data>` | Opens the graph stored in the hash. The older `#<preset data>` form is also accepted and converted. A broken hash shows a notice and the default graph opens. The hash is read once at start-up; changing it later needs a reload. |
| `?notimer=1` | Turns off the optional GPU `timestamp-query` feature. |

### What you see first

The editor opens the V2 preset `cathode-orbit` as an editable graph, and selects its `tube-burn` node. If the address has a `#g1.` hash, that graph opens instead. The library then loads the AVS catalogues and the VJ Bank in the background.

Source: `studio-next.html:1-45`; `src/studio-next/index.ts:36, 499-502`; `src/gpu.ts:22-51`; `tools/serve.mjs:28, 76`; `src/graph/hash.ts:12, 37-42`.

---

## Screen layout

The window is a grid of six regions.

| Region | Position | Contents |
|---|---|---|
| Top header | Top row | Product name, breadcrumbs, workspace tabs (Compose, Perform, Render), links, help button |
| Library | Left column (248 px) | Tabs Presets, VJ Bank, Groups, Nodes; search; list |
| Picture | Centre, top (330 px high) | The live 16:9 picture with overlays |
| Node editor | Centre, below the picture | Editor header (menus and status), then the node canvas |
| Properties | Right column (324 px) | The inspector for the selected node, socket or record |
| Transport | Bottom row | Seek bar, song map, play controls, cue slots, tempo, output buttons, clock |

The interface is dark only. There is no light theme.

### Resizing and hiding panes

- **Splitters.** Three 5 px splitters sit between the library and the centre, between the centre and properties, and between the picture and the editor. Drag one to resize. While dragging, the library and properties widths are clamped to 160–480 px, and the picture height to 120 px up to the window height minus 250 px. A focused splitter also takes the arrow keys: → or ↓ makes its pane 20 px larger, ← or ↑ 20 px smaller. Arrow-key resizing has a different limit from dragging: a minimum of 120 px for all three splitters (also for the library and properties widths) and no maximum.
- **Hide panes.** L hides or shows the library. N hides or shows properties.
- **Maximise the picture.** Ctrl+Space, the backtick key, View › Maximise picture, or the picture's ··· menu. The node editor is hidden and the picture fills the centre. Repeat to restore.
- **Automatic sizes.**
  - Perform workspace: picture height 55% of the window (45% in windows under 780 px tall).
  - Inside an AVS stack: picture height 158 px.
  - Windows under 780 px tall: picture height 230 px.
  - Windows under 1350 px wide: library 210 px, properties 280 px, and the transport row wraps.

These automatic heights use CSS `!important`, so the picture splitter has no visible effect in Perform, inside an AVS stack, or in a window under 780 px tall (observed in code).

### Moving focus between regions

F6 moves focus to the next visible region in this order: library, picture, canvas, properties, transport. Shift+F6 moves back.

Source: `src/studio-next/style.css:87-143, 431-436, 505-510`; `src/studio-next/index.ts:494`.

---

## Top header

From left to right:

| Item | Behaviour |
|---|---|
| **AAAVS Studio** | Product name. |
| Breadcrumbs `<lane> › <name>` | The lane is "Native" for a native graph, "AVS" when the graph compiled to the AVS lane, and "Legacy" for a legacy scene. The name is the graph name. |
| **Compose** | Leaves the Perform workspace. Shown as active when Perform is off. |
| **Perform** | Turns on the [Perform workspace](#perform-workspace). |
| **Render** | Opens the shared offline render workbench. It renders AVS presets from the shared AVS sources only; it cannot render a node graph. While the workbench is open, Node Studio ignores its own keyboard shortcuts. |
| **Player** | Link to `/`. |
| **Legacy Studio** | Link to `/studio-legacy`. |
| **?** | Opens the help dialog (also ? or F1). |

The help dialog is titled "Node Studio · keyboard & safety". It shows a photosensitivity warning and a 26-row key table. It closes with its Close button or Escape. See [Keyboard and mouse reference](#keyboard-and-mouse-reference) for the full list.

Source: `src/studio-next/index.ts:196-201, 451`.

---

## Library pane

The library has, from top to bottom: four tabs, a search box, a tool row, and the scrolling list.

### Tabs

| Tab | Lists | Click a row to |
|---|---|---|
| **Presets** (default) | Native V2 presets, legacy scenes and AVS presets | Load it |
| **VJ Bank** | The node-graph studies and companions in `presets/node-video/` | Load it |
| **Groups** | Built-in and saved groups | Insert an instance at the canvas centre |
| **Nodes** | Every pass type, signal node and structure node | Add it at the canvas centre |

What each bank contains is described in [Preset banks](#preset-banks).

### Search

The search box (placeholder "Search", shortcut `/`) filters as you type.

| Tab | Matches |
|---|---|
| Presets, VJ Bank | Entry name, group name and summary |
| Groups | Group name and id |
| Nodes | Pass type id; signal label and kind. The Structure section is always shown. |

### Tool row

| Tab | Buttons |
|---|---|
| Presets | **Open…** (file picker), **★** (show favourites only; the button looks the same on and off, observed in code), **Random**, **My AVS…** |
| VJ Bank | Open…, ★, Random, **Refresh bank** |
| Groups | **Import group…**, **Group selected** |
| Nodes | Open…, ★, Random. These act on the preset list, not on nodes. |

- **★** filters the list to favourites. When the filter is on, the button gets the class `on`, but no stylesheet the page loads styles that class on a library button, and the button sets no `aria-pressed`, so it does not light up. Check whether the list shrank to see whether the filter is on (observed in code).
- **Random** loads an entry from the current filtered list. The choice is based on the wall clock, not on a seed.
- **My AVS…** opens a menu:
  - **Import My AVS bank…**: reads a bank `.json` file into the browser's My AVS store. Notice: "My AVS bank imported."
  - **Export My AVS bank…**: downloads `my-avs-bank.json`.
  - **Refresh library**: reloads the AVS sources and the VJ Bank.
- **Refresh bank** reloads the VJ Bank manifest.

### Rows on the Presets and VJ Bank tabs

- A section header names each group and shows how many entries it holds.
- Each row shows palette swatches (native and legacy) or a coloured glyph (AVS and VJ graphs), the name, a ★ if it is a favourite, and a short meta text:

  | Entry | Meta text |
  |---|---|
  | Native V2 preset | Layer count |
  | Legacy scene | "play" |
  | VJ study | "study" |
  | VJ companion | "new" |
  | AVS preset | (none) |

- The current entry has an accent bar. A cued entry has an amber bar.
- Tooltips:
  - VJ graphs: the summary and the approximation notes.
  - Legacy scenes: "Play this legacy scene; it has no editable nodes."
  - Other rows: their summary, or "Enter to play · Shift+Enter to cue · * favourite".
- **Click** loads the entry. **Shift+click** cues it in the transport's CUE slot (see [Transport](#live-cue-go-and-auto)).
- With no matches: "No presets match this filter."
- Without a search term, the Presets list ends with an "AVS · My AVS" note ("Saved in this browser profile." or "Open an .avs file, then choose Add to My AVS in its properties."). If the server has no local AVS catalogue, an "AVS · Full local catalog" note follows: "No local catalog is available on this server."

### Library keyboard

These keys work when a library row has focus.

| Key | Action |
|---|---|
| ↑ / ↓ | Previous / next row |
| Home / End | First / last row |
| Enter | Load the preset |
| Shift+Enter | Cue the preset |
| `*` | Toggle favourite |
| Escape | Clear the search |
| ← / → | Ignored (they do not skip bars here) |

On Nodes and Groups rows, Enter presses the row's button. Escape inside the search box itself does not clear it.

### Loading an entry

Loading a library entry does all of the following:

- stops any control recording or MIDI learn, clears socket focus and driver traces;
- leaves an AVS stack or group;
- clears session mute and solo, the AVS record power/mute/solo, and the engine mixer;
- **resets undo history**;
- selects `tube-burn`, else the first pass node, else the first node;
- frames the whole graph and sends it to the engine.

Opening a file (Open… or a dropped file) does the same, with two differences: it selects nothing, so the Properties pane shows the [Preset panel](#preset-panel-nothing-selected), and it does not clear the engine mixer. The `#g1.` hash graph read at start-up also resets undo history, then selects `tube-burn`, else the first pass node, else nothing. It never falls back to the first node, so an AVS hash graph, for example, opens with nothing selected.

> **There is no unsaved-changes prompt.** Loading another entry, pressing `,` or `.`, Random, Go, or Auto discards your edits without asking. Save first (Ctrl+S) or copy the URL.

Source: `src/studio-next/index.ts:33, 132-194, 450, 472, 499`; `src/studio-next/model.ts:259-262`; `src/studio-next/style.css:77, 438-443, 526`.

---

## Preset banks

### Presets tab

| Group in the list | Contents | Editable as a graph |
|---|---|---|
| Native · V2 bank / V2-LAB, V2-GRID, V2-INK, V2-RAVE | 16 V2 presets, four per palette (for example `cathode-orbit`, `eclipse-transit`, `paper-attractor`, `fold-engine`) | Yes. Each opens as Palette, Black, one pass + Mix + Gate per layer, Post and Output. |
| Native · legacy scenes (play only) | 20 scenes: lab, grid, rave, prism, abyss, signal, bloom, lattice, rotor, velocity, flora, ghost, atlas, ember, pulse, veins, kinetic, vector, organism, fracture | No. They play unchanged; the canvas reads "Legacy native scene · play only". |
| AVS · Community Picks | The seven bundled classic AVS presets | Yes, as one AVS preset node wired to Output |
| AVS · My AVS | AVS presets you saved in this browser | Yes, as above |
| AVS · Full local collection | The server's local `avs presets` catalogue, when present | Yes, as above |

Editing is refused on a legacy scene: "Legacy scenes are play only. Choose a V2 preset to edit nodes." Adding a layer gives "Choose a V2 preset before editing its graph."

### VJ Bank tab

- The VJ Bank is the folder `presets/node-video/`, read from `/presets/node-video/manifest.json`. It holds 66 graphs in 33 pairs. Each pair has a reference **study** (group "VJ · Reference studies") and an original **companion** (group "VJ · Original companions").
- A note at the top reads "Editable procedural studies and original companions. Hover a preset for approximation notes." It links to the paired gallery (`/presets/node-video/gallery.html`, new tab).
- Each graph is fetched the first time you choose it and then cached. A failed fetch is not cached, so choosing the row again retries.
- The bank is read-only server files. To keep an edit, save the graph or copy its URL.
- Loader errors appear as notices, for example "VJ bank could not be loaded (503)." or "Unsupported VJ bank manifest."

See the [Cookbook](cookbook.md) for walkthroughs of bank graphs.

### Groups tab

| Section | Rows |
|---|---|
| Built-in groups | **Sustain** (division 2bar, hold 8.5 beats, release 2) and **Accent pulse** (division beat, attack 0.02, hold 0.12, release 0.55) |
| Saved groups | Groups saved with **Save to Groups**, stored in this browser |

- Each row shows "v<version> · <n> in" (version and number of inputs).
- Click a row to insert an instance at the canvas centre.
- Saved rows also have **Export** (downloads `<name>.aaavs-group.json`) and **Remove saved copy**.
- With no saved groups: "Make a group with Ctrl+G, then choose Save to Groups in its properties. Presets embed a versioned snapshot."
- **Import group…** adds a `.aaavs-group.json` file to the saved groups. It does not insert an instance: "Group snapshot imported. Choose it to add an instance."

See [Groups and the AVS node](groups-and-avs.md).

### Nodes tab

| Section | Rows |
|---|---|
| Sources / Operators / Feedback | The 63 pass types by type id, each marked "Layer". The section header repeats whenever the family changes, so with no search "Operators" appears three times and "Feedback" twice. |
| Signals · inputs | Value, Time, Beat & bar clock, Pulse, Audio bands, Section, Song features, Onset classes, Tempo, MIDI / OSC control, Step lane, Seed |
| Signals · math | LFO, Random (seeded), Map Range, Math, Clamp, Switch, Envelope |
| Structure | Black, Palette, **Add** (this is Mix), **Sustain** (this is Gate), Post, Output |

Each signal row carries a chip with its determinism class: pure, live, map or lane. The chip shows the node's default class (for example Onset classes always shows "live" here). The node's own footer shows the class for its current settings.

The Mix and Gate entries are labelled "Add" and "Sustain" because the button shows the title a new node would get: a new Mix uses the Add blend, and a new Gate holds for 256 beats, which titles it "Sustain".

The AVS preset node is not in this list. It only appears when you open an `.avs` file or an AVS library entry.

Clicking a pass type adds a whole layer. See [Adding nodes](#adding-nodes).

### Favourites and recents

★ marks are stored in this browser (`aaavs-node-studio-favourites`). The editor also records the last 30 loaded entries (`aaavs-node-studio-recents`) but never displays them.

Source: `src/studio-next/index.ts:52-57, 69-77, 147-194`; `src/studio-next/native-bank.ts:13-44`; `src/presets/index.ts:228-260`; `src/graph/groups.ts:295-301`.

---

## Picture pane

The picture is a 16:9 frame. The engine draws into a WebGPU canvas and adds two 2D canvases: one for native output with flash protection and one for the AVS lane.

The overlays are hidden until you point at the picture. The name and bar/beat overlays appear while the pointer is over the picture or the picture has keyboard focus. The hint and the ··· button appear only while the pointer is over the picture; with keyboard focus alone they stay invisible, even when the ··· button itself has focus (observed in code).

| Overlay | Shows |
|---|---|
| Bottom left | "<name> · native WebGPU" or "<name> · AVS", plus " · chain preview" while a [chain preview](#chain-preview) is active |
| Top right | "bar N · beat M" |
| Hint | "Ctrl+Space maximise picture" |
| **···** button | The picture menu |

The ··· menu:

| Item | Effect | Key |
|---|---|---|
| Maximise picture | Hide the node editor and enlarge the picture | Ctrl+Space or `` ` `` |
| Debug | Toggle the engine's debug overlay | D |
| AVS upscale · U | Cycle pixelated → sharp-bilinear → integer-letterbox | U |
| AVS raster · V | Cycle classic → crisp → high | V |
| AVS frame lock · F | Cycle display → 60 → 30 | F (outside the canvas) |

The three AVS settings affect only how the AVS lane is presented. They are saved in the browser and shared with the legacy Studio. Node Studio does not show their current value.

Source: `studio-next.html:18-24`; `src/studio-next/index.ts:419, 495`; `src/studio-next/style.css:426-427`; `src/avs-presentation.ts:267-269`.

---

## Node editor header

The bar above the canvas holds a breadcrumb, four menus and status chips.

### Breadcrumb

| State | Breadcrumb |
|---|---|
| Normal | `<name>` |
| Inside groups | `<name> › <instance id> › …`, plus an **Alt+↑ back** button |
| Inside an AVS stack | `<name> › AVS preset (inside)`, plus an **Alt+↑ back** button |
| Legacy scene | `<name> · legacy scene` |

### Menus

| Menu | Items |
|---|---|
| **View** | Frame all · Frame selected · Maximise picture |
| **Select** | All nodes · Select linked · Clear selection |
| **Add** | Node… (opens the add-node search at the last pointer position) · Comment frame (frames the selection) |
| **Node** | Group selected · Ctrl+G · Ungroup · Alt+G · Expose socket · Ctrl+E · Save graph… · Open… · Copy URL · Undo · Redo |

A menu opens as a popup list with the first item focused. A click outside closes it.

### Status chips

| Chip | Meaning |
|---|---|
| "compiles · L layers → P passes · T targets" (green) | The native graph compiles. L layers, P render passes, T render targets. This plan counts every layer as live, including disabled ones. |
| "compiles · AVS bytes" (green) | The graph compiled to the AVS lane. |
| "N error(s) · last good plan still playing" (red) | The graph does not compile. The engine keeps the last graph that did. |
| "<n> B · byte-exact round trip" / "<n> B · decode error" | Inside an AVS stack: byte count and whether the bytes decode. "byte-exact round trip" is shown whenever the bytes decode; it is not a live comparison. |
| "play only · legacy scenes have no nodes" | A legacy scene is loaded. |
| "seed 0x…" | The graph seed in hexadecimal. |
| "previews off", "snap" | Fixed labels. They are not controls and never change. |

While a chain preview is active, an **Exit chain preview** button appears.

Source: `src/studio-next/index.ts:202-217`.

---

## The canvas

The canvas shows the graph: nodes, wires, comment frames and reroute points, on a grid.

### What is drawn

**Grid and overlays.** Grid lines every 20 and 100 world units, scaled with zoom. The zoom level ("70%") sits bottom left, and a hint pill reads "MMB pan · wheel zoom · Shift+A add · Ctrl+drag cut · F6 panels". A minimap (184 × 112 px) sits bottom right.

**Comment frames.** Labelled boxes behind the nodes, with an optional note and colour.

**Wires.** Smooth curves from an output on the right of a node to an input on the left, routed through any reroute points. A wire into a socket that has a compile error is drawn as a dashed red line.

**Sockets and wire colours.**

| Socket type | Wire colour | Socket shape |
|---|---|---|
| frame | gold (thicker wire) | square |
| signal | grey | circle |
| trigger | green | diamond |
| audio | teal | ring |
| color | pink | circle |
| vector | violet | circle |
| bool | orange | circle |
| text (code) | purple | small square |

A socket's tooltip reads "<label> · <type> · drag to connect".

**Nodes.** Each node has a coloured header stripe for its category: source (green), operator (amber), feedback (violet), mix (blue), gate (orange), input signal (pink), math signal (grey), AVS (yellow), output/black/post (light grey), palette (grey-blue), group (teal).

| Part | Contents |
|---|---|
| Header | Collapse toggle ▾/▸; title; type text; for pass nodes, **P M S** buttons |
| Body | Output rows, input rows, kind-specific rows |
| Footer | Signal nodes: class chip, plus "provisional map" when the node's own class is map and the song map is not complete (or there is none). Only Section, Song features, and Onset classes or Tempo with source set to map have the map class; pure, live and lane nodes never show this chip. Pass nodes: "pass i · <kind>" chips from the last good plan, plus a fixed "— ms". |
| Error block | The compile messages for this node |

Titles:

| Node | Title | Type text |
|---|---|---|
| Pass | Label if set, else the node id | Pass type id |
| Mix | Label, else the blend name (for example "Add") | "Mix" |
| Gate | Label, else "Sustain" if hold > 4 beats, else "Pulse" | Pulse division |
| Signal | Label, else the signal name | — |
| Palette | Label, else "Palette" | Palette name |
| Others | Label, else the capitalised kind | — |

Body rows:

- **Outputs.** Signal and trigger outputs carry a small meter and a value. A trigger shows ● when it fired in the last quarter beat, else ·. A section role shows the role name. "—" means no data yet. Palette outputs show a colour swatch.
- **Inputs.** A wired input shows its label and a meter of the incoming value, written "value ← base". An unwired input shows an inline field you can edit. A pass `color` input is a select of the palette slots.
- **Hidden defaults.** Pass parameters with no stored value and no wire are hidden behind a "+ N more (defaults)" row. Click it to show them for this session. Ctrl+H toggles this for the selection.
- **Kind-specific rows:**
  - Mix: "Mode" (the blend name).
  - Gate: "Pulse <division> · E(k,n) · p <probability>", "A · H · R … beats", "Lands on", and an envelope curve.
  - Signal nodes: their settings, inline (except lane, binding and steps).
  - Black: "The accumulator clears to black each frame."
  - Output: "Flash <mode>".
  - AVS preset: "<bytes> B · <records> records" and an **Enter ordered stack** button.
  - Group instance: an **Enter group** button and "v<version> · <n> inner nodes".

Node states: selected (accent outline), focused (extra glow), error (red outline), muted (55% opacity, when session-muted or powered off), collapsed (header only, with its frame inputs and wired inputs on the left edge and every output socket on the right edge, wired or not).

Meters and value labels refresh about ten times a second.

### Navigating

| Action | How |
|---|---|
| Pan | Middle-button drag. A horizontal scroll (trackpad) also pans. |
| Zoom at the pointer | Mouse wheel, or Ctrl+wheel (trackpad pinch). Zoom is limited to 15%–250%. |
| Frame all | Home, or View › Frame all |
| Frame selected | F, or View › Frame selected |
| Jump | Click the minimap. The view centres on that point. The minimap cannot be dragged. |

A trackpad's vertical two-finger scroll zooms rather than pans.

The root view (pan and zoom) is stored in the graph, so it is saved in files and URLs. Undo and redo keep your current view. A group you enter has its own view only while you stay inside it. Entering a group always frames its contents. Leaving discards the group's view and frames the whole root graph, which replaces the root view you had before you entered.

### Selecting

| Action | How |
|---|---|
| Select a node | Click it. If it is already part of a multi-selection, the click only focuses it. |
| Toggle a node | Shift+click |
| Remove a node from the selection | Ctrl+click without moving |
| Box select | Drag on empty canvas (replaces the selection) |
| Add by box | Shift+drag on empty canvas |
| Subtract by box | Ctrl+Shift+drag on empty canvas |
| Clear | Click empty canvas, or Select › Clear selection |
| Select all | Select › All nodes (there is no key) |
| Select linked | Ctrl+L, or Select › Select linked. Grows the selection along every wire. |
| Focus the nearest node | Arrow keys |

The box selects every node it touches. The **focused** node is the one the Properties pane shows.

### Adding nodes

There are four ways to add a node.

1. **Add-node search.** Shift+A or Tab in the canvas, right-click on empty canvas, or Add › Node…. A popup "Add node · Enter to add" opens at the pointer with a search field. The options are:
   - "Layer · <type>" for each of the 63 pass types;
   - "Input · <label> · <class>" and "Math · <label> · <class>" for the 19 signal nodes;
   - "Group · <name>" for built-in and saved groups;
   - Black, Palette, Mix, Gate, Post, Output.

   Type to filter. ↑/↓ moves the highlight, Enter adds, Escape closes. With no match: "No node matches this socket type and search."
2. **Drag from a socket and release on empty canvas.** The same popup opens, titled "Add <type> connection · Enter to add". It lists only nodes with a compatible socket. The new node is wired to its first compatible socket.
3. **Library.** Click a row on the Nodes or Groups tab. The node appears at the centre of the canvas.
4. **Perform panel.** **+ Control** and **+ Step lane** add those signal nodes at the pointer.

**A pass type always adds a whole layer.** Choosing a pass creates three nodes in one undo step ("Add layer"):

| Node | Id | Settings |
|---|---|---|
| Pass | The type id, made unique (`bloom`, `bloom-2`, …) | No stored parameters (every parameter shows "auto"), palette slot primary, resolution 0.5, enabled |
| Mix | `<id>~mix` | Blend Add, opacity 1 |
| Gate | `<id>~gate` (collapsed) | Always on: division bar, E(1,1), probability 1, envelope 0/256/0 beats, lands on start |

The new layer is spliced into the picture chain just before Post (or before Output if there is no Post). Operators and feedback passes also get their `in` wire from the chain.

New layers always use blend Add, even for operators. Most operators are designed for blend Replace: switch the Mix to Replace for the intended look. See [Node reference](node-reference.md).

Any other kind is added alone, with its default values. A new Palette copies the existing Palette's colours, or uses the default "studio" palette.

### Connecting and disconnecting

| Action | How |
|---|---|
| Connect | Drag from a socket and drop on a socket of the opposite direction. |
| Replace a wire | Connect to an input that already has a wire. Every input takes one wire; the old one is removed. |
| Detach a wire | Alt+drag from a wired input. The wire is removed (its own undo step) and the drag continues from the original source, so you can drop it elsewhere. |
| Cut wires | Ctrl+drag across wires. A dashed red line follows the pointer. Every wire it crosses is cut, as one undo step. |
| Add a reroute point | Shift+click on a wire. |
| Move a reroute point | Drag the dot. |

Links follow the type rules in [Node reference](node-reference.md): equal types connect, and bool and signal connect both ways. A refused connection does nothing and shows no message. The model's reason (for example "A trigger cannot feed a signal input." or "This setting cannot be driven.") is recorded but not displayed.

A wire never overwrites the value stored on the input. Cutting the wire brings the stored value back. See [Signals and modulation](signals-and-modulation.md).

Reroute points cannot be deleted in the UI. Undo removes a reroute you just added.

### Moving and inserting

- **Drag a node by its header** to move the whole selection. Moves snap to 20 world units and are one undo step ("Move nodes"). Dragging the body does nothing, because the body holds the fields.
- **Insert on a wire.** When you release a dragged node within 24 screen pixels of a wire (not one of its own wires), it is inserted into that wire. Hold Alt as you release to move without inserting.
  - A **pass** node (or its Mix) inserts only on a frame wire into a Mix's A input, Post's input or Output's input. The whole layer (pass, Mix and Gate) moves there, and the chain closes up where it left. A pass without a Mix gets a new Mix (blend Add) and an always-on Gate.
  - Any **other** node is spliced in with its first compatible input and output. A node that was already wired elsewhere is lifted out first, and its old neighbours are rejoined.
  - An insert that does not fit does nothing, with no message.
- **Nudge.** Alt+arrow keys move the selection 20 units. Each press is one undo step.

### Deleting

| Key | Action |
|---|---|
| X or Delete | Delete the selected nodes and their wires. |
| Ctrl+X | Delete and reconnect. For a pass or a Mix it removes the whole layer (pass, Mix, and the Gate if nothing else uses it) and rejoins the chain. Other nodes are removed and their upstream source is wired to their downstream inputs where the types allow. Ctrl+X does **not** copy. |

### Copy, paste and duplicate

| Key | Action |
|---|---|
| Ctrl+C | Copy the selection and the wires between selected nodes to an internal clipboard. Notice: "Copied selection". It does not use the system clipboard. |
| Ctrl+V | Paste at the pointer. |
| Shift+D | Duplicate the selection, offset by 32 units. |

Pasted and duplicated nodes get new ids (`wall` becomes `wall-2`). A node id is the node's seed identity, so a copy has a **new seed** and its random decisions differ. Pasted group instances carry their own copy of the group definition. The clipboard survives loading another document.

To duplicate a layer, select only the pass, press Shift+D, then drag the copy's header onto a frame wire in the chain. The copy gets a new Mix (blend Add) and an always-on Gate.

### Collapsing and hidden sockets

- H collapses or expands the selection. The ▾/▸ toggle collapses one node. Both are undoable and saved.
- Ctrl+H shows or hides defaulted parameter sockets on the selected nodes. This is session-only.

### Comment frames

Ctrl+J, or Add › Comment frame, draws a frame labelled "Selection" around the selected nodes. Frames cannot be moved, renamed, recoloured or deleted in the UI; undo removes one you just made. Frames loaded from a file keep their label, note and colour.

### Chain preview

Ctrl+Shift+click a pass, a Mix or Black to see the chain only up to that point. The editor compiles a temporary copy with that Mix (for a pass, the Mix it feeds) or Black wired to Output and loads it into the engine as the picture. It is a picture-only preview: the audio track and the transport are not touched. The picture overlay adds " · chain preview" and the editor header shows **Exit chain preview**. Choosing another kind of node gives "Choose a pass or Mix to preview its native chain." The saved graph is not changed.

### Keyboard work in the canvas

- Arrow keys focus the nearest node in that direction.
- Enter on a focused node:
  - AVS preset node: enter its ordered stack;
  - group instance: enter the group;
  - any other node: enter **socket mode**, which focuses the node's first socket.
- In socket mode, ↑ moves to the previous socket and ↓, ←, → to the next. Enter focuses that row's field (or the first field in Properties). Escape leaves socket mode.
- A focused socket counts as a selected socket: a wired input then opens the [Driver view](#driver-view) in Properties.
- M, S and P act on the focused pass: mute, solo and power. See [Session controls](#session-controls-p-m-s).

### Session controls (P M S)

Pass nodes have three header buttons.

| Button | Key | Effect | Saved? | Undoable? |
|---|---|---|---|---|
| **P** power | P | Turns the layer on or off (`props.enabled`). An off layer is drawn at 55% opacity and does not render. | Yes | Yes ("Layer power") |
| **M** mute | M | Mutes the layer in the engine | No (session only) | No |
| **S** solo | S | Solos the layer in the engine | No (session only) | No |

Mute and solo are cleared when you load another entry or file.

Source: `src/studio-next/index.ts:252-309, 432-445, 453-470, 473-492`; `src/studio-next/model.ts:88-189, 464-602`; `src/studio-next/style.css:44-65, 164-230, 278-290`.

---

## Properties pane (the inspector)

The Properties pane shows one view at a time. The first matching rule wins:

| # | Situation | View |
|---|---|---|
| 1 | Inside an AVS stack, with a record selected | AVS record inspector ([below](#working-inside-an-avs-stack)) |
| 2 | A legacy scene is loaded | "Legacy scene": "This scene plays unchanged. Native V2 presets open as editable graphs." |
| 3 | Perform workspace is on | Perform panel ([below](#perform-workspace)) |
| 4 | Inside a group, with nothing focused or a boundary socket selected | "<group name> · interface" ([below](#working-inside-a-group)) |
| 5 | Nothing selected | Preset panel |
| 6 | A wired input socket is selected (not frame, audio or colour) | Driver view |
| 7 | A node is focused | Node inspector |

In Perform the pane always shows the Perform panel, so you cannot inspect a node there. Switch to Compose to inspect it.

### Field widgets

| Value | Widget |
|---|---|
| A list of options | Select |
| Boolean | Checkbox |
| Number, or no stored value | Number field. "auto" means no value is stored and the pass uses its own fallback. |
| Text, or a list of numbers | Text field (lists as comma-separated numbers) |
| A signal setting whose value is a list containing objects | JSON text area with **Apply**. No built-in signal node has such a setting by default. |

- A text or number field commits when it loses focus or you press Enter, not while you type. A select commits as soon as you choose an option, and a checkbox as soon as you toggle it. Each commit is one undo step.
- An empty or non-numeric number is refused: "Enter a finite number." A bad list gives "Vector values must be numbers." In the JSON text area, text that is not JSON shows the browser's parse error, and JSON that is not an array gives "Enter an array of points."
- A control lane (the recorded take of a MIDI / OSC control node) is never shown as editable JSON. It is stored as an object, not a list, and it is left out of both the node body and Signal settings. It appears only as the status "<n> points · <mode>" in the [Control panel](#control-panel).
- Once a parameter has a value, it cannot be set back to "auto" in the UI.
- When a value is stored under an older alias key, a note reads "<label> is stored via <alias>; edits preserve that key."
- Parameter ranges are not enforced by the editor. Each pass clamps values itself. See [Node reference](node-reference.md).

### Preset panel (nothing selected)

Header: the graph name and "Graph · one output picture".

| Group | Contents |
|---|---|
| Preset | **Name** (text; becomes the file name), **Seed** (number; stored as a 32-bit unsigned integer), buttons **Save graph…**, **Copy URL**, **Open…** |
| Compile | "The graph compiles to the shared engine." or the list of compile errors |

Changing the seed changes every seeded decision in the graph. Name and Seed edits are undoable.

### Node inspector

Header: the node title and "<kind> · <id>". The groups shown depend on the kind.

| Group | Shown for | Contents |
|---|---|---|
| Node | Every non-pass node | **Label** (editable; never affects seeds) and **Seed identity** (the id, read-only) |
| Parameters | Pass nodes | Every parameter socket. Parameters with no stored value and no wire are folded into "+ N defaults". |
| Inputs | Other nodes with inputs | Every input socket except frame and audio |
| Composite | Pass nodes (from their Mix) and Mix nodes | **Blend** (replace, add, max, min, 50/50, subtract, multiply, xor, adjustable, alpha), **Opacity**. For a pass also **Colour** (palette slot bg, primary, secondary, accent) and **Resolution** (resolution scale). With blend adjustable, also **Amount · params.mix**, which writes the pass's `mix` parameter. |
| Gate | Pass nodes whose Mix factor comes from a Gate, and Gate nodes | **Pulse** (division: 1/64, 1/32, 1/16, 1/8, beat, half, bar, 2bar, 4bar, 1/8T, 1/16T, 1/4quint, 1/8dot), **Euclid k / n**, **Probability**, **Offset steps**, **A · H · R (beats)**, **Lands on** (start, peak, end), and an envelope curve |
| Signal settings | Signal nodes | Every setting except the lane and steps, with selects where the setting has fixed options, plus an **Evaluation** class chip |
| Control panel | MIDI / OSC control nodes | See [Perform workspace](#perform-workspace) |
| Step panel | Step lane nodes | See [Perform workspace](#perform-workspace) |
| Group · declared interface | Group instances | See [Working inside a group](#working-inside-a-group) |
| bg / primary / secondary / accent | Palette | **l**, **c**, **h** and **intensity** for each slot (OKLCH lightness, chroma, hue, and brightness where values above 1 give HDR headroom). The ramp is not editable. |
| Photosensitivity | Output | **Flash mode** (limit, strict, off) and the note "Flash limiting reduces large flashes. It cannot guarantee a safe picture. Stop watching if you feel unwell. Projector protection stays on." The mode is an engine setting, not part of the graph. |
| AVS bytes | AVS preset | "The raw bytes are authoritative. Enter the ordered stack to inspect or edit individual records." **Bytes**, **Records**, and buttons **Enter stack**, **Save .avs**, **Add to My AVS** |
| Repair stored bytes | AVS preset whose bytes do not decode | A base64 text area with **Apply bytes** (undoable) and **Back to graph** |
| Compiled | Any node on a native graph | "Pass i: <kind> · <layer ids>" for each render pass that includes it, and a fixed "GPU time — ms" |
| Compile errors | When the graph does not compile | The errors for this node and the whole-graph errors |
| Node identity | Pass nodes (folded) | **Label**, **Seed identity**, **Family** |

A wired input in Parameters or Inputs shows a "drv" row naming its source, followed by the editable base value. The wire overrides the base value every frame, so editing the base has no visible effect until the wire is cut.

The Opacity field in Composite writes the Mix's stored opacity. The Mix's own Gate input value is ignored by the compiler; only a wire into it matters. See [Node reference](node-reference.md).

### Driver view

Select a wired input socket (click it, or focus it in socket mode) to see how it is driven. The header reads "<node> · <socket label>" and "input socket <name> · driven".

| Group | Contents |
|---|---|
| Driver | The upstream chain as chips (click one to select that node); **Now** (the current driven value); **Base value** (editable); **Range** (toMin … toMax of the nearest Map Range in the chain, when there is one). Note: "The base value stays in the graph. Signals drive the live picture; cutting this wire restores the base value." |
| Last four bars | A trace of the last 16 beats with a dashed base line. Caption "Play to observe this socket" or "Observed four bars · lo … hi · base b". The trace clears when the playhead moves backwards. |
| Evaluation | **When** "Every frame · before stack update"; **Writes** "<node> · <socket>"; **Seek** class chip (live, lane, map or pure: the least reproducible class in the chain); **Projector** "Same compiled drive". A live chain adds "Live input is a performance. Record a control lane for reproducible playback." |

"Last four bars" always means 16 beats, whatever the song's meter. See [Signals and modulation](signals-and-modulation.md).

Source: `src/studio-next/index.ts:99-112, 235, 265, 311-358, 394`; `src/graph/signals.ts:318`.

---

## Compile status and errors

Every edit recompiles the graph. A graph that cannot be expressed is refused; nothing renders approximately.

When the graph does not compile:

- the editor header chip reads "N error(s) · last good plan still playing", and the engine keeps playing the last graph that compiled;
- each offending node gets a red outline and its messages below the body;
- wires into a socket with an error are dashed red;
- Properties lists the errors in "Compile errors", and the Preset panel lists all of them.

Example messages:

- "Nothing reaches Output: add an Output node."
- "A preset has one Output. Remove the extra one."
- "This Mix has nothing under it. Link A from the previous Mix (or Black)."
- "This Mix has no layer: link a source or effect into B."
- "A layer composites once. Duplicate the node (Shift+D) to use it twice."
- "An input takes one wire."
- "Signal loop through <node>. Signals cannot feed themselves."
- "Post has no effect on AVS presets yet. Remove it."

Compile **warnings** (an unused node "doesn't reach Output", or a shared `mix` key) are never displayed.

Other notices appear as a toast near the bottom of the window. A toast hides after 5 seconds, and a new one replaces the last. One example: "The engine could not load this graph. The previous picture stays available."

The full list of messages and fixes is in [Troubleshooting](troubleshooting.md).

Source: `src/graph/compile.ts:97-373`; `src/studio-next/index.ts:79, 118-125, 213-215, 253, 282, 352`.

---

## Transport and audio input

The transport bar runs along the bottom of the window.

### Seek bar and song map

- The seek bar spans the full width. Dragging it seeks, but only once the track length is known.
- Above it, the **song map label** shows the analysis of the loaded track:
  - "Song map · <status> · <origin>", where status is cache-lookup, scanning, live, complete or error, and origin is cache, scan or live;
  - "· provisional" while scanning;
  - "· cache unavailable" when the cache server is unreachable;
  - "· <section role>" for the section under the playhead.

  The label is empty while nothing is loaded. Its tooltip is the scanner's message.
- Coloured stripes on the seek bar mark the song map sections: intro and outro grey, groove teal, break and build amber, drop red, breakdown blue. The stripes have tooltips in the code, but they cannot be hovered.

### Buttons and readouts

| Group | Control | Behaviour |
|---|---|---|
| Play | **Open audio** | Opens a file picker for an audio file |
| | **Play** / **Pause** | Toggles playback (also Space) |
| | **◀ bar** / **bar ▶** | Skips one bar back or forward (also ← / → outside the canvas and library). With a song map, it jumps to exact bar starts. |
| Cue | **LIVE** | The name of the graph being edited (or of the legacy scene). Inside a group it shows the group's name, not the preset's. It also shows the edited graph's name while a failed compile keeps the last good plan playing. |
| | **CUE** | The cued entry, or "—" |
| | **Go** | Loads the cued entry (also G) |
| | **Auto** | Automatic switching (also P outside the canvas) |
| Tempo | "<bpm> BPM" | The current tempo |
| | "locked" / "listening" | "locked" when a song map covers the playhead or the tempo tracker has locked |
| | Beat dots | One dot per beat in the bar (from the song map, else 4). The first dot marks the downbeat; dots light up to the current beat. |
| | "bar N.B" | Bar and beat |
| Output | **Flash <mode>** | Menu: Flash limit, Flash strict, Flash off. Shows " · unavailable" when the flash limiter cannot run. |
| | **GPU exact** / **GPU 120** | Switches the GPU mode used for AVS presets. Switching restarts the AVS renderer and reloads the AVS preset. It does not affect native graphs. |
| | **Projector** | Opens the projector window (also O). It receives the same driven picture. Flash protection is always on in the projector. |
| | **Render…** | Opens the offline render workbench (also R). It renders AVS presets only. |
| Clock | "m:ss / m:ss" | Position and length |

Flash mode and GPU mode are saved in the browser (`aaavs.flashMode`, `aaavs.gpuLane`) and shared with the legacy Studio.

### Audio input

| Source | How |
|---|---|
| An audio file | **Open audio**, or drop any file that is not `.avs` or `.json` onto the window |
| A test click at 128 BPM | Press T |

- A loaded file starts playing from the beginning at once.
- After loading, the song map scan starts. Tracks longer than 15 minutes are not scanned; live onset signals still work.
- Play, Pause and the bar skips do nothing until audio or the test click is loaded.
- There is no microphone or line-in input in Node Studio.

How tempo, beats and the song map feed the signal nodes is explained in [Signals and modulation](signals-and-modulation.md).

### LIVE, CUE, Go and Auto

- **Cue** an entry with Shift+click or Shift+Enter in the library. It appears in the CUE slot.
- **Go** (button or G) loads the cued entry and empties the slot.
- **Auto** (button or P outside the canvas) acts once per new bar while playing:
  - if an entry is cued, it loads it;
  - otherwise, every eighth bar (when the bar counter reaches 9, 17, 25 …) it loads the next entry of the current library list.
- `,` and `.` load the previous and next entry of the current library list.

All of these replace the open graph without asking. See [Loading an entry](#loading-an-entry).

Source: `src/studio-next/index.ts:408-427`; `src/studio-next/model.ts:206-210`; `src/main.ts:2810-2838`; `src/audio.ts:126, 268-278`.

---

## Perform workspace

Click **Perform** in the top header, press I (also while the canvas has focus), or press S outside the canvas.

- The picture grows to 55% of the window height.
- On the canvas, nodes that are not signal nodes and have no driven input are drawn collapsed. Unwired parameter sockets are hidden.
- Properties shows the Perform panel, titled "Perform" with the subtitle "Live controls · recorded lanes · step patterns".

| Part of the Perform panel | Contents |
|---|---|
| Controls · MIDI / OSC | **MIDI** status (idle, unsupported, insecure, requesting, denied, ready), **OSC** status (idle, connecting, open, closed, disabled), buttons **Enable MIDI**, **+ Control**, **+ Step lane**, and the status message |
| One panel per MIDI / OSC control node | See below |
| One panel per Step lane node | See below |

With no control or step nodes: "Add a Control node to learn MIDI/OSC, or a Step lane to author a repeating pattern. Connect its output to a live parameter."

**Enable MIDI** asks the browser for Web MIDI permission. OSC connects on its own through the server's `/osc` bridge, unless the page is served over https.

### Control panel

| Control | Behaviour |
|---|---|
| **Live** | The current controller value |
| **Binding** | The controller key, for example `midi:cc:1:1` (editable) |
| **Learn** / **Learning…** | Binds the next MIDI or OSC event. A note release does not bind. The binding is an undoable edit. |
| **Arm record** / **Stop recording** | Records each incoming event on the binding as a point at the track's media time. Stop commits the whole take as one undo step. Notice: "Recording <name> at media time. Stop commits one undo step." |
| **Playback** | Plays back the recorded take |
| **Live** (button) | Uses the live controller value |
| **Clear take** | Empties the recorded lane |
| Status line | "<n> points · <mode>" plus " · armed" while recording |

Any other edit, save, load or the T key also stops a recording. A take holds at most 32768 points. At the limit the recording stops with "Recording is full (32768 points). Stop and save this lane."

### Step panel

A grid of 16 step buttons (two rows of eight) and an **Amount** field. The current step is highlighted while playing. Note: "Sixteen steps per mapped bar. Gate and Amount outputs follow musical time, including seeks." Each toggle is undoable.

### Keys

- **I** switches to Perform and focuses the controls, also when the canvas has focus (the canvas does not use I). If a control node is focused, it also starts Learn on it.
- **S** (outside the canvas) switches to Perform and focuses the first step grid. In the canvas, S solos the focused pass.

Details of control and step signals are in [Signals and modulation](signals-and-modulation.md).

Source: `src/studio-next/index.ts:315-322, 482-491`.

---

## Working inside a group

A group instance is one node that stands for a saved subgraph. This section covers the editor controls; [Groups and the AVS node](groups-and-avs.md) covers the rules.

| Task | How |
|---|---|
| Make a group from the selection | Ctrl+G, Node › Group selected, or the Groups tab's **Group selected**. The new group is named "Group". |
| Ungroup one level | Alt+G, Node › Ungroup, or **Ungroup** in Properties |
| Enter a group | Enter on the focused instance, **Enter group** on the node, or **Enter group** in Properties |
| Leave a group | Alt+↑, or the **Alt+↑ back** header button |
| Declare a socket on the group's interface | Select an inner socket and press Ctrl+E (or Node › Expose socket). With no socket selected, a menu lists the focused node's "Input · …" and "Output · …" sockets. |
| Bind a declared port | Drag from a port on "Group input" to an inner input, or from an inner output to a port on "Group output" |
| Unbind | Alt+drag the wire, or Ctrl+drag across it |

- Groups nest up to 16 levels deep. You cannot enter a group whose definition is already open further up.
- Inside a group the canvas adds two cards: **Group input** on the left (each declared input is an output socket on it) and **Group output** on the right. Each card notes "Declared ports · Ctrl+E exposes a socket". They are drawn only while you are inside and are not saved as nodes.
- Outside a group, Ctrl+E shows "Enter a group, then select a socket to declare its interface."
- Clicking a boundary card shows the group interface in Properties.
- Refused group actions (for example "Select nodes to make a group." or a type mismatch when binding) do nothing and show no message.

### The interface panel

"Group · declared interface" shows:

- **Name** (editable; renames the definition) and **Version** (read-only);
- the note "This preset embeds its definition. Library changes apply only when you choose Update from library.";
- one group per port, "In · <label> · <type>" or "Out · <label> · <type>", with **Label**, **Socket id**, **Default** (inputs), **Write** ("Live" for a drivable port, "Structural" otherwise), the targets, or the **Source** ("Unconnected" when unbound). Label and Default are editable, and **Remove declaration** is available, only while you are inside that group. A port named `division` gets a select of divisions.
- actions: **Save to Groups**, **Export group…**, and for an instance **Enter group** and **Ungroup**. **Update from library** appears when a saved copy exists.

**Save to Groups** stores the definition in this browser. Notice: "Saved <name> · version <v>. Existing presets keep their embedded copy."

- The first save of a group keeps its current version (usually 1), so the notice reads "version 1" for a new group. The open graph does not change, so no undo step is recorded.
- Each later save of the same group id sets the version to the saved copy's version + 1. That change in the open graph is one undoable step ("update group definition"); the saved library copy is not undoable.

Source: `src/studio-next/index.ts:51-62, 284-285, 336`; `src/studio-next/model.ts:245-250, 272-277, 338-341`.

---

## Working inside an AVS stack

An AVS preset node holds one classic AVS preset as its own bytes. This section covers the editor controls; [Groups and the AVS node](groups-and-avs.md) covers the format and its limits.

### Entering and leaving

- Enter: **Enter ordered stack** on the node, **Enter stack** in Properties, or Enter on the focused AVS node. The picture shrinks to 158 px and the first record is selected.
- Leave: Alt+↑, the **Alt+↑ back** button, or **Back to graph**.

### What the canvas shows

- A "Preset input" card (Audio, Beat; "One ordered executor. Its bytes remain authoritative.").
- The root card "<name>" with "AVS 0.<version> · ordered stack", "Audio · 576-sample L/R" and Beat.
- One card per record, in order, indented 24 px per nesting level and joined by frame wires. Effect Lists draw a box around their children and show "in <blend> · out <blend> · clear · off".
- Record cards show their typed fields, or code previews (init, frame, beat, point, expression; up to 150 characters), or Comment text, then "<summary> · <payload> B".
- Buffer Save arcs ("buffer N · save / restore" or "saved later · restored next frame") and Set Render Mode brackets ("line state: <blend> · <w> px (later siblings)").
- A "Preset output" card ("The parent graph sees one AVS preset node.").
- If the bytes do not decode: "This AVS node could not be decoded. / The last good picture keeps playing. / Alt+↑ returns to the graph; repair the node bytes in properties."

### Working with records

| Task | How |
|---|---|
| Select a record | Click it, or ↑ / ↓ / Home / End |
| Move a record later | Alt+↓, drag it onto a later sibling, or **↓ later** in Properties |
| Move a record earlier | Drag it onto an earlier sibling, or **↑ earlier** in Properties |
| Power / mute / solo a record | P / M / S, the buttons on the card, or the buttons in Properties |
| Frame the stack | F |

- Records only move within their own Effect List. A drag across lists gives "Reorder records within their own Effect List."
- Each reorder is one undo step.
- Records cannot be added. The add-node search gives "AVS is an ordered byte stack. Reorder its existing records; effect encoders are planned for phase 3."
- Power, mute and solo are session-only. They are not saved in the bytes and not in undo.

### Record inspector

Header: "<path> <renderer>" and "<n> B payload · stable record <id>".

| Group | Contents |
|---|---|
| Source | Typed fields marked ⟳ (Blur, Buffer Save and Set Render Mode fields). Note: "These fields reload the preset and restart its feedback. AVS field drivers are reserved for phase 3." For an Effect List: **Enabled in bytes** (editable, saved, undoable), and read-only Input blend, Output blend, Clear, Beat render, and "List EEL". For code effects: read-only settings and "Code · decoded view". For a Comment: its text. |
| Session | "Power, mute and solo stay outside the saved bytes and graph undo." Buttons P, M, S, **↑ earlier**, **↓ later** |
| Bytes | "Only this record is re-encoded. Other payload bytes are preserved." **Round trip** "exact" (a fixed label), **Effect id**, a raw hex text area with **Apply hex**, and **Save .avs** |

**Apply hex** needs an even number of hexadecimal digits ("Raw hex needs pairs of hexadecimal digits."). Every byte edit reloads the AVS preset and restarts its feedback.

Source: `src/studio-next/index.ts:360-406`.

---

## Saving, loading, exporting and sharing

The graph lives only in memory. It persists only in files you download and in URLs you copy. There is no autosave, no "new graph" command and no in-browser library for native graphs.

### Actions

| Action | How | Result |
|---|---|---|
| **Save graph** | Ctrl+S, Node › Save graph…, Preset panel | Downloads `<graph name>.aaavs.json`: the whole document as pretty, canonical Graph v1 JSON, including group definitions and the root view. A legacy scene downloads its preset JSON instead (reopening it gives an editable graph). |
| **Open** | Ctrl+O, Open… (library tool row, Node menu, Preset panel) | Opens a `.json`, `.aaavs.json` or `.avs` file |
| **Drop a file** | Drop onto the window | `.avs` and `.json` files open as documents; any other file loads as audio |
| **Copy URL** | Node › Copy URL, Preset panel | Copies the page address with `#g1.<data>`, the whole document encoded in the hash. Notices: "Graph URL copied." or "Clipboard unavailable. Save the graph file instead." The address bar itself does not change. |
| **Save .avs** | AVS node or record Properties | Downloads `<graph name>.avs` |
| **Add to My AVS** | AVS node Properties | Stores the bytes in this browser under the graph name. Notice: "Saved to My AVS." |
| **My AVS bank** | Library › My AVS… | Import or export all My AVS presets as one JSON file |
| **Group export / import** | Group interface panel, Groups tab | `<name>.aaavs-group.json` files |

Save, Copy URL and opening a file stop any control recording first.

### What Open accepts

| File | Treated as |
|---|---|
| Name ends in `.avs` | An AVS preset. It opens as one AVS node wired to Output, named after the file. |
| JSON with a `nodes` array | A graph |
| Any other JSON | A layer-stack preset, converted to a graph |

Opening resets undo history and session state much like [loading an entry](#loading-an-entry), but it selects nothing, so Properties shows the Preset panel. A `.aaavs-group.json` file opened this way fails; use **Import group…** on the Groups tab.

The editor parses the file as JSON before the graph parser sees it. A file that is not valid JSON therefore shows the browser's own parse error as the notice (for example "Unexpected token … is not valid JSON"), never the graph parser's "Graph is not valid JSON: …", which only appears for a `#g1.` hash or a VJ Bank graph file. A JSON file with a `nodes` array can still give graph parser errors such as "Graph version 2 is not supported (this build reads 1)."

The file format and the URL hash are described in [Graph format](graph-format.md). URLs are not compressed; a large bank graph gives a very long URL.

### What the browser remembers

| Store | Key | Holds |
|---|---|---|
| localStorage | `aaavs-node-studio-groups-v1` | Saved groups |
| localStorage | `aaavs-node-studio-favourites` | Favourites |
| localStorage | `aaavs-node-studio-recents` | Last 30 loaded entries (not shown) |
| localStorage | `aaavs.flashMode` | Flash mode (shared with the legacy Studio) |
| localStorage | `aaavs.gpuLane` | AVS GPU mode (shared) |
| localStorage | AVS display settings | U / V / F settings (shared) |
| IndexedDB | `aaavs-personal-preset-bank` | My AVS presets |

Source: `src/studio-next/index.ts:52, 73-77, 448-450, 496-497`; `src/studio-next/native-bank.ts:38`; `src/graph/schema.ts:97-134`; `src/graph/hash.ts:12-47`.

---

## Undo and redo

| Command | Keys | Menu |
|---|---|---|
| Undo | Ctrl+Z | Node › Undo |
| Redo | Ctrl+Shift+Z or Ctrl+Y | Node › Redo |

- One history covers the whole document, including edits made inside groups and inside AVS stacks.
- Each step stores the document before and after the change. Edits that change nothing are not recorded.
- The history holds 64 steps; older steps are dropped.
- Drags (moving nodes, moving a reroute) and control recordings are single steps. Undo during an unfinished drag cancels it.
- Undo and redo keep your current pan and zoom.
- Undo is refused on a legacy scene: "Legacy scenes are play only. Choose a V2 preset to edit nodes."
- History is **cleared** whenever you load an entry, open a file or open a hash graph.
- Ctrl+Z inside a standard value field, or in the AVS raw-hex and repair-bytes text areas, undoes the graph, not the text you typed. In the signal JSON text area (with **Apply**), Ctrl+Z never reaches the editor and undoes the typed text instead.

| In history | Not in history |
|---|---|
| Nodes, wires, reroutes, comment frames | Pan and zoom |
| Parameter and setting values, labels | Selection |
| Layer power (P), collapse | Session mute and solo (M, S) |
| Groups, interfaces, Save to Groups version change | AVS record power, mute and solo |
| AVS byte edits and reorders | "+ N more (defaults)" and Ctrl+H |
| Step patterns, control bindings and recorded takes | Favourites, recents, the saved group library |
| Preset name and seed | Flash mode, GPU mode, AVS display settings |
| | Number-key live tweaks (1–9, K, [, ]) |

Source: `src/studio-next/model.ts:33-55, 259-286, 405-435`; `src/studio-next/index.ts:81, 111, 235, 394, 405, 478`.

---

## Keyboard and mouse reference

For key chords, Ctrl means Ctrl on Windows and Linux and ⌘ on macOS. Mouse gestures are different: Ctrl+click, Ctrl+drag, Ctrl+Shift+click and Ctrl+Shift+drag test the Ctrl key only, so ⌘ does not trigger them on macOS. Keys are listed by where focus is. The canvas handles its keys first; keys it does not use fall through to the global keys.

### Anywhere, including text fields

| Keys | Action |
|---|---|
| F6 / Shift+F6 | Focus the next / previous region: library, picture, canvas, properties, transport |
| Escape | Close a popup (focus returns to the canvas), else leave socket mode, else close the help dialog |
| Ctrl+Z | Undo |
| Ctrl+Shift+Z, Ctrl+Y | Redo |
| Ctrl+S | Save graph |
| Ctrl+O | Open a file |

The signal JSON text area is an exception: it passes only F6 and Escape. See [Text fields and splitters](#text-fields-and-splitters).

### Outside text fields

| Keys | Where | Action |
|---|---|---|
| Ctrl+Space | Anywhere | Maximise or restore the picture |
| Ctrl+E | Canvas or properties | Expose socket (declare it on the group interface) |

### Canvas

| Keys | Action |
|---|---|
| Shift+A, Tab | Add-node search at the pointer |
| Arrow keys | Focus the nearest node in that direction. In socket mode: ↑ previous socket, other arrows next socket |
| Alt+arrow keys | Nudge the selection 20 units |
| Enter | Enter an AVS stack or group; on another node, enter socket mode; in socket mode, focus the row's field |
| Alt+↑ | Leave the group or AVS stack |
| H | Collapse or expand the selection |
| Ctrl+H | Show or hide defaulted sockets on the selection |
| M / S / P | Mute / solo / power the focused pass |
| X, Delete | Delete the selection |
| Ctrl+X | Delete and reconnect |
| Ctrl+C / Ctrl+V | Copy / paste at the pointer |
| Shift+D | Duplicate the selection |
| Ctrl+J | Comment frame around the selection |
| Ctrl+L | Select linked |
| Ctrl+G | Group the selection |
| Alt+G | Ungroup |
| F | Frame the selection |
| Home | Frame all |

Ctrl+Alt chords pass through to the browser.

### Canvas inside an AVS stack

| Keys | Action |
|---|---|
| ↑ / ↓ / Home / End | Select the previous / next / first / last record |
| Alt+↓ | Move the selected record later |
| Alt+↑ | Leave the stack |
| P / M / S | Power / mute / solo the selected record |
| F | Frame the stack |

Other canvas keys still act on the AVS node itself; see [Known gaps and quirks](#known-gaps-and-quirks).

### Global keys

These work outside text fields with no Ctrl, Alt or ⌘ held. They also work in the canvas unless the canvas uses the same key.

| Key | Action | Note |
|---|---|---|
| Space | Play / pause | Not when a button has focus (the button keeps Space) |
| ← / → | Skip one bar back / forward | Not in the canvas or library |
| G | Go (load the cued entry) | |
| P | Auto on / off | In the canvas, P is power |
| `,` / `.` | Previous / next entry of the current list | |
| `/` | Focus the library search | |
| `` ` `` | Maximise or restore the picture | |
| L / N | Hide or show the library / properties | |
| ? or F1 | Help dialog | |
| O | Projector | |
| R | Render workbench | |
| T | Test click at 128 BPM | Stops a control recording |
| I | Perform, focus controls (starts Learn on a focused control node) | |
| S | Perform, focus the step grid | In the canvas, S is solo |
| D | Debug overlay | Shift+D in the canvas duplicates |
| U / V / F | AVS upscale / raster / frame lock | In the canvas, F frames the selection |
| 1–9, K, [, ] | Engine live tweaks: kaleidoscope segments (1 = bypass), kaleidoscope mix, feedback trail −/+ 0.15 beats | Not graph edits; see [Known gaps and quirks](#known-gaps-and-quirks) |

There are no keys for select all, zoom to 100%, or deleting a reroute.

### Library list

| Keys | Action |
|---|---|
| ↑ / ↓, Home / End | Move between rows |
| Enter / Shift+Enter | Load / cue the preset |
| `*` | Toggle favourite |
| Escape | Clear the search |

### Add-node search popup

| Keys | Action |
|---|---|
| Typing | Filter |
| ↑ / ↓ | Move the highlight |
| Enter | Add the highlighted node |
| Escape | Close |

### Text fields and splitters

- The standard value fields on nodes and in Properties (selects, checkboxes, number and text fields) pass only F6, Escape and Ctrl+S / O / Z / Y on to the editor. All other keys type into the field.
- The signal JSON text area (with **Apply**) passes only F6 and Escape. Ctrl+Z, Ctrl+S and Ctrl+O there act on the text area itself and never reach the editor.
- The AVS raw-hex text area (record inspector) and the repair-bytes text area have no key filter. Besides F6, Escape and Ctrl+S / O / Z / Y, Ctrl+Space (maximise picture) and Ctrl+E (expose socket) also reach the editor from there. Other keys type into the text area.
- A focused splitter takes the arrow keys and changes the size by 20 px (minimum 120 px, no maximum).

### Mouse

| Gesture | Where | Action |
|---|---|---|
| Click | Node | Select (or focus within a multi-selection) |
| Shift+click | Node | Toggle selection |
| Ctrl+click | Node | Remove from selection |
| Ctrl+Shift+click | Pass, Mix or Black | Chain preview |
| Drag header | Node | Move the selection; release near a wire to insert |
| Alt on release | Node drag | Move without inserting |
| Drag | Socket | Connect; release on empty canvas to add a connected node |
| Alt+drag | Wired input socket | Detach and re-route the wire |
| Click | Socket | Select the socket (a wired input opens the Driver view) |
| Shift+click | Wire | Add a reroute point |
| Drag | Reroute dot | Move it |
| Ctrl+drag | Canvas | Cut wires |
| Drag | Empty canvas | Box select |
| Shift+drag / Ctrl+Shift+drag | Empty canvas | Add / subtract by box |
| Click | Empty canvas | Clear the selection |
| Right-click | Empty canvas | Add-node search |
| Middle-drag | Canvas | Pan |
| Wheel / Ctrl+wheel | Canvas | Zoom at the pointer |
| Horizontal scroll | Canvas | Pan |
| Click | Minimap | Centre the view there |
| Drag | Splitter | Resize panes |
| Drop a file | Window | Open `.avs` / `.json`, or load audio |

### The help dialog

The ? dialog lists these 26 rows. They summarise the tables above. One row differs from the build: the dialog says "Shift+drag wire" adds a reroute, but the build adds one on Shift+click.

| Keys | Help text |
|---|---|
| Space | Play / pause (buttons keep their Space action) |
| ← / → | Skip one bar outside canvas and library |
| G · P · , / . | Go cue · Auto · previous / next preset |
| / · L / N | Library search · toggle library / properties |
| F6 / Shift+F6 | Library → picture → canvas → properties → transport |
| ` / Ctrl+Space | Maximise picture |
| Ctrl+S / Ctrl+O | Save / open graph or AVS |
| Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y | Whole graph undo / redo |
| Shift+A / Tab | Add node search in canvas |
| MMB drag / wheel | Pan / zoom at pointer |
| drag empty / Shift+drag empty | Box select / add to selection |
| Ctrl+drag / Ctrl+Shift+drag | Cut wires / subtract box selection |
| socket drag / Alt+socket drag | Connect / detach wire |
| node drag onto wire / Alt+drag | Insert layer in chain / move without insertion |
| Shift+drag wire | Add reroute |
| arrows / Alt+arrows | Nearest node / nudge one grid step |
| Enter / Escape / Alt+↑ | Enter sockets or AVS stack / leave sockets / leave stack |
| H / Ctrl+H · M/S/P | Collapse / defaults · mute / solo / power |
| X / Delete / Ctrl+X | Delete / delete and reconnect |
| Ctrl+C / Ctrl+V / Shift+D | Copy / paste / duplicate selected |
| Ctrl+J · F / Home · Ctrl+L | Comment frame · frame selected / all · select linked |
| Ctrl+Shift+click | Preview native chain to this node |
| O / R / T · D/I/S/U/V/F | Projector / render / test · picture and performance controls |
| Ctrl+G / Alt+G / Ctrl+E | Group selected / ungroup / declare group socket |
| Enter / Alt+↑ in a group | Enter / leave its definition |
| I / S outside canvas | Perform controls / step patterns |

Source: `src/studio-next/index.ts:111, 451, 453-492, 494`; `src/main.ts:2855-2866`.

---

## Known gaps and quirks

These come from reading the code. Items marked "observed in code" were not checked in a running browser.

### Missing features

- No "new graph" command, no autosave and no unsaved-changes prompt.
- No in-browser library for native graphs; only files and URLs keep them.
- Comment frames cannot be moved, renamed, recoloured or deleted. Reroute points cannot be deleted.
- A parameter cannot be reset to "auto" once it has a value.
- Records cannot be added to an AVS stack. Decoded AVS code is read-only, and AVS fields cannot be driven by signals.
- No node frame previews and no per-node GPU timing. The "previews off" and "snap" chips, "— ms", "GPU time — ms" and "Round trip exact" are fixed labels.
- The Render workbench cannot render node graphs.
- No touch gestures. A trackpad's vertical scroll zooms.

### Silent results

- Compile warnings (unused nodes, a shared `mix` key) are never shown.
- Refused connections, refused inserts and refused group actions do nothing and show no message.
- AVS catalogue errors are not shown.

### Likely defects (observed in code)

1. Inside an AVS stack, Alt+↑ always leaves the stack, so the keyboard can only move a record later (Alt+↓). Use **↑ earlier** in Properties or drag to move a record earlier.
2. Inside an AVS stack, the AVS node itself stays selected. X or Delete deletes the whole AVS node, Ctrl+X deletes and reconnects it, Shift+D duplicates it, and H collapses it. Undo restores it.
3. A chain preview can outlive its label. An edit that does not change the compiled graph (for example moving a node) clears "chain preview" and the Exit button, but the picture keeps showing the preview. Exit before editing, or make a real change.
4. Ctrl+E pressed while an inline field has focus does not reach the editor.
5. The number keys 1–9, K, [ and ] patch the running engine, not the graph. On a native graph the engine restores the compiled values on the next frame, so they have no lasting effect. Edit the pass's parameters instead.
6. The picture splitter has no visible effect in Perform, inside an AVS stack, or in windows under 780 px tall, because those sizes use CSS `!important`. A separate rule that would shrink the picture to 250 px while a signal node is selected never applies, because the page's inline height wins.
7. The song map section stripes have tooltips that cannot appear.
8. Opening `/studio-next` with a Player hand-off query (`?audio=…`) removes the query and the `#g1.` hash before the editor reads it, so the graph in the hash is most likely lost.

Signal-specific quirks, such as a Gate meter that can disagree with its layer when probability is below 1, are in [Signals and modulation](signals-and-modulation.md).

Source: `src/studio-next/index.ts:111, 217, 273, 351, 405, 445, 482-484`; `src/studio-next/style.css:436, 506-510, 531`; `src/main.ts:236-237, 2148-2172, 2855-2866`; `src/graph/drive.ts:125-139`.

---

## Design and build differences

The original design plan is not part of this repository. The build differs from it as follows.

| Area | Design | Build |
|---|---|---|
| Header | Breadcrumb bank › palette › preset › group | "AAAVS Studio", then the breadcrumb `<lane> › <name>` |
| Picture overlay | "name · N layers · N passes · BPM" | "name · native WebGPU" or "· AVS" |
| Library | Tabs Presets, Groups, Nodes; recents; flash ⚠ badges | Adds a VJ Bank tab; recents recorded but not shown; no flash badges |
| Perform | Library, Controls and the step grid | A Properties panel with control and step panels; the legacy input panel and step grid are not used |
| Render | A workspace | A button that opens the offline AVS render workbench |
| Node previews, GPU time | Available (previews off by default) | Not built; fixed placeholder chips |
| Ctrl+H | Hide unused sockets | Show or hide defaulted parameter sockets, session only |
| Trackpad | Two-finger scroll pans, pinch zooms | Vertical scroll zooms; horizontal scroll pans |
| Refused links | The message is shown | Silent; only compile errors show |
| Node chips and titles | Pass chips show sharing and history pairs; Gate titled Accent/Sustain by anchor | "pass i · kind"; Gate titled Pulse/Sustain by hold length |
| Help | `?` help per region | One dialog |
| I and S keys | Unchanged legacy keys | Switch to Perform |
| Reroute | Shift+drag on a link | Shift+click on a wire |
| Output node | Has a flash-mode field | Flash mode is an engine setting shown in Output's Properties; not saved |
| Mix amount | An `amount` socket for the adjustable blend | A Properties field "Amount · params.mix" |
| AVS | Per-effect encoders, exposed AVS fields, Revert | Not built; only reorder, list enable, three typed records and raw hex |
| .avs import | Group input → AVS node → Output | AVS node → Output |
| Sharing | Plain stacks can still copy the old preset hash | Copy URL always writes `#g1.`; the old form is only read |
| Undo | Covers AVS edits; AVS power/mute/solo outside history | As designed |
| Routes | `/studio-legacy` for the legacy Studio; `/studio` switches after a live visual review | As designed; `/studio` is still the legacy Studio |
