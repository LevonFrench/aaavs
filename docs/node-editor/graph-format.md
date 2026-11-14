# The graph file format

This page describes the file that Node Studio saves and loads. It covers every field, the exact canonical form, versions and
imports, validation and its messages, URL hashes and seeds, how a graph becomes something the engine plays, determinism, and
limits.

It is written for two readers:

- **Musicians and VJs** who want to read, compare, share or carefully hand-edit a saved graph.
- **Developers** who write tools that produce or consume graphs, or who extend the node catalogue.

Everything here describes the code as built in this repository. Source references are relative paths with line numbers, for
example `src/graph/schema.ts:134`. Where the design documents say something different, the difference is listed only in
[section 18](#18-design-and-build-differences).

Other pages in this guide: [README](README.md) · [Editor guide](editor-guide.md) · [Node reference](node-reference.md) ·
[Signals and modulation](signals-and-modulation.md) · [Groups and AVS](groups-and-avs.md) · [Cookbook](cookbook.md) ·
[Troubleshooting](troubleshooting.md)

## Contents

1. [At a glance](#1-at-a-glance)
2. [Where graph files come from](#2-where-graph-files-come-from)
3. [A minimal graph](#3-a-minimal-graph)
4. [Top-level fields](#4-top-level-fields)
5. [Nodes](#5-nodes)
6. [Links (wires)](#6-links-wires)
7. [Comment frames](#7-comment-frames)
8. [Group definitions and instances](#8-group-definitions-and-instances)
9. [`view` and `meta`](#9-view-and-meta)
10. [Annotated example](#10-annotated-example)
11. [Canonical form](#11-canonical-form)
12. [Versions and migrations](#12-versions-and-migrations)
13. [Validation and error messages](#13-validation-and-error-messages)
14. [Hashing: URL hashes and seeds](#14-hashing-url-hashes-and-seeds)
15. [How a graph compiles to the native engine](#15-how-a-graph-compiles-to-the-native-engine)
16. [Determinism](#16-determinism)
17. [Limits](#17-limits)
18. [Design and build differences](#18-design-and-build-differences)

---

## 1. At a glance

| Property | Value |
|---|---|
| Format version | `1`, the only version this build reads (`src/graph/schema.ts:15`) |
| Encoding | UTF-8 JSON. No comments, no trailing commas. |
| File names | `<name>.aaavs.json` (saved by the editor), `<id>.graph.json` (the VJ bank). Same format. |
| URL form | `#g1.` followed by base64url of the compact JSON (`src/graph/hash.ts:12-34`) |
| Canonical | Yes. Equal graphs give equal text (`src/graph/schema.ts:97`). |
| Reader | `parseGraph` → `validateGraph` (`src/graph/schema.ts:126-190`) |
| Compiler | `compileGraph` (`src/graph/compile.ts:97`) |
| Code layer | Pure TypeScript: no DOM, no GPU, no clock (`src/graph/index.ts:1-2`, `src/graph/compile.ts:10`) |

A graph never reaches the renderer directly. The compiler turns it into one of two things the engine already plays
(`src/graph/schema.ts:1-10`, `src/graph/compile.ts:1-10`):

- a **native layer stack** (a `Preset`: ordered `LayerSpec`s) plus a small **drive program** for signal wires, or
- the **bytes of one AVS preset** (a Winamp `.avs` file), plus a drive program used only for meters.

Two rules shape the whole format:

1. **Base values live on the node.** A wire overrides a value once per frame and never overwrites the stored one. Cutting the
   wire restores the stored value. A saved graph never contains a performance (`src/graph/schema.ts:8-10`).
2. **Refuse, never approximate.** A graph the engine cannot express is refused with a diagnostic on the offending node. The
   caller keeps playing the last good result (`src/graph/compile.ts:5-8`).

---

## 2. Where graph files come from

| Where | Name | Exact text | Source |
|---|---|---|---|
| **Save graph** (Ctrl+S, Node menu, Preset panel) | `<graph name>.aaavs.json` | Canonical, pretty (2-space indent), no trailing newline | `src/studio-next/index.ts:448` |
| **VJ Bank** files | `presets/node-video/<id>.graph.json` | Canonical, pretty, one trailing newline | `tools/node-studio/video-preset-builder.ts:632` |
| **Copy URL** | `…#g1.<payload>` | Canonical, compact, then base64url | `src/studio-next/index.ts:449`, `src/graph/hash.ts:32-34` |
| Editor memory and undo | — | Every edit is normalised through `parseGraph(serialiseGraph(…))` | `src/studio-next/model.ts:202, 260, 273` |

All 66 VJ bank files are byte-identical to their canonical form (checked on the CPU against this build).

When a **legacy scene** is open, Save writes that scene's preset JSON instead, still under a `.aaavs.json` name
(`src/studio-next/index.ts:448`). Reopening that file converts it into an editable graph.

### Opening a file

Ctrl+O and **Open…** pass any chosen file to `openFile` (`src/studio-next/index.ts:450`). The file picker offers
`.json,.avs,.aaavs.json` (`studio-next.html:38`). `openFile` uses one rule:

1. A name ending in `.avs` (any case) is read as a Winamp AVS preset and wrapped in a new graph.
2. Anything else is parsed as JSON.
   - If the JSON has a `nodes` array, it is read as a graph with `parseGraph`.
   - Otherwise it is read as a layer-stack preset and converted (see [section 12](#12-versions-and-migrations)).

Dropping a file is different (`src/studio-next/index.ts:497`). A dropped file goes to `openFile` only if its name ends in
`.avs` or `.json` (any case, `/\.(avs|json)$/i`). Any other dropped file is loaded as audio with `engine.transport.loadAudio`,
not parsed as JSON.

The text is parsed with the browser's `JSON.parse` before `parseGraph` sees it. So a file with broken JSON shows the
browser's own syntax message, not the "Graph is not valid JSON: …" message described in section 13.

Opening a file replaces the document and clears undo history. There is no unsaved-changes prompt.

### Related files that are not graphs

| File | Format | How to load |
|---|---|---|
| `<name>.aaavs-group.json` | Group library bundle `{ "version": 1, "root": …, "groups": [...] }` (`src/graph/groups.ts:22`) | **Import group…** in the Groups tab. Ctrl+O cannot open it: it has no `nodes` array, so it is read as a preset and fails. See [Groups and AVS](groups-and-avs.md). |
| `presets/node-video/manifest.json` | VJ bank manifest, `format: "aaavs-node-video-bank"`, `version: 1` (`src/studio-next/native-bank.ts:16-22`) | Read by the VJ Bank tab |
| Layer-stack preset `.json` | `Preset` version 1 (`src/contracts.ts:364-378`) | Converted on open |
| `.avs` | Winamp AVS preset bytes | Converted on open |

---

## 3. A minimal graph

This is the smallest useful native graph: one source layer, one signal wire. It is shown in canonical order, the order the
editor saves. It compiles in this build (CPU compile check only; no picture was checked).

```json
{
  "version": 1,
  "name": "Minimal orbit",
  "seed": 7,
  "nodes": [
    {
      "id": "orbit",
      "inputs": {
        "orbitGain": 1.5
      },
      "kind": "pass:phosphor-orbit",
      "props": {
        "enabled": true,
        "family": "source",
        "palette": "primary",
        "resolutionScale": 1
      },
      "x": 200,
      "y": 0
    },
    {
      "id": "orbit~mix",
      "inputs": {
        "opacity": 0.8
      },
      "kind": "mix",
      "props": {
        "blend": "add"
      },
      "x": 244,
      "y": 380
    },
    {
      "id": "wobble",
      "inputs": {
        "periodBars": 4
      },
      "kind": "sig:lfo",
      "props": {
        "shape": "sine"
      },
      "x": 0,
      "y": 600
    },
    {
      "id": "~black",
      "inputs": {},
      "kind": "black",
      "props": {},
      "x": 0,
      "y": 400
    },
    {
      "id": "~output",
      "inputs": {},
      "kind": "output",
      "props": {},
      "x": 500,
      "y": 380
    },
    {
      "id": "~palette",
      "inputs": {},
      "kind": "palette",
      "props": {
        "palette": {
          "accent": { "c": 0.15, "h": 80, "intensity": 2.5, "l": 0.9 },
          "bg": { "c": 0.01, "h": 250, "intensity": 1, "l": 0.02 },
          "name": "Minimal",
          "primary": { "c": 0.18, "h": 205, "intensity": 2, "l": 0.78 },
          "ramp": [],
          "secondary": { "c": 0.2, "h": 320, "intensity": 1.5, "l": 0.7 }
        }
      },
      "x": 0,
      "y": 0
    }
  ],
  "links": [
    { "from": { "node": "wobble", "socket": "value" }, "to": { "node": "orbit", "socket": "orbitScale" } },
    { "from": { "node": "~black", "socket": "frame" }, "to": { "node": "orbit~mix", "socket": "a" } },
    { "from": { "node": "orbit", "socket": "frame" }, "to": { "node": "orbit~mix", "socket": "b" } },
    { "from": { "node": "orbit~mix", "socket": "frame" }, "to": { "node": "~output", "socket": "in" } }
  ],
  "frames": []
}
```

The palette colours and the links are folded onto one line each here to save space. The real file puts every key on its own
line. Folding does not change the meaning.

What each part does:

- **`~palette`** holds the four colour slots every layer picks from. A native graph needs exactly one.
- **`~black`** starts the picture chain. **`~output`** ends it.
- **`orbit`** is one pass (a visual): `pass:phosphor-orbit`. Its `inputs` are its parameters. Only `orbitGain` is stored. Every
  other parameter uses the pass's own fallback.
- **`orbit~mix`** composites the pass over the picture so far. It holds the layer's blend (`add`) and opacity (`0.8`).
- There is **no Gate**. With `Mix.factor` unwired, the layer is always on.
- There is **no Post**. The Studio uses its default finish (bloom 0.28, exposure 1, vignette 0.7, grain 0.35;
  `src/main.ts:2802`).
- **`wobble`** is an LFO. Its wire into `orbit.orbitScale` drives that parameter every frame. It writes a sine wave between 0 and 1
  with a 4-bar period. The raw value is written without clamping. The pass's own uniform writer then limits it to its working
  range. See [Signals and modulation](signals-and-modulation.md).

Compiled in this build, the graph gives: the native lane, one layer (`orbit`, always on, opacity 0.8), one render pass
(`draw:orbit`), and one drive target (`param`, `orbit.orbitScale`, from `wobble.value`). No warnings.

---

## 4. Top-level fields

Types are in `src/graph/schema.ts:79-91`. Parse rules are in `src/graph/schema.ts:132-190`.

| Field | Type | Required | Parse rule | Meaning |
|---|---|---|---|---|
| `version` | the number `1` | yes | Must be exactly the number 1. The string `"1"` is refused. (`:134`) | Format version |
| `name` | string | yes | Must be a string (`:186`) | Display name. Becomes `Preset.name` (`src/graph/compile.ts:282`) and the saved file name. |
| `seed` | integer | yes | Finite, whole, 0 to 4294967295 (`:176-177`) | Root of every hashed decision. Becomes `Preset.seed` and the drive seed. |
| `nodes` | array of nodes | yes | Must be an array (`:135`) | See [section 5](#5-nodes) |
| `links` | array of links | no, defaults to `[]` | Each end must name an existing node (`:153-166`) | Wires. See [section 6](#6-links-wires) |
| `frames` | array of comment frames | no, defaults to `[]` | See [section 7](#7-comment-frames) (`:167-175`) | Layout only |
| `groups` | array of group definitions | no | Each is shape-checked; ids must be unique (`:183-184`) | Embedded group definitions. See [section 8](#8-group-definitions-and-instances) |
| `view` | `{ x, y, zoom }` | no | All three finite numbers. Other keys are dropped. (`:178-181`) | The editor's pan and zoom at the root |
| `meta` | object | no | Must be an object. Contents are not checked and are kept as written. (`:182`) | Provenance only. See [section 9](#9-view-and-meta) |

Other top-level keys are **dropped** when the file is read (`src/graph/schema.ts:125`). They do not survive a save.

An empty `groups: []` is dropped too, so a graph without groups is byte-identical to the format before groups existed
(`src/graph/schema.ts:87-88, 112, 187`).

---

## 5. Nodes

### 5.1 Node fields

Types are in `src/graph/schema.ts:21-35`. Parse rules are in `src/graph/schema.ts:135-152`.

| Field | Type | Required | Parse rule | Meaning |
|---|---|---|---|---|
| `id` | string | yes | Must be a string. Must be unique across `nodes`. | The node's identity. For a pass node it is also the layer id and the layer's seed id (`:22`). |
| `kind` | string | yes | Any string. An unknown kind is accepted here and refused by the compiler. | Which catalogue entry this node is |
| `label` | string | no | If present, must be a string (`:140`) | Display name. **Never seeds anything** (`:26`). |
| `x`, `y` | number | yes | Finite numbers (`:141-142`) | Canvas position. Layout only. |
| `collapsed` | `true` | no | Only `true` is kept. `false` or any other value is dropped (`:143`). | Editor state |
| `inputs` | object | no, defaults to `{}` | Must be an object. **Values are not checked here.** (`:144`) | Base values of input sockets. For a pass node these are exactly the layer's `params` (`:31`). |
| `props` | object | no, defaults to `{}` | Must be an object. Contents are not checked here. (`:145`) | Settings that are not sockets. Shape depends on `kind`. |

Other node keys are dropped when the file is read. For example a node-level `enabled` or `hiddenSockets` key disappears. A
pass is switched off with `props.enabled: false` instead.

A socket value is a number, a boolean, a string, or an array of numbers (`src/graph/schema.ts:19`).

### 5.2 Node ids

- Ids must be unique. A repeat fails with *"Two nodes have id 'X'. Node ids seed layers and must be unique."*
  (`src/graph/schema.ts:148-152`).
- An id is permanent identity. **Changing it changes the look**: per-layer and per-signal randomness is seeded from the graph
  seed and the id (see [section 14.2](#142-seeds-and-identity)). Change `label` instead to rename a node.
- The reader accepts an empty id. The compiler refuses an empty pass id through preset validation:
  *"preset.layers[i].id is empty. IDs seed per-layer variation and must be stable and unique (§4.7)."* (`src/preset.ts:212-214`).
- The editor makes new ids with `freshId`: `base`, then `base-2`, `base-3`, … (`src/graph/schema.ts:268-273`).
- Converted presets use fixed structure ids that start with `~`, chosen to stay clear of the layer ids presets use
  (`src/graph/migrate.ts:16-19`):

| Id | Node |
|---|---|
| `~palette` | the Palette |
| `~black` | Black |
| `~post` | Post |
| `~output` | Output |
| `~avs` | the AVS preset node of an opened `.avs` |
| `<layer>~mix` | the Mix of layer `<layer>` |
| `<layer>~gate` | the Gate of layer `<layer>` |

These are conventions, not rules. The compiler finds nodes by kind and by wires, never by id pattern.

- Inside an expanded group, inner ids become `<instance>/<inner>`, for example `accent/range`. Nested groups add more
  segments (`src/graph/groups.ts:30, 143`). See [section 8](#8-group-definitions-and-instances).

### 5.3 Node kinds

| `kind` | What it is | Count in this build |
|---|---|---|
| `black` | Start of the picture chain. The accumulator clears to black each frame. | — |
| `palette` | The four colour slots | — |
| `pass:<type>` | One visual pass. `<type>` is a pass id such as `phosphor-orbit`, `kaleidoscope` or `feedback`. | 63 types: 37 sources, 23 operators, 3 feedback |
| `mix` | Composites one pass over the picture so far | — |
| `gate` | A layer's trigger, envelope and anchor | — |
| `post` | The display finish: bloom, exposure, vignette, grain | — |
| `output` | End of the chain | — |
| `avs-preset` | One whole Winamp AVS preset as bytes | — |
| `sig:<name>` | A signal node, such as `sig:lfo` or `sig:map-range` | 19 |
| `group:<definition id>` | An instance of a group defined in this graph's `groups` | — |

Sockets for every kind come from one function, `kindSockets` (`src/graph/catalogue.ts:54-81`). Structure kinds are declared in
`src/graph/catalogue.ts:32-49`. Pass sockets come from the generated table `src/graph/pass-params.generated.ts`. Signal nodes
come from `src/graph/signals.ts:183-337`. The full list of nodes, sockets and parameters is in the
[Node reference](node-reference.md).

### 5.4 What each kind stores

| Kind | Input sockets | Output sockets | What the compiler reads from `inputs` | What the compiler reads from `props` |
|---|---|---|---|---|
| `black` | none | `frame` | nothing | nothing |
| `palette` | none | `bg`, `primary`, `secondary`, `accent` (type `color`) | nothing | `palette`: a full palette object (below) |
| `mix` | `a` (frame), `b` (frame), `factor` (signal, default 1), `opacity` (signal, default 1) | `frame` | `opacity`, a number. Not a number means 1. (`src/graph/compile.ts:260`). A stored `factor` number is ignored: only a wire into `factor` matters. | `blend`. Absent means `add`. (`src/graph/compile.ts:256`) |
| `gate` | none | `gate` (signal) | nothing | `trigger`, `envelope`, `anchor` (below) |
| `post` | `in` (frame), `bloom`, `exposure`, `vignette`, `grain` (signal, no default) | `frame` | Each of the four keys, when it is a number (`src/graph/compile.ts:270-278`) | nothing |
| `output` | `in` (frame) | none | nothing | nothing |
| `avs-preset` | `audio` (type audio, not drivable) | `frame` | nothing | `name`, `bytes`, `recordIds`, `nextId` (below) |
| `pass:<type>` | `in` (frame; only for operators and feedback), `color` (color), one socket per parameter | `frame` | Every number, boolean and string value, copied verbatim into the layer's `params` (`src/graph/compile.ts:248-251`) | `family`, `enabled`, `palette`, `resolutionScale` (below) |
| `sig:<name>` | per signal node | per signal node | Stored numbers, and booleans as 1 or 0, are the base values of unwired inputs (`src/graph/drive.ts:56-62`) | Merged over the node's default settings (`src/graph/drive.ts:67`) |
| `group:<id>` | the definition's declared inputs | the definition's declared outputs | Base values for declared inputs only. Any other key is refused. | `groupVersion`, `preserveIds`, `runtimeNamespace`, `libraryGroup` (section 8) |

**Palette object** (`props.palette`), checked by the preset validator (`src/preset.ts:233-270`):

| Key | Type | Rule |
|---|---|---|
| `name` | string | — |
| `bg`, `primary`, `secondary`, `accent` | colour | `{ l, c, h, intensity }` |
| `l` | number | 0 to 1 (OKLCH lightness) |
| `c` | number | 0 to 0.5 (OKLCH chroma) |
| `h` | number | −360 to 720 (hue in degrees) |
| `intensity` | number | 0 to 8. Above 1 is HDR headroom. |
| `ramp` | array of `{ at, color }` | `at` 0 to 1. May be empty. Out-of-order stops are not rejected: the compiled preset sorts them by `at`. The stored graph keeps its own order. |

**Gate props** (`src/graph/compile.ts:239-240`, validated by `src/preset.ts:146-173`):

| Key | Shape |
|---|---|
| `trigger` | `{ division, euclidK, euclidN, probability, offsetSteps }` |
| `envelope` | `{ attackBeats, holdBeats, releaseBeats }` |
| `anchor` | `"start"`, `"peak"` or `"end"` |

Each of the three is taken whole. A missing one falls back to the always-on value:
`trigger { division "bar", euclidK 1, euclidN 1, probability 1, offsetSteps 0 }`,
`envelope { attackBeats 0, holdBeats 256, releaseBeats 0 }`, `anchor "start"` (`src/graph/compile.ts:80-85`). A partial
object is **not** merged with these defaults. A missing field inside it fails validation.

Divisions are `1/64`, `1/32`, `1/16`, `1/8`, `beat`, `half`, `bar`, `2bar`, `4bar`, `1/8T`, `1/16T`, `1/4quint`, `1/8dot`
(`src/clock.ts:84-101`).

**AVS preset props** (`src/graph/avs-node.ts:29-36, 62-66`):

| Key | Type | Meaning |
|---|---|---|
| `name` | string | The preset name. Defaults to the node id. |
| `bytes` | string | The whole `.avs` file, standard base64 (with `=` padding). **The bytes are authoritative.** |
| `recordIds` | array of numbers | One stable id per record, in pre-order. Ids follow their records through a reorder. |
| `nextId` | number | The next record id to hand out. Defaults to `recordIds.length + 1`. |

`bytes` must be a string and `recordIds` an array, or the node fails with *"Node X is not an AVS preset node."*, which the
compiler reports as `avs-bytes`. See [Groups and AVS](groups-and-avs.md).

### 5.5 Pass nodes in detail

**Inputs are the layer's parameters.**

- Number, boolean and string values are copied into `LayerSpec.params` **verbatim**, with their keys unchanged
  (`src/graph/compile.ts:248-251`).
- Array values and any other value (for example `null` or an object) are **silently dropped**. The pass then uses its own
  fallback for that key.
- A key that no pass writer reads is still copied. The pass ignores it.
- Some passes read a short generic key when the specific key is absent. The table calls these **aliases**. For example a V2
  source reads `orbitGain`, and falls back to `amount` (`src/graph/pass-params.ts:16-30`). A stored alias is kept exactly as
  written. The editor edits whichever key already holds the value (`src/graph/pass-params.ts:59-68`,
  `src/studio-next/index.ts:94-97`).
- The format never clamps a parameter. Clamping happens in each pass's uniform writer (`src/graph/pass-params.ts:8-11`).

**Props of a pass node** (`src/graph/compile.ts:218-230, 264-265`):

| Key | Meaning | When absent |
|---|---|---|
| `family` | `source`, `operator` or `feedback`. Must equal the pass's real family, or the compile fails with `family`. | The pass's real family |
| `enabled` | `false` switches the layer off. Any other value means on. | on |
| `palette` | Colour slot: `bg`, `primary`, `secondary` or `accent`. A wire from a Palette output into `color` overrides it. | `primary` |
| `resolutionScale` | Render scale of this layer, 0.05 to 1 | **0.5** |

**Sockets of a pass node** (`src/graph/catalogue.ts:62-74`):

- `in` (frame, "Picture so far") exists only on passes that read the accumulator: all operators and all feedback passes.
- `color` (type color) exists on every pass.
- One socket per parameter key, in the generated order. A number parameter is a `signal` socket, a boolean is `bool`, and a text
  parameter is `text`. Text sockets cannot be driven.
- X/Y (and Z) parameters are separate sockets, one per axis.

---

## 6. Links (wires)

Types are in `src/graph/schema.ts:37-47`. Parse rules are in `src/graph/schema.ts:153-166`.

| Field | Type | Required | Rule |
|---|---|---|---|
| `from` | `{ node, socket }` | yes | Both strings. `node` must be an existing node id. |
| `to` | `{ node, socket }` | yes | Same |
| `via` | array of `{ x, y }` | no | Reroute points: finite numbers. Other keys are dropped. An empty array is dropped on save for root-level links only (`src/graph/schema.ts:109`). Inside a group definition, a link with `via: []` keeps `"via": []` in the saved text (`src/graph/schema.ts:116, 161-165`). |

A reroute is a point on a wire. It is never a node, so it cannot carry logic (`src/graph/schema.ts:45`).

A link to a missing node fails at read time: *"graph.links[0].from points at a node that does not exist ('q')."*

Socket names are **not** checked at read time. The compiler checks them.

### Socket types and what may connect

Socket types are `frame`, `signal`, `trigger`, `audio`, `color`, `vector`, `bool` and `text` (`src/graph/signals.ts:20`).

A wire may join two sockets of the same type, or a `signal` and a `bool` in either direction. Nothing else is allowed
(`src/graph/catalogue.ts:95-98`).

| Case | Result |
|---|---|
| trigger → signal | Refused. A trigger becomes a value through an Envelope node. |
| anything → a Gate | Refused. Gate timing cannot change per frame. |
| Palette slot → pass `color` | Sets that layer's palette slot |
| any other source → pass `color` | Refused with `type`, for example *A signal can't feed a color input.* Only the Palette has `color` outputs, so the type check refuses every other source first (`src/graph/compile.ts:320-323`, `src/graph/catalogue.ts:34`). In a graph with group instances the same wire is refused earlier with `group-type` (section 13.6). The `color-slot` code exists in the code but no node in this build can trigger it. |
| signal → pass `bool` socket | Allowed. The driven value is written as a number; each pass decides how to read it. See [Signals and modulation](signals-and-modulation.md). |
| anything → `avs-preset.audio` | Never possible in this build: no node outputs `audio`. |
| a second wire into one input | Refused at compile (`multi-input`). The editor replaces the old wire instead (`src/graph/schema.ts:257-262`). |

---

## 7. Comment frames

Comment frames are labelled boxes on the canvas. The compiler ignores them. Types are in `src/graph/schema.ts:49-58`.

| Field | Type | Required | Rule |
|---|---|---|---|
| `id` | string | yes | — |
| `label` | string | no | Any value is turned into text. Missing means `""`. |
| `note` | string | no | Kept only if it is a string |
| `x`, `y`, `w`, `h` | number | yes | Finite numbers |
| `color` | string | no | Kept only if it is a string, for example `"#569276"` |

Frame errors use short paths, for example *"frame.id must be a string."* or *"w must be a finite number."*
(`src/graph/schema.ts:167-175`).

---

## 8. Group definitions and instances

A **group** is a reusable subgraph. Its **definition** is stored in the graph's `groups` array. Each place it is used is an
**instance**: a node of kind `group:<definition id>`. How to use groups is in [Groups and AVS](groups-and-avs.md). This section
covers only the stored shape.

### 8.1 Definition (`GroupDef`)

Types are in `src/graph/schema.ts:60-77`. Parse rules are in `src/graph/schema.ts:193-224`.

| Field | Type | Rule |
|---|---|---|
| `id` | string | Unique among the graph's definitions |
| `name` | string | Display name |
| `version` | integer | 1 or more |
| `interface` | `{ inputs: [...], outputs: [...] }` | Required. Both lists default to `[]`. |
| `nodes` | array of nodes | Checked like a small graph: unique ids |
| `links` | array of links | May only reference this definition's own nodes |
| `frames` | array of comment frames | — |

All definitions live in the **root** `groups` array, including nested ones. A definition never contains other definitions. A
nested instance inside a body names a root definition by id (`src/graph/groups.ts:33-36`).

### 8.2 Declared inputs (`GroupInput`)

| Field | Type | Rule |
|---|---|---|
| `name` | string | The socket id on the instance |
| `label` | string | Shown on the instance |
| `type` | socket type | One of the eight types |
| `default` | socket value | Optional. String, boolean, finite number, or array of finite numbers. |
| `drivable` | boolean | Only `true` counts (`src/graph/schema.ts:217`). Anything else marks the input structural. The editor then refuses to wire it (*This setting cannot be driven.*, `src/studio-next/model.ts:64`). The compiler refuses a wire into it only when the input targets a props `path` (`group-structural`, `src/graph/groups.ts:171`). In a hand-edited file, a wire into a non-drivable input that targets a drivable inner socket compiles and drives that socket. |
| `targets` | array | Where the value goes inside (below) |

A target is one of:

- a **socket** inside: `{ "node": "<inner id>", "socket": "<input socket>" }`, or
- a **structural field** inside: `{ "node": "<inner id>", "path": ["trigger", "division"] }`, a path into that node's `props`.
  The path must be non-empty and may not contain `__proto__`, `prototype` or `constructor`.

### 8.3 Declared outputs (`GroupOutput`)

| Field | Type | Rule |
|---|---|---|
| `name`, `label` | string | — |
| `type` | socket type | — |
| `source` | `{ node, socket }` | The inner output it exposes. May be absent while the editor is wiring it, but then the group does not compile. |

### 8.4 Instance nodes

| Field | Value |
|---|---|
| `kind` | `group:<definition id>` |
| `label` | The definition name when created |
| `inputs` | Base values for declared inputs. A key that is not a declared input fails the compile with `group-interface`. |
| `props.groupVersion` | The definition version when the instance was made. Written, but nothing reads it. |
| `props.preserveIds` | `true` for groups made with Ctrl+G. Inner nodes keep their own ids, so seeds do not change. |
| `props.runtimeNamespace` | Optional id prefix used with `preserveIds`, set when a parent group is ungrouped |
| `props.libraryGroup` | Set by the editor when the instance came from the group library (`src/studio-next/index.ts:54`) |

### 8.5 What the reader does not check

The reader checks shapes only. It does **not** check that targets exist, that types match, or that structural inputs are
non-drivable. Those are compile errors, checked when an instance is expanded (`src/graph/schema.ts:192`,
`src/graph/groups.ts:69-101`). A definition that is never instanced is never interface-checked.

---

## 9. `view` and `meta`

**`view`** is `{ "x", "y", "zoom" }` for the root canvas. It is saved in files and URLs. Each group's own pan and zoom is kept
in editor memory only and is not saved. Undo and redo keep the current view (`src/studio-next/model.ts:428-435, 592-596`).

**`meta`** is free-form provenance. The compiler never reads it. Unknown keys inside it survive a save
(`src/graph/schema.ts:182`). The same is true inside every node's `inputs` and `props`, at any depth: they are kept unchecked
and written back with only their keys sorted (`src/graph/schema.ts:105, 144-145, 285-296`). Unknown keys are dropped at the
top level, on nodes themselves, and on links, frames, `view`, group definitions and group ports
(`src/graph/schema.ts:193-224`). The type names one `meta` key:

| `meta.migratedFrom` | Set by |
|---|---|
| `"preset-v1"` | Converting a layer-stack preset (`src/graph/migrate.ts:73`) |
| `"avs"` | Opening an `.avs` file (`src/graph/migrate.ts:85`) |

All 66 VJ bank files carry `"migratedFrom": "preset-v1"`, because the bank builder starts each graph from a converted preset
(`tools/node-studio/video-preset-builder.ts:64-99`). It records how the file was built, not that it came from an older file.

---

## 10. Annotated example

This walk-through uses the smallest bank graph,
`presets/node-video/dot-wall-stage-study.graph.json` (17 nodes, 854 lines). It shows a group instance, a signal wire,
operators and Post.

The excerpt below is **not valid JSON**. It adds `//` comments, folds inner objects onto one line and uses `…` for skipped
parts. The real file has neither comments nor folding.

```jsonc
{
  "version": 1,                               // must be the number 1
  "name": "Dot wall stage · Study",           // becomes the preset name
  "seed": 1314259165,                         // root of every hashed decision
  "nodes": [                                  // sorted by id; ids starting with '~' sort last
    {
      "collapsed": true,                      // keys inside a node are sorted, so "collapsed" comes before "id"
      "id": "accent",
      "inputs": { "division": "beat", "high": 0.95, "low": 0.65 },
                                              // base values for 3 of the group's 6 declared inputs;
                                              // attack/hold/release fall back to the definition defaults
      "kind": "group:video-accent",           // an instance of the definition in "groups" below
      "label": "Musical accent",
      "props": { "groupVersion": 1 },
      "x": 280, "y": 1420
    },
    {
      "collapsed": true,
      "id": "floor",                          // also the layer id and its seed id
      "inputs": { "amp": 0.1, "cols": 20, "fog": 0.2, "horizon": -0.08,
                  "rows": 32, "thickness": 0.009, "travelBeats": 4 },
                                              // copied verbatim into the layer's params
      "kind": "pass:wavegrid",                // a source: it has no "in" socket
      "label": "Perspective floor",
      "props": { "enabled": true, "family": "source", "palette": "secondary", "resolutionScale": 1 },
      "x": 280, "y": 140
    },
    {
      "collapsed": true,
      "id": "floor~gate",
      "inputs": {},
      "kind": "gate",
      "label": "Hold",
      "props": {                              // these values equal the always-on timing
        "anchor": "start",
        "envelope": { "attackBeats": 0, "holdBeats": 256, "releaseBeats": 0 },
        "trigger": { "division": "bar", "euclidK": 1, "euclidN": 1, "offsetSteps": 0, "probability": 1 }
      },
      "x": 280, "y": 1040
    },
    {
      "collapsed": true,
      "id": "floor~mix",
      "inputs": { "opacity": 0.35 },          // the layer's opacity
      "kind": "mix",
      "label": "Mix 1",
      "props": { "blend": "add" },            // the layer's blend
      "x": 300, "y": 840
    },
    // … video-glow (pass:bloom), video-neon (pass:neon) and wall (pass:particles),
    //   each with its own ~gate and ~mix. The two operators use blend "replace". …
    { "id": "~black", "inputs": {}, "kind": "black", "props": {}, "x": 0, "y": 840 },
    { "id": "~output", "inputs": {}, "kind": "output", "label": "Protected output", "props": {}, "x": 1590, "y": 840 },
    {
      "collapsed": true,
      "id": "~palette",
      "inputs": {},
      "kind": "palette",
      "label": "Palette",
      "props": { "palette": {
        "accent": { "c": 0.085, "h": 100, "intensity": 3.4, "l": 0.93 },
        "bg": { "c": 0.005, "h": 230, "intensity": 1, "l": 0.02 },
        "name": "Dot stage",
        "primary": { "c": 0.17, "h": 230, "intensity": 3.1, "l": 0.84 },
        "ramp": [ … two stops, at 0 and at 1 … ],
        "secondary": { "c": 0.14, "h": 310, "intensity": 2.8, "l": 0.86 } } },
      "x": 0, "y": 100
    },
    {
      "id": "~post",
      "inputs": { "bloom": 0.22, "exposure": 0.8, "vignette": 0.22 },
                                              // no grain: the Studio default 0.35 applies
      "kind": "post",
      "label": "Finish",
      "props": {},
      "x": 1330, "y": 840
    }
  ],
  "links": [                                  // sorted by to.node, to.socket, from.node, from.socket
    { "from": { "node": "~black", "socket": "frame" },  "to": { "node": "floor~mix", "socket": "a" } },      // chain starts at Black
    { "from": { "node": "floor", "socket": "frame" },   "to": { "node": "floor~mix", "socket": "b" } },      // the layer's picture
    { "from": { "node": "floor~gate", "socket": "gate" }, "to": { "node": "floor~mix", "socket": "factor" } }, // the layer's timing
    { "from": { "node": "video-neon~mix", "socket": "frame" }, "to": { "node": "video-glow", "socket": "in" } },
                                              // an operator reads the picture so far …
    { "from": { "node": "video-neon~mix", "socket": "frame" }, "to": { "node": "video-glow~mix", "socket": "a" } },
                                              // … from the same chain point as its Mix.a
    // …
    { "from": { "node": "accent", "socket": "value" }, "to": { "node": "wall", "socket": "amount" } },
                                              // a signal wire: overrides wall's stored amount (1.5) every frame
    // …
    { "from": { "node": "~post", "socket": "frame" }, "to": { "node": "~output", "socket": "in" } },
    { "from": { "node": "video-glow~mix", "socket": "frame" }, "to": { "node": "~post", "socket": "in" } }   // chain end
  ],
  "frames": [                                 // two labelled boxes ("music", "picture"); layout only
    { "color": "#569276", "h": 780, "id": "music", "label": "Music · editable musical groups", "note": "…",
      "w": 1930, "x": -40, "y": 1380 },
    { … "id": "picture" … }
  ],
  "groups": [
    {
      "id": "video-accent", "name": "Musical accent", "version": 1,   // a group keeps this fixed key order
      "interface": {
        "inputs": [                           // declaration order is kept; keys inside each port are sorted
          { "default": "beat", "drivable": false, "label": "Division", "name": "division",
            "targets": [ { "node": "pulse", "path": ["division"] } ], "type": "text" },
                                              // structural: writes props.division of the inner Pulse
          { "default": 0.025, "drivable": true, "label": "Attack (beats)", "name": "attack",
            "targets": [ { "node": "envelope", "socket": "attack" } ], "type": "signal" },
                                              // live: feeds an inner socket
          // … hold (0.08), release (0.6), low "Rest value" (0.8 → range.toMin),
          //   high "Accent value" (1.2 → range.toMax) …
        ],
        "outputs": [
          { "label": "Value", "name": "value", "source": { "node": "range", "socket": "result" }, "type": "signal" }
        ]
      },
      "nodes": [ … "envelope" (sig:envelope), "pulse" (sig:pulse), "range" (sig:map-range, clamp true) … ],
      "links": [ … pulse.trigger → envelope.trigger, envelope.value → range.value … ],
      "frames": [ … ]
    },
    { "id": "video-sweep", "name": "Musical sweep", … }   // defined, but no instance in this graph
  ],
  "view": { "x": 40, "y": 40, "zoom": 0.625 },
  "meta": { "migratedFrom": "preset-v1" }     // provenance only
}
```

### What this graph compiles to

These results come from compiling the file on the CPU in this build. They say nothing about how the picture looks.

| Item | Result |
|---|---|
| Lane | native |
| Group expansion | Inner nodes become `accent/pulse`, `accent/envelope` and `accent/range`. The instance values set `range.toMin` to 0.65 and `range.toMax` to 0.95. Attack, hold and release take the defaults 0.025, 0.08 and 0.6 beats. |
| Layers, bottom to top | `floor` (wavegrid, add, opacity 0.35, secondary) · `wall` (particles, add, 0.9, primary) · `video-neon` (neon, replace, 1) · `video-glow` (bloom, replace, 1). All always on, resolution scale 1. |
| Render passes | `draw:floor+wall` (the two sources share one draw), `operator:video-neon`, `operator:video-glow` |
| Post values | bloom 0.22, exposure 0.8, vignette 0.22 (grain takes the Studio default) |
| Drive targets | One: `param`, layer `wall`, key `amount`, from `accent/range.result` |
| Drive evaluation order | `accent/pulse`, `accent/envelope`, `accent/range`, then the four Gates (for meters only) |
| Warnings | none |

So `wall.amount` is stored as 1.5, but on every beat the driven value rises to 0.95 and decays back to 0.65. The stored 1.5
returns if the wire is cut.

---

## 11. Canonical form

`serialiseGraph` writes one exact text for each graph. Equal graphs give equal strings (`src/graph/schema.ts:97-123`). This
makes files diff cleanly and lets undo compare snapshots as strings.

The rules:

1. **Top-level key order is fixed**: `version`, `name`, `seed`, `nodes`, `links`, `frames`, then `groups` (only when
   non-empty), `view` (only when present), `meta` (only when present). `version` is always written as `1`.
2. **Nodes are sorted by `id`.** Each node is rebuilt from known fields only. `label` is written only when present and
   `collapsed` only when `true`. All keys inside a node are then sorted, at every depth: `collapsed`, `id`, `inputs`, `kind`,
   `label`, `props`, `x`, `y`.
3. **Links are sorted** by `to.node`, then `to.socket`, then `from.node`, then `from.socket` (`src/graph/schema.ts:277-279`).
   Each root-level link is written as `from`, `to`, then `via` only when it has points (`src/graph/schema.ts:107-110`).
4. **Frames are sorted by `id`**, with sorted keys.
5. **Groups are sorted by `id`.** Each group is written in the fixed order `id`, `name`, `version`, `interface`, `nodes`,
   `links`, `frames`. Inside the interface, port lists keep their declaration order and keys are sorted. Body nodes, links and
   frames are sorted like the root's. One difference: a body link is written with all its keys sorted (`sortKeys(l)`,
   `src/graph/schema.ts:116`), so an empty `via: []` is kept as `"via": []` instead of being dropped.
6. **`view`** is written as `x`, `y`, `zoom` only. **`meta`** keys are sorted.
7. **Arrays keep their order** everywhere else (palette ramps, record ids, step lanes, Switch cases, recorded control points).
8. **Values that are `undefined` are dropped.** `null` is kept.
9. **Sorting compares UTF-16 code units** with plain `<` (`src/graph/schema.ts:281-283`). Upper case sorts before lower case,
   and `~` (0x7E) sorts after letters and digits. That is why `~black`, `~output`, `~palette` and `~post` come last.
10. **Pretty form** is `JSON.stringify(…, null, 2)`. **Compact form** has no whitespace. Numbers use JavaScript's default JSON
    form.

Hand-edited files do not need to be canonical. The reader accepts any key order. The editor rewrites the canonical form on
the next save.

---

## 12. Versions and migrations

### 12.1 The graph format has one version

- `version` must be the number `1` (`src/graph/schema.ts:15, 134`).
- Anything else fails with *"Graph version X is not supported (this build reads 1)."* A missing version reads
  *"Graph version undefined is not supported (this build reads 1)."*
- **Quirk:** the string `"1"` is refused too, and its message reads *"Graph version 1 is not supported (this build reads 1)."*
  If you see that, the version is a string. Write the number `1`.
- There is no graph-to-graph migration code. "Migration" in this build means converting a preset or an `.avs` file into a
  graph.
- `groups` was added to version 1 without a version change. A file without groups is byte-identical to the original form
  (`src/graph/schema.ts:87-88`).

### 12.2 Layer-stack preset → graph

`presetToGraph` (`src/graph/migrate.ts:49-75`) converts a layer-stack `Preset` (preset version 1). It is used when you open a
preset JSON, pick a V2 native preset in the library, or open a legacy URL hash. Legacy scenes in the library are not
converted: they play as they are and have no graph.

What it builds:

| Node | Id | Kind | Position | Contents |
|---|---|---|---|---|
| Palette | `~palette` | `palette` | (0, 0) | `props.palette` = the preset palette |
| Black | `~black` | `black` | (0, 400) | — |
| Per layer *i*: pass | the layer id | `pass:<type>` | (200 + 250·*i*, 0) | `inputs` = the layer params, verbatim, aliases included. `props` = `palette`, `resolutionScale`, `enabled`, `family`. |
| Per layer *i*: Mix | `<id>~mix` | `mix` | (244 + 250·*i*, 380) | `inputs.opacity`, `props.blend` |
| Per layer *i*: Gate | `<id>~gate` | `gate` | (20 + 250·*i*, 580), collapsed | `props.trigger`, `props.envelope`, `props.anchor`, copied |
| Post | `~post` | `post` | (220 + 250·*n*, 370), where *n* is the layer count | empty |
| Output | `~output` | `output` | (420 + 250·*n*, 370) | — |

Wires per layer: previous chain point → `Mix.a`, `pass.frame` → `Mix.b`, `Gate.gate` → `Mix.factor`, and previous chain
point → `pass.in` for passes that read the accumulator. The chain then ends in Post and Output. `frames` is empty and `meta`
is `{ "migratedFrom": "preset-v1" }`.

Nothing is renamed or normalised. Compiling the converted graph gives back the original preset
(`src/graph/migrate.ts:6-7`). The CPU check `tools/graph-check.ts:42-59` confirms this for all 36 bundled native presets. For
the converted graph, the compiled preset and the pass plan are both identical (`tools/graph-check.ts:47-48`). After the JSON
round trip, the `#g1.` hash and the legacy hash, only the compiled preset is compared, and it is identical
(`tools/graph-check.ts:52-57`).

A preset that uses a pass type this build does not know still converts. The graph then refuses to compile with
`unknown-type`.

**Preset version checks.** Opening a preset JSON with Ctrl+O runs the preset validator only. It does not run the preset
version check, so the file's `version` field is ignored (`src/studio-next/index.ts:450`, `src/preset.ts:280-305`). A legacy
URL hash goes through the full preset path, version check included (`src/preset.ts:395-403, 436-461`).

### 12.3 `.avs` file → graph

`avsToGraph` (`src/graph/migrate.ts:78-87`) builds two nodes and one wire:

- `~avs`, an `avs-preset` node at (200, 40), labelled with the preset name. Its record ids are 1 to *n* and `nextId` is *n* + 1
  (`src/graph/avs-node.ts:77-84`).
- `~output` at (700, 40).
- One wire, `~avs.frame` → `~output.in`.

The seed is 0. There is no Palette, Black or Post. `meta` is `{ "migratedFrom": "avs" }`. A file the AVS parser rejects is
refused before any graph is made.

The CPU check `tools/graph-check.ts:61-95` confirms that every `.avs` file in the development corpus (not part of this repository, so the check is skipped here) comes back byte-for-byte, also after a
no-op reorder and after reversing and restoring the root records.

### 12.4 Other versioned files

| File | Version rule | Messages |
|---|---|---|
| Group library bundle | `version` must be 1 (`src/graph/groups.ts:274-283`) | *"Unsupported group library file."*, *"Group library definitions are missing or duplicated."*, *"Group library dependencies are incomplete."* |
| Group definition | its own `version`, an integer 1 or more | *"Group version must be a positive integer."* |
| VJ bank manifest | `format` `"aaavs-node-video-bank"`, `version` 1 (`src/studio-next/native-bank.ts:16-22`) | *"Unsupported VJ bank manifest."*, *"Invalid VJ bank entry fields."* and others |

An instance's `props.groupVersion` is recorded but never compared with its definition's version.

---

## 13. Validation and error messages

A graph is checked in three stages:

1. **Reading** (`parseGraph`). Bad shape throws one `GraphError`. Nothing loads.
2. **Group expansion** (`expandGroups`). The first problem is reported as one compile error.
3. **Compiling** (`compileGraph`). Problems are reported as diagnostics with a code, a node and a message. The engine keeps
   playing the last good result.

### 13.1 Reading errors (`GraphError`)

All come from `src/graph/schema.ts:126-224`. Paths name the exact place, for example `graph.nodes[3].x`.

| Problem | Message |
|---|---|
| Not JSON | *Graph is not valid JSON: \<parser message\>* |
| Root is not an object (an array also fails) | *graph must be an object.* |
| Wrong or missing version | *Graph version X is not supported (this build reads 1).* |
| `nodes` not an array | *graph.nodes must be an array.* |
| A node field has the wrong type | *graph.nodes[i].id must be a string.* (also `.kind`, `.label`) · *graph.nodes[i].x must be a finite number.* (also `.y`) · *graph.nodes[i].inputs must be an object.* (also `.props`) |
| Duplicate node id | *Two nodes have id 'X'. Node ids seed layers and must be unique.* |
| Link to a missing node | *graph.links[i].from points at a node that does not exist ('X').* (or `.to`) |
| Link socket not a string | *graph.links[i].from.socket must be a string.* |
| Bad reroute point | *graph.links[i].via[j] must be an object.* · *x must be a finite number.* |
| Bad frame | *frame.id must be a string.* · *w must be a finite number.* (also `x`, `y`, `h`) |
| Seed not a number | *graph.seed must be a finite number.* |
| Seed negative, fractional or too big | *graph.seed must be a 32-bit unsigned integer.* |
| Name not a string | *graph.name must be a string.* |
| Bad view | *view.x must be a finite number.* (also `.y`, `.zoom`) |
| `meta` not an object | *graph.meta must be an object.* |
| `groups` not an array | *graph.groups must be an array.* |
| Duplicate definition ids | *Group definition ids must be unique.* |
| Bad group version | *Group version must be a positive integer.* |
| Missing interface | *group.interface must be an object.* |
| Unknown port type | *Unknown group socket type 'X'.* |
| Bad port default | *Group input default must be a finite socket value.* |
| Bad structural path | *Group property paths must be nonempty and cannot access prototypes.* |

Errors inside a group body read like root errors, for example *graph.nodes[0].id must be a string.*, because the body is
checked as a small graph.

**Not checked when reading:** socket names, node kinds, the types of `inputs` values, the shape of `props` (palette, gate
timing, AVS bytes, signal settings), one wire per input, empty ids, and group interfaces. The compiler checks these.

### 13.2 URL hash errors

| Problem | Message | Source |
|---|---|---|
| `#g1.` payload is not base64url | *URL hash is not valid base64url — it was probably truncated in transit.* | `src/graph/hash.ts:24-26` |
| `#g1.` payload decodes to bytes that are not UTF-8 | A raw browser `TypeError`, not a `GraphError` | `src/graph/hash.ts:29` |
| Legacy hash is not base64url | *URL hash is not valid base64url — it was probably truncated in transit.* | `src/preset.ts:448` |
| Legacy hash is not text | *URL hash did not decode to text.* | `src/preset.ts:458` |
| Decoded text is a bad graph or preset | The reading or preset errors above | — |

### 13.3 Compile diagnostics

Each diagnostic has a `code`, a `node` (the offending node id, or `''` for the whole graph), an optional `socket`, a `message`,
and for nodes inside groups a `path` (`src/graph/compile.ts:29-37`).

**How many you see at once.** Checks run in phases (`src/graph/compile.ts:98-99, 119-120, 296-328`):

1. In a graph with group instances, group expansion runs first and reports one problem.
2. The node checks run next: bad signal settings (`invalid-preset`) and unknown kinds or types. All of their errors are
   collected. If there is even one, compiling stops before any wire is looked at (`if (errors.length) return;`,
   `src/graph/compile.ts:304`).
3. Only when every node check passes do the wire checks run (`multi-input`, `structural-drive`, `type`). All wire errors are
   collected and reported together. If any fail, compiling stops there.
4. After that, structural checks stop at the first problem.

So wire errors show up only after every node error is fixed. Fix the reported errors and recompile: there may be more behind
them.

**Errors**

| Code | When | Message as built | Source (in `src/graph/`) |
|---|---|---|---|
| `unknown-kind` | `kind` is not in the catalogue | *Unknown node kind 'X'.* | `compile.ts:299-302` |
| `unknown-type` | `pass:<type>` is not in this build | *\<Type\> isn't in this build.* (type id with its first letter capitalised, for example *Tile2 isn't in this build.*) | `compile.ts:299-302` |
| `invalid-preset` (on a node) | A signal node's saved settings are malformed | see [13.5](#135-signal-settings-messages) | `compile.ts:297-298` |
| `multi-input` | Two wires into one input | *An input takes one wire.* | `compile.ts:307-309` |
| `structural-drive` | Any wire into a Gate | *Pulse division and pattern set the layer's grid and can't change per frame. Drive opacity or the gate's envelope instead.* | `compile.ts:310-312` |
| `structural-drive` | A wire into a non-drivable socket (other than frame, colour or audio). With the current catalogue no wire can reach this check: the only such sockets are text sockets, and no node outputs text. | *\<socket label\> can't be driven per frame.* | `compile.ts:325-327` |
| `type` | The wire names a socket the node does not have | *There is no socket 'S' on this node.* | `compile.ts:314-318` |
| `type` | The socket types cannot connect | *A \<from type\> can't feed a \<to type\> input.* For trigger → signal it adds *A trigger becomes a value through an Envelope.* | `compile.ts:320-323` |
| `type` | A signal chain reaches a node that is not a signal or Gate | *\<label\> does not produce a signal.* | `compile.ts:341-343` |
| `type` | A wire names a node that is gone (only possible for graphs built in code; the reader already refuses this) | *Missing node 'X'.* | `compile.ts:369-373` |
| `no-output` | No Output node (graph-level) | *Nothing reaches Output: add an Output node.* | `compile.ts:123` |
| `no-output` | Output's `in` is not wired | *Nothing reaches Output.* | `compile.ts:127` |
| `no-output` | A Post before Output has no picture | *Post has no picture: link its input from the chain.* | `compile.ts:134` |
| `two-outputs` | More than one Output (reported on the second) | *A preset has one Output. Remove the extra one.* | `compile.ts:124` |
| `post-on-avs` | Post between an AVS preset and Output | *Post has no effect on AVS presets yet. Remove it.* | `compile.ts:140` |
| `avs-bytes` | The AVS bytes do not decode or parse | *This AVS preset cannot be read: \<reason\>* | `compile.ts:141-144` |
| `cycle` | The Mix chain loops | *The picture chain loops back on itself.* | `compile.ts:166` |
| `cycle` | Signals feed themselves | *Signal loop through \<label\>. Signals cannot feed themselves.* | `compile.ts:339` |
| `branch` | A Mix has nothing in `a` | *This Mix has nothing under it. Link A from the previous Mix (or Black).* | `compile.ts:169` |
| `branch` | The chain ends at a pass instead of Black | *\<label\> must composite through a Mix: link it into a Mix's B input, and the Mix into the chain.* | `compile.ts:176-179` |
| `branch` | The chain ends at anything else (a second Post, a Palette, …) | *The picture is one chain that starts at Black. This input must come from the previous Mix (or Black).* | `compile.ts:178` |
| `branch` | A Mix has nothing in `b` | *This Mix has no layer: link a source or effect into B.* | `compile.ts:196` |
| `branch` | `b` is fed by something that is not a pass | *B must be a layer (a source or an effect), not another part of the chain.* | `compile.ts:200` |
| `two-lanes` | The chain bottoms out at an AVS preset | *An AVS preset and native layers can't share one picture yet: the renderer runs one lane at a time. Cue the other as its own preset.* | `compile.ts:172-174` |
| `no-palette` | No Palette (graph-level) | *Add a Palette node: every layer colour is one of its slots.* | `compile.ts:183-186` |
| `no-palette` | More than one Palette (reported on the second) | *A preset has one Palette. Remove the extra one.* | `compile.ts:183-186` |
| `layer-fanout` | A pass's `frame` has more or fewer than one wire | *A layer composites once. Duplicate the node (Shift+D) to use it twice.* | `compile.ts:205-207` |
| `op-on-source` | An operator or feedback pass does not read the chain point just below its Mix | *\<Type\> reads the whole picture so far, not one source.* followed by *Link its input from the chain, or put \<label\> into a Mix first.* (when fed by a pass) or *Link its input from the chain: the Mix (or Black) just before this layer.* | `compile.ts:208-217` |
| `family` | `props.family` differs from the pass's real family | *\<Type\> is a \<family\> pass; the renderer refuses it as '\<given\>'.* | `compile.ts:218-221` |
| `color-slot` | Pass `color` wired from a node that is not a Palette but has a `color` output. Unreachable in this build: only the Palette outputs type `color`, so any other source is refused earlier with `type` (*A \<from type\> can't feed a color input.*). | *Layer colour is a palette slot; the renderer can't take a computed colour.* | `compile.ts:228` |
| `invalid-preset` (graph-level) | The assembled preset breaks a validator bound | the validator's message, see [13.4](#134-preset-bounds-invalid-preset) | `compile.ts:280-285` |
| `export-live` | Offline export only: a live input feeds a target | *Offline render can't reproduce live input. Record it to a lane first.* | `compile.ts:353-356` |
| `group-*` | Group problems | see [13.6](#136-group-messages) | `groups.ts` |

`<label>` is the node's `label`, or its id for a pass, or its kind for anything else (`src/graph/compile.ts:91`). `<Type>` is
the pass type id with the first letter capitalised (`src/graph/compile.ts:92-95`).

Note on the `unknown-kind` example: `kind` strings are case-sensitive. `Mix` is not `mix`.

**Graphs with group instances.** The `type` errors for a missing socket or incompatible socket types, and the `structural-drive`
error for a wire into a Gate, apply only to graphs with no group instances. When a graph has any instance, `expandGroups`
checks the sockets of every wire before the compiler runs. A wire to a missing socket, between incompatible types, or into a
Gate (which has no inputs) is then refused as `group-type`, *A group wire joins incompatible or missing sockets.* The error's
`node` is `path[0] ?? link.to.node`: for a root-level wire that is the wire's destination node, which may be an ordinary node
rather than an instance; for a wire inside a group it is the outermost instance (`src/graph/groups.ts:111, 164-168`).

**Warnings.** These never stop a compile.

| Code | When | Message |
|---|---|---|
| `unused` | A node does not reach Output. Palettes are exempt. | *\<label\> doesn't reach Output.* (for an unlabelled signal node, for example *sig:value doesn't reach Output.*) |
| `mix-key` | The Mix blend is `adjustable` and the pass also reads a `mix` parameter (directly or as an alias) | *'mix' is both this layer's blend amount and \<Type\>'s own mix: one value serves both.* |

There are no other warnings in this build (`src/graph/compile.ts:256-259, 363-367`).

### 13.4 Preset bounds (`invalid-preset`)

After the chain is assembled, the compiler validates it as a `Preset` (`src/graph/compile.ts:280-285`, `src/preset.ts`). The
message names the layer by its **position in the chain**, not by node id. `preset.layers[0]` is the layer whose Mix sits
directly above Black. Higher indexes are higher in the stack.

| Validator path | Comes from | Rule | Source (in `src/`) |
|---|---|---|---|
| `layers[i].id` | pass node id | not empty | `preset.ts:212-214` |
| `layers[i].blend` | Mix `props.blend` | `replace`, `add`, `max`, `min`, `50/50`, `subtract`, `multiply`, `xor`, `adjustable`, `alpha` | `preset.ts:61-64` |
| `layers[i].opacity` | Mix `inputs.opacity` | 0 to 1 | `preset.ts:221` |
| `layers[i].envelope.*Beats` | Gate `props.envelope` | 0 to 256 each | `preset.ts:146-153` |
| `layers[i].trigger.division` | Gate `props.trigger` | one of the 13 divisions | `preset.ts:157` |
| `layers[i].trigger.euclidN` | Gate | integer 1 to 256 | `preset.ts:158` |
| `layers[i].trigger.euclidK` | Gate | integer 0 to 256, and not above `euclidN` | `preset.ts:159-164` |
| `layers[i].trigger.probability` | Gate | 0 to 1 | `preset.ts:169` |
| `layers[i].trigger.offsetSteps` | Gate | integer −1024 to 1024 | `preset.ts:170` |
| `layers[i].anchor` | Gate `props.anchor` | `start`, `peak`, `end` | `preset.ts:66` |
| `layers[i].palette` | pass `props.palette` (or the wired slot) | `bg`, `primary`, `secondary`, `accent` | `preset.ts:68` |
| `layers[i].resolutionScale` | pass `props.resolutionScale` | 0.05 to 1 | `preset.ts:229` |
| `palette.*` | Palette `props.palette` | see [section 5.4](#54-what-each-kind-stores) | `preset.ts:233-270` |

Message patterns (`src/preset.ts:103-133`):

- *preset.layers[0].resolutionScale must be within [0.05, 1], got 5.*
- *preset.layers[0].opacity must be within [0, 1], got 2.*
- *preset.layers[0].blend is 'screen', which this build does not know. Expected one of: replace, add, max, min, 50/50, subtract,
  multiply, xor, adjustable, alpha.*
- *preset.layers[0].trigger.euclidK (5) exceeds euclidN (4). E(k, n) cannot place more onsets than it has steps.*
- *preset.palette.primary.c must be within [0, 0.5], got 0.9.*
- *… must be an integer, got 2.5.* · *… must be a finite number, got undefined.*

### 13.5 Signal settings messages

Saved performance data on signal nodes is checked before the engine sees it (`src/graph/signals.ts:351-370`). Each failure is
an `invalid-preset` error on that node.

| Node | Message |
|---|---|
| MIDI / OSC control (`sig:control`) | *Choose Live or Playback for this control.* |
| | *The control binding must be a normalized input key.* (not a string, or over 256 characters) |
| | *A recorded lane needs timestamped points.* |
| | *A recorded lane is limited to 32768 points.* |
| | *Recorded points must have increasing media times and values between 0 and 1.* |
| Onset classes, Tempo (`sig:onsets`, `sig:tempo`) | *Choose Auto, Map or Live onset input.* |
| Step lane (`sig:step`) | *A step lane needs exactly 16 on/off steps.* |
| | *Step amount must be between 0 and 1.* |

Other signal node settings are not validated. For example Pulse settings are not range-checked the way a Gate's are.

### 13.6 Group messages

Group problems stop expansion and report one error (`src/graph/groups.ts:110-187`). Problems inside a group are reported on
the outermost instance. A bad root-level wire in a graph that has any instance is reported as `group-type` on the wire's
destination node, which may be an ordinary node (see the note after the table in [13.3](#133-compile-diagnostics)). Full
guidance is in [Groups and AVS](groups-and-avs.md).

| Code | Message |
|---|---|
| `group-missing` | *Group definition 'X' is not in this graph.* |
| `group-recursion` | *Group 'X' recursively contains itself.* |
| `group-limit` | *Group nesting is limited to 16 levels.* · *Expanded graph exceeds 4096 nodes.* |
| `group-interface` | *\<group\>: 'key' is not a declared input.* · *\<group\>: input port names must be nonempty and unique.* (also output) · *\<group\>: 'X' has no inner target.* · *\<group\>: 'X' targets a missing inner node.* · *\<group\>: two interface inputs feed the same inner field.* · *\<group\>: 'X' competes with an inner wire.* · *\<group\>: 'X' is not connected inside.* · *A group binding cannot access prototypes.* · *An interface wire points at a missing node.* · *Group 'X' has no input 'S'.* · *Group 'X' has no connected output 'S'.* |
| `group-type` | *\<group\>: 'X' has an incompatible base value.* · *\<group\>: 'X' does not match its structural field.* · *\<group\>: 'X' has an incompatible inner input.* · *\<group\>: 'X' has an incompatible inner output.* · *A group wire joins incompatible or missing sockets.* |
| `group-structural` | *Group timing and other structural settings cannot be driven per frame.* · *\<group\>: structural fields cannot be driven per frame.* · *\<group\>: 'X' is a structural input.* |
| `group-id` | *Expanded node id 'X' collides. Duplicate the group with fresh identity.* |

Ordinary compile errors raised on nodes inside a group are moved onto the outermost instance. Their `path` lists the instance
chain and then the inner node, for example `["accent", "range"]` (`src/graph/compile.ts:101-111`).

### 13.7 How the editor shows them

In Node Studio, compile errors appear in the editor header chip ("\<n\> error(s) · last good plan still playing";
`src/studio-next/index.ts:215`), as a red
outline and message on the node, as dashed red wires into failing sockets, and in Properties. The previous good result keeps
playing. Compile warnings are recorded but not shown. See [Troubleshooting](troubleshooting.md) and the
[Editor guide](editor-guide.md).

---

## 14. Hashing: URL hashes and seeds

### 14.1 URL hashes

**Writing.** Copy URL puts the current page address with a new hash on the clipboard (`src/studio-next/index.ts:449`):

```
#g1.<base64url of the compact canonical JSON, UTF-8, no "=" padding>
```

base64url uses `A–Z`, `a–z`, `0–9`, `-` and `_` (`src/graph/hash.ts:14-19`). The whole root document goes in, embedded groups
and view included. There is no compression. The address bar itself is not changed.

**Reading** (`src/graph/hash.ts:37-42`):

1. A leading `#` is removed and the rest trimmed. Empty means "no graph".
2. A value starting with `g1.` is decoded and read with `parseGraph`.
3. Anything else is treated as the **legacy** `#<base64url Preset>` form. It is decoded as a preset (version check and
   validation included) and converted with `presetToGraph`. Links shared before Node Studio keep working.

Node Studio reads the hash once, at start-up (`src/studio-next/index.ts:499`). Changing the hash in an open tab does nothing
until you reload. A broken hash shows a notice and the default graph loads.

A function for writing the legacy form exists (`legacyHash`, `src/graph/hash.ts:45-47`) but nothing in the app calls it. Copy URL
always writes `#g1.`.

**Size.** URL hashes grow with the graph:

| Graph | Pretty file | Hash after `#` (`g1.` included) |
|---|---|---|
| The minimal graph in section 3 | — | 1,643 characters |
| `dot-wall-stage-study` (17 nodes, the smallest bank graph) | 17,124 characters | 11,459 characters |
| `rainbow-line-grid-remix` (128 nodes, the largest bank graph) | 89,448 characters | 68,019 characters |

The code has no hard limit. A comment in `src/preset.ts:409-416` puts the practical browser limit for a URL fragment at about
64 KB. The largest bank graph is above that. For large graphs, share the file instead.

### 14.2 Seeds and identity

Randomness in AAAVS is hashed, never drawn from a random-number generator. The graph's `seed` is the root.

| What | Seed | Source |
|---|---|---|
| A layer (pass node) | `hashU32(graph.seed XOR hashString(layer id))` | `src/layers.ts:151-153` |
| A signal node | `hashU32(graph.seed XOR hashString(node id))`, the same formula | `src/graph/signals.ts:345-348` |
| A Gate used as a plain signal | the same formula with the **Gate's** id | `src/graph/drive.ts:49` |
| Probability rolls | `hash2(seed, pulse index)` | `src/layers.ts:247`, `src/graph/signals.ts:153` |

`hashString` is FNV-1a and `hashU32` is a 32-bit integer finaliser (`src/rng.ts:10-27, 58-68`).

What follows from this:

- **Changing `seed` changes every seeded decision**: Random values, probability rolls, and each pass's own seeded detail.
- **Changing a node id changes that node's seed.** Renaming a pass id changes how that layer looks.
- **Changing `label` changes nothing.** Labels never seed.
- **Moving a layer up or down does not change its seed.** Seeds come from the id, not the position (`src/layers.ts:150`).
- **Groups:** inside a group, the seeded id is the expanded id, for example `accent/pulse`. Instances inserted from the
  library, pasted or duplicated use `<instance>/<inner>` ids, so each instance gets its own seeds. A group made with Ctrl+G
  sets `preserveIds: true`, so its nodes keep their old ids and seeds (`src/graph/groups.ts:143, 232`;
  `src/studio-next/model.ts:538-560`).

### 14.3 No checksum

The format has no checksum or content-hash field. Two graphs are the same when their canonical text is the same.

---

## 15. How a graph compiles to the native engine

### 15.1 Pipeline

`compileGraph(graph, { forExport? })` runs these steps in order (`src/graph/compile.ts:97-373`):

1. **Expand groups.** Every group instance is replaced by its body, with namespaced ids and the instance's base values written
   in. The result is a flat graph with no `groups` (`src/graph/groups.ts:110-187`). A graph with no instances is used as is.
2. **Check nodes and wires.** Signal settings, known kinds, one wire per input, no wires into a Gate, real socket names,
   compatible types (`compile.ts:294-329`).
3. **Find Output** and, directly before it, an optional **Post** (`compile.ts:122-136`). Only a Post wired straight into
   Output counts. A Post further down the chain is refused with `branch`. A Post wired to nothing only gets an `unused`
   warning.
4. **Choose the lane.** If the picture root is an AVS preset node, take the AVS lane (15.7). Otherwise take the native lane.
5. **Walk the chain** back from the root through each Mix's `a` input. It must end at Black (`compile.ts:163-181`).
6. **Find the Palette.** Exactly one (`compile.ts:183-188`).
7. **Build one layer per Mix**, from the bottom of the chain to the top (`compile.ts:193-268`).
8. **Read Post values** and Post wires (`compile.ts:270-278`).
9. **Validate the result as a `Preset`** (`compile.ts:280-285`).
10. **Build the drive program**, then the `unused` warnings, then a pass plan (`compile.ts:286-290`).

The native result is `{ ok: true, lane: "native", preset, plan, post, drive, warnings }` (`compile.ts:64-73`).

### 15.2 The shape of a native graph

A native picture is **one chain**. Each Mix stacks one pass on top of everything below it.

Here are the wires of a three-layer graph, where layer 2 is an operator:

```
Black.frame   ──▶ Mix1.a      pass1.frame ──▶ Mix1.b      Gate1.gate ──▶ Mix1.factor
Mix1.frame    ──▶ Mix2.a      pass2.frame ──▶ Mix2.b      Gate2.gate ──▶ Mix2.factor
Mix1.frame    ──▶ pass2.in    (an operator reads the same chain point as its Mix.a)
Mix2.frame    ──▶ Mix3.a      pass3.frame ──▶ Mix3.b      (Mix3.factor unwired: always on)
Mix3.frame    ──▶ Post.in
Post.frame    ──▶ Output.in
```

Rules the chain must follow:

- Each Mix takes the previous Mix (or Black) in `a`, and exactly one pass in `b`.
- Each pass's `frame` output has exactly one wire, into its Mix's `b`.
- An operator or feedback pass also takes `in` from the **same chain point** as its Mix's `a`. This wire is a declaration: the
  renderer always feeds the accumulator.
- Post, if present, sits directly before Output.
- One Output. One Palette.

### 15.3 From nodes to `LayerSpec`

Each Mix in the chain becomes one `LayerSpec` (`src/graph/compile.ts:261-266`, `src/contracts.ts:275-304`):

| `LayerSpec` field | Taken from | When absent |
|---|---|---|
| `id` | the pass node id (after group namespacing) | — |
| `type` | `kind` without the `pass:` prefix | — |
| `family` | pass `props.family`, which must match the real family | the real family |
| `params` | pass `inputs`: numbers, booleans and strings, keys unchanged | `{}` |
| `blend` | Mix `props.blend` | `add` |
| `opacity` | Mix `inputs.opacity` | 1 |
| `trigger`, `envelope`, `anchor` | the Gate wired into `Mix.factor`, field by field | always on (below) |
| `palette` | a Palette wire into `color`, else pass `props.palette` | `primary` |
| `enabled` | pass `props.enabled !== false` | `true` |
| `resolutionScale` | pass `props.resolutionScale`, if a number | 0.5 |

`Preset.name` and `Preset.seed` are the graph's `name` and `seed`. `Preset.palette` is the Palette node's `props.palette`.

**Always on.** With nothing in `Mix.factor`, the layer gets the `ALWAYS_ON` timing: re-armed every bar, instant attack, held
for 256 beats (the validator's maximum), no release, anchor `start`. It stays at exactly 1 (`src/graph/compile.ts:80-85`).

**What `Mix.factor` can be wired to:**

| Source | Effect |
|---|---|
| nothing | always on |
| a Gate node | the Gate's `trigger`, `envelope` and `anchor` become the layer's own timing. One Gate may feed several Mixes; each layer copies it. |
| any other signal | always on, and the signal **multiplies** the layer's opacity every frame |

**Order.** `Preset.layers` follows the chain. The layer whose Mix sits directly above Black is `layers[0]`, and later layers
composite over earlier ones (`src/contracts.ts:375`). The order of the `nodes` and `links` arrays does not change the preset.
It only affects which duplicate is blamed (`two-outputs`, `no-palette`), the order of drive targets and meters, and the order
of `unused` warnings. In the editor those arrays are always in canonical order.

### 15.4 The drive program

Every wire that ends on a layer value or a Post value becomes a **drive target** (`src/graph/compile.ts:41-52`):

| Target kind | Created by a wire into | Per-frame effect |
|---|---|---|
| `param` | any pass socket except `in` and `color` | replaces that parameter key with the signal's number |
| `opacity` | `Mix.opacity` | replaces the layer opacity |
| `gate` | `Mix.factor`, from a source that is not a Gate | multiplies the layer opacity |
| `post` | `Post.bloom`, `exposure`, `vignette` or `grain` | replaces that Post value |

The drive program lists the signal and Gate nodes that feed the targets, in dependency order, plus every other placed signal
and Gate node so their meters work (`src/graph/compile.ts:332-361`). Its `live` flag is true when a **connected** driver reads
live input.

Each frame (`src/graph/drive.ts:41-139`):

1. All program nodes are evaluated once, in order.
2. Writes start again from the compiled **base** preset. Nothing accumulates.
3. `param` targets replace their key. The value is not clamped.
4. Opacity is `clamp(0..1, (driven opacity or base opacity) × every gate factor)`.
5. Layers with no driven socket are restored to base, so a cut wire takes effect on the next frame.
6. A non-finite result becomes 0 at the target.

Drives never change trigger, envelope, anchor, blend, palette, enabled or resolution scale. Details are in
[Signals and modulation](signals-and-modulation.md).

### 15.5 Pass planning

`planStack` groups layers into GPU passes (`src/layers.ts:383-509`). Consecutive sources at the same resolution share one draw
pass. Each operator gets its own pass that swaps the accumulator. Each feedback pass gets its own history pair. The `xor` blend
costs an extra scratch target and composite pass. Render targets = 2 + 2 × feedback layers + scratch.

The plan in the compile result is computed with every layer at full envelope, **including disabled layers**. The editor shows
it in three places: the header status chip (`src/studio-next/index.ts:214`), the pass chips in pass-node footers
(`src/studio-next/index.ts:273`), and the Properties panel's "Compiled" group, which lists each pass that contains the
selected layer (`src/studio-next/index.ts:351`). At runtime the engine plans again every frame from the live stack, skipping
disabled, muted, soloed-out and silent layers (`src/layers.ts:644-665`).

### 15.6 What the Studio does with the result

`engine.loadCompiled` (`src/main.ts:2786-2806`):

- Keeps a copy of the compiled preset as the base, and the drive program.
- Sets the Post values to the Studio defaults **bloom 0.28, exposure 1, vignette 0.7, grain 0.35**, overlaid with the graph's
  Post values. A missing Post key, or no Post node at all, uses the default.
- Rebuilds the layer stack only when the preset or Post values change. A change that only rewires signals swaps the drive
  program live and keeps the layers' trigger state.
- Does not pass the compile-time plan to the renderer.

The editor only hands a result to the engine when it compiles. A failing edit leaves the previous result playing.

### 15.7 The AVS lane

When the picture root is an `avs-preset` node (`src/graph/compile.ts:139-150`):

- A Post in between is refused (`post-on-avs`).
- The bytes must decode and parse (`avs-bytes`).
- No Palette or Black is needed.
- The drive program has **no targets**. Signal nodes still run, for meters only. Nothing in the graph can drive an AVS value.
- The result is `{ ok: true, lane: "avs", bytes, name, avsNode, drive, warnings }`. `name` is `props.name`.

AVS and native layers cannot share one picture (`two-lanes`). See [Groups and AVS](groups-and-avs.md).

---

## 16. Determinism

**What is guaranteed by the code:**

- **The compiler is pure.** No DOM, no GPU, no clock, no randomness (`src/graph/compile.ts:10`). The same graph always gives
  the same result. No file in `src/graph/` uses `Math.random`, `Date` or `performance.now`.
- **Saved text is canonical.** The same graph always gives the same bytes (section 11).
- **Randomness is seeded** from the graph seed and node ids (section 14.2).
- **Signal nodes are stateless.** Each output is a function of the frame's time, beat position, tempo, graph seed, node id,
  node data, and that frame's audio, song map, onsets and controls. No node keeps frame-to-frame history
  (`src/graph/signals.ts:1-11`). Triggers are stored as "the beat of the last firing at or before now".
- **Seeks.** For the drive program, a cold evaluation at time *t* equals continuous playback to *t*, given the same clock. CPU
  checks confirm this for every signal kind (`tools/graph-check.ts:123-133`, `tools/graph-signals-phase3-check.ts`) and for
  every bank graph evaluated in shuffled time order (`tools/video-preset-check.ts:58-62`).

**Determinism classes.** Each signal node has a class (`src/graph/signals.ts:95-99`):

| Class | Meaning | Examples |
|---|---|---|
| `pure` | A function of time, beats and seed | Time, Beat & bar clock, LFO, Random, Math, Pulse, Envelope |
| `map` | Reads the song map. Exact per map revision. | Section, Song features, Onsets/Tempo with source `map` |
| `lane` | Reads a recorded lane or a step pattern saved in the graph | Step lane, MIDI / OSC control in Playback mode |
| `live` | Reads live audio, live onsets or live controls. Not reproducible. | Audio bands, Onsets/Tempo with source `auto` or `live`, Control in Live mode |

`compileGraph(graph, { forExport: true })` refuses a **connected** live driver with `export-live` (`src/graph/compile.ts:75-78,
353-356`). An unconnected live node does not block it. In this build `forExport: true` is passed by the CPU checks
(`tools/graph-check.ts:195`, `tools/graph-signals-phase3-check.ts:33, 42`, `tools/video-preset-check.ts:37, 52`) and by the
VJ bank builder, which compiles every bank graph with it (`tools/node-studio/video-preset-builder.ts:97`). Nothing in `src/`
passes it, so no part of the app does.

**Known gaps (found by reading code, confirmed by a CPU-only probe):**

- **Gate meter versus layer, when probability is below 1.** A Gate evaluated as a plain signal is seeded with the Gate's own id
  (`src/graph/drive.ts:49`). The layer it times is seeded with the pass id (`src/layers.ts:182`). With probability below 1 they
  roll different dice. This affects a Gate wired into a parameter or opacity, and the Gate's meter. It does not affect the
  layer the Gate times through `Mix.factor`.
- **Native Gate timing after a seek.** A layer remembers its last pulse. After a seek it fires only the current pulse, never
  earlier ones (`src/layers.ts:216-220, 278-281`). So a sparse pattern with a long release can be dark right after a seek where
  continuous playback would still show the tail. Always-on layers are unaffected.
- **Without a song map,** the beat clock comes from the live tempo tracker. After a seek it restarts and later jumps when it
  locks. Pure nodes are then "pure given the clock", not seek-exact. See [Signals and modulation](signals-and-modulation.md).

---

## 17. Limits

| Item | Limit | Source |
|---|---|---|
| Format version | 1 | `src/graph/schema.ts:15, 134` |
| `seed` | integer 0 to 4294967295 | `src/graph/schema.ts:177` |
| Output nodes | exactly 1 | `src/graph/compile.ts:122-127` |
| Palette nodes (native lane) | exactly 1 | `src/graph/compile.ts:183-186` |
| Post | at most one that counts, directly before Output | `src/graph/compile.ts:129-136` |
| Lanes per picture | one: AVS or native | `src/graph/compile.ts:172-174` |
| Wires into one input | 1 | `src/graph/compile.ts:307-309` |
| Wires out of a pass `frame` | exactly 1, into a Mix `b` | `src/graph/compile.ts:205-207` |
| Group nesting | 16 levels | `src/graph/groups.ts:14, 127` |
| Expanded nodes | 4096, counted only when the graph has group instances | `src/graph/groups.ts:15, 111, 121` |
| Group version | integer 1 or more | `src/graph/schema.ts:197` |
| Layer opacity | 0 to 1 | `src/preset.ts:221` |
| Layer resolution scale | 0.05 to 1 | `src/preset.ts:229` |
| Envelope attack, hold, release | 0 to 256 beats each | `src/preset.ts:146-153` |
| `euclidN` / `euclidK` / `offsetSteps` | 1–256 / 0–256 and ≤ `euclidN` / −1024–1024, integers | `src/preset.ts:155-173` |
| Palette colour | l 0–1, c 0–0.5, h −360–720, intensity 0–8 | `src/preset.ts:233-244` |
| Recorded control lane | 32768 points; binding up to 256 characters | `src/graph/signals.ts:354-361` |
| Step lane | exactly 16 steps; amount 0 to 1 | `src/graph/signals.ts:366-367` |
| Driven opacity | clamped 0 to 1 each frame | `src/graph/drive.ts:107` |
| Driven parameters and Post values | **not** clamped by the drive | `src/graph/drive.ts:96-98, 113-117` |
| URL hash | no limit in code; about 64 KB in practice per a code comment | `src/preset.ts:409-416` |

**Not limited by the format:** the number of nodes in a graph without group instances, the number of links or frames, string
lengths, and parameter values (passes clamp their own).

Editor limits that are not part of the format: undo keeps 64 steps (`src/studio-next/model.ts:37`), and the editor refuses to
enter more than 16 nested groups (`src/studio-next/model.ts:247`).

---

## 18. Design and build differences

The original design plan (not part of this repository) states intent. The build differs in these format, compile and sharing details:

| Topic | Design | Build |
|---|---|---|
| `groups` | Required on every graph (§2) | Optional, and omitted when empty (`src/graph/schema.ts:87-88, 112`) |
| `meta` | Includes `createdWith` (§2) | Only `migratedFrom` is typed; `meta` is any object, kept as written |
| Node fields | `hiddenSockets` and `enabled` on the node; `props` optional (§2) | Neither field exists and both are dropped on read. `enabled` lives in pass `props.enabled`. `props` is required and defaults to `{}`. |
| Signal kind prefix | `signal:` (for example `signal:map-range`) | `sig:` (`src/graph/signals.ts:183-337`) |
| Group interface | Ports are plain socket declarations | Inputs carry `drivable`, `default` and explicit `targets` (sockets or structural props paths); outputs carry `source` (`src/graph/schema.ts:60-77`) |
| Group input/output | Stored "Group input / Group output" nodes | No such kinds. The editor draws virtual `$in`/`$out` cards inside a group (`src/graph/groups.ts:12-13`). |
| Inner ids | Always `groupNodeId/innerId` | Also `preserveIds` and `runtimeNamespace`, which keep original ids (`src/graph/groups.ts:143, 232`) |
| Load step | "Migrate the version" (§5.1) | Version 1 only, no graph migration (`src/graph/schema.ts:134`) |
| File | `.aaavs.json` "with `graphVersion`" (§7) | The field is `version`. Files are `<name>.aaavs.json` from the editor and `*.graph.json` in the bank. A graph is recognised by its `nodes` array. |
| `.avs` import | Group input → AVS preset node → Output (§7) | AVS node → Output only, seed 0, no Palette (`src/graph/migrate.ts:78-87`) |
| Legacy hash | A plain-stack graph can still be copied as `#<base64url Preset>` (§7) | `legacyHash` exists but nothing calls it. Copy URL always writes `#g1.`. |
| Always on (C7) | Hold 1e6 beats | Hold 256 beats, re-armed every bar (`src/graph/compile.ts:80-85`) |
| `mix` key conflict (C9) | Rejected | Warning `mix-key` only, "one value serves both" (`src/graph/compile.ts:257-259`) |
| Mix `amount` socket | Exists for `adjustable` | Mix sockets are `a`, `b`, `factor`, `opacity` only. The amount is the pass's `mix` parameter. |
| Output | Has a flash-mode field | No props. Flash mode is an engine setting, not saved in the graph. |
| Codes | C6 `source-input`, C7 `gate`, C12 `reload-drive` (§5.2) | None of the three is a diagnostic code in the build. The build adds `type`, `multi-input`, `family`, `no-palette`, `two-outputs` (*A preset has one Output. Remove the extra one.*, `src/graph/compile.ts:124`), `invalid-preset`, `avs-bytes`, `unknown-kind`, `unused` and the `group-*` codes (`src/graph/compile.ts:24-27`). |
| Warnings | Strobe risk, no effect, provisional map, unused | Only `unused` and `mix-key` |
| AVS compile result | Carries `exposed` AVS fields | `{ bytes, name, avsNode, drive, warnings }`; no AVS field can be driven |
| Drive writes | Params, opacity, blend, palette, enabled, resolution scale, anchor, envelope (§5.3) | Params, opacity (and the factor multiply) and Post only (`src/graph/drive.ts:90-139`) |
| Linked base value | What a signal "is added to or scaled from"; the live spec gets "base ∘ signal" | A driven parameter or opacity **replaces** the base for that frame. Only a non-Gate signal on `Mix.factor` multiplies. |
| Stateful nodes | Smooth/Lag replays a bounded window on seek (§5.4) | No stateful signal nodes; all are stateless |
| Offline export (C15) | Refuses live drivers | The `forExport` option exists. Only the CPU check tools and the VJ bank builder (`tools/node-studio/video-preset-builder.ts:97`) use it; the app does not. |
| Vector sockets | X/Y(/Z) folded into one `vector` socket; Separate/Combine nodes | One `signal` socket per axis; no Separate/Combine; links join equal types or bool↔signal only |
| Pass counts | "Sources (37) and operators (26)" | 37 sources, 23 operators and 3 feedback passes (63 types) |
| Message wording | As listed in §5.2 | Several differ, for example *Tile2 isn't in this build.* and *Signal loop through \<label\>. Signals cannot feed themselves.* (section 13.3 has the built wording) |
| Plan check | Plan at full envelope | As designed, and it also includes disabled layers |
