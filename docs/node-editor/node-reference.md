# Node reference

This page lists every node type that Node Studio builds. Nodes are grouped by category. Each entry gives a short description, its ports and a parameter table.

The page describes the build as it is. Where the original design plan (not part of this repository) says something different, the difference is listed only in [Design compared with the build](#design-compared-with-the-build) at the end.

Related pages:

- [README](README.md): what Node Studio is and how the pages fit together.
- [Editor guide](editor-guide.md): the library, canvas, properties panel and keys.
- [Signals and modulation](signals-and-modulation.md): how signal wires drive values every frame.
- [Groups and the AVS node](groups-and-avs.md): subgraphs and classic AVS presets.
- [Graph format](graph-format.md): the `.aaavs.json` file and the compiler rules.
- [Cookbook](cookbook.md) and [Troubleshooting](troubleshooting.md).

## Contents

- [Counts](#counts)
- [Reading this page](#reading-this-page)
- [Structure nodes](#structure-nodes): Black, Palette, Mix, Gate, Post, Output, AVS preset
- [Group nodes](#group-nodes): group instances, boundary cards, Sustain, Accent pulse
- [Signal nodes](#signal-nodes): 12 inputs and 7 math nodes
- [Pass nodes (layers)](#pass-nodes-layers): 63 pass types
  - [Sources](#sources): V2 sources, strange attractors, waveform and spectrum sources, procedural fields
  - [Operators](#operators): V2 operators, classic operators, modern post effects
  - [Feedback passes](#feedback-passes)
- [Design compared with the build](#design-compared-with-the-build)

## Counts

| Category | Node types | Where the kinds come from |
|---|---|---|
| Structure | 6 you can add: Black, Palette, Mix, Gate, Post, Output. Plus the AVS preset node, which only appears when you open an `.avs` file. | `src/graph/catalogue.ts:32-49` |
| Group | One `group:<id>` kind per group definition stored in the graph. 2 built-in groups: Sustain and Accent pulse. | `src/graph/catalogue.ts:55-58, 87-92`; `src/graph/groups.ts:295-301` |
| Signal inputs | 12 | `src/graph/signals.ts:183-337` |
| Signal math | 7 | `src/graph/signals.ts:183-337` |
| Pass sources | 37 | `src/graph/pass-params.generated.ts` |
| Pass operators | 23 | `src/graph/pass-params.generated.ts` |
| Pass feedback | 3 | `src/graph/pass-params.generated.ts` |

One function resolves the sockets of any kind: `kindSockets` (`src/graph/catalogue.ts:54-81`). A kind it does not know returns nothing, and the compiler refuses the graph with `unknown-kind` ("Unknown node kind 'X'.") or, for a `pass:` kind, `unknown-type` ("X isn't in this build.") (`src/graph/compile.ts:296-303`).

## Reading this page

### Kinds and titles

Every node stores a `kind` string in the graph file:

| Kind | Node |
|---|---|
| `black`, `palette`, `mix`, `gate`, `post`, `output` | Structure nodes |
| `avs-preset` | A classic AVS preset |
| `sig:<name>` | A signal node, for example `sig:lfo` |
| `pass:<type>` | A layer pass, for example `pass:phosphor-orbit` |
| `group:<definition id>` | An instance of a group stored in the graph |

The title on a node's header comes from `title()` (`src/studio-next/index.ts:84`):

- A node with a `label` shows its label.
- A pass node without a label shows its node id (for example `phosphor-orbit-2`). Pass types have no separate display name. The header also shows the type id.
- A Mix shows its blend label, for example "Add".
- A Gate shows "Sustain" when its hold is longer than 4 beats, otherwise "Pulse".
- A signal node shows its signal label, for example "Map Range".
- Any other node shows its kind with a capital letter, for example "Post".

Compiler messages name a pass in one of two ways (`src/graph/compile.ts:91-95`):

- By its type id with a capital first letter, in the unknown-type, op-on-source, family and mix-key messages, for example "Scope is a source pass…" (`src/graph/compile.ts:199, 215, 220, 258`).
- By its label, or by its node id when it has no label, in the branch, cycle, non-signal and unused messages: "<id> must composite through a Mix: …", "…put <id> into a Mix first.", "Signal loop through <label>…", "<label> does not produce a signal." and "<label> doesn't reach Output." (`src/graph/compile.ts:177, 213, 339, 342, 365`). A node that is not a pass and has no label is named by its kind.

The node id is the node's **seed identity**. Layer seeds and signal seeds are hashed from the graph seed and the node id. Renaming an id changes the look; changing a label never does. See [Graph format](graph-format.md).

### Socket types

| Type | Carries | Wire colour | Socket shape |
|---|---|---|---|
| `frame` | A picture | gold `#e3b341` (thicker wire) | square |
| `signal` | A number, every frame | grey `#a9aeb5` | circle |
| `trigger` | An event: the beat position of the last firing | green `#7fd36e` | diamond |
| `audio` | Audio (only the AVS node's input; nothing outputs it) | teal `#5fd0c5` | ring |
| `color` | A palette slot | pink `#e7839b` | circle |
| `vector` | A list of numbers (only on group ports) | violet `#9092f0` | circle |
| `bool` | On/off | orange `#f08f5e` | circle |
| `text` | A word, such as a mode name | purple `#c792ea` | small square |

Source: `src/graph/signals.ts:20`, `src/studio-next/style.css:44-52, 217-230`.

Connection rules (`src/graph/catalogue.ts:94-98`, `src/graph/compile.ts:293-329`):

- A wire joins two sockets of the same type. `bool` and `signal` also join each other, both ways.
- A trigger cannot feed a signal input. The compiler says: "A trigger becomes a value through an Envelope."
- Every input takes one wire. Connecting a second wire replaces the first.
- Nothing can be wired into a Gate.
- Text sockets and structural settings cannot be driven. Dropping a wire on one is refused silently: no wire is made and no notice is shown. The model keeps an internal reason in `model.lastError` ("A signal cannot feed a text input." for a signal wire on a text socket, "This setting cannot be driven." for a non-drivable setting), but nothing in the editor displays it (`src/studio-next/model.ts:57-66, 484-488`; `src/studio-next/index.ts:81, 437, 462`). When a graph file already contains a link into a non-drivable setting, the compiler reports `structural-drive` with "<label> can't be driven per frame." (`src/graph/compile.ts:325-326`); a stored signal link into a text socket fails the type check first ("A signal can't feed a text input.", `src/graph/compile.ts:320-322`).
- A wire never overwrites the stored value. It overrides the value per frame. Cut the wire and the stored value returns.

Details are in [Signals and modulation](signals-and-modulation.md).

### Parameter table columns

| Column | Meaning |
|---|---|
| Label | The text on the socket and in the Properties panel. A unit, when there is one, is shown in brackets, for example "Orbit period (bars)". |
| Key | The name stored in the graph file. |
| Type | The socket type: `signal` (a number), `bool` or `text`. Some node settings that are not sockets are marked "setting". |
| Range | The range the node actually uses. A value outside it is clamped (or rounded) when the node uses it. "any" means the node does not clamp it. The editor never clamps what you type; it stores the number as entered. |
| Default | The value used when nothing is stored. |
| Mod. | Yes: a signal wire can drive it every frame. No: it is structural or text. |
| Notes | Aliases, units and quirks. |

Important points about pass parameters:

- A pass parameter with no stored value shows an empty field with the placeholder **auto**. The pass then uses its own default (the Default column) (`src/studio-next/index.ts:90, 99-112`).
- The Properties panel lists unset parameters under a folded "+ N defaults" section. On the canvas they hide behind a "+ N more (defaults)" row. Click that row, or press Ctrl+H, to show them (`src/studio-next/index.ts:264-266, 342`).
- Fields are plain inputs: number fields, checkboxes, text fields and a few selects. There are no sliders.
- Once a field holds a number you cannot set it back to auto. An empty number field is refused with "Enter a finite number." (`src/studio-next/index.ts:100-104`).
- The generated parameter table also records a "default" and a soft range for each key (`src/graph/pass-params.ts:16-30`). The editor does not show either. Where the recorded default differs from the value the pass really uses, the Notes column says so.

### Header colours

Each node's header stripe shows its category (`src/studio-next/index.ts:83`, `src/studio-next/style.css:54-65`):

| Category | Nodes | Colour |
|---|---|---|
| source | Source passes | green `#6fbf8f` |
| operator | Operator passes | amber `#c7a15a` |
| feedback | Feedback passes | purple `#b07cc6` |
| mix | Mix | blue `#7fa3cf` |
| gate | Gate | orange `#d08a5a` |
| input | Signal inputs | pink `#d9728f` |
| math | Signal math | grey `#8f96a3` |
| avs | AVS preset | yellow `#d9c65a` |
| output | Black, Post, Output | light grey `#d8d8d8` |
| palette | Palette | grey `#9aa3ad` |
| group | Group instances | teal `#5fb0a8` |

---

## Structure nodes

Structure nodes build the picture chain. A native graph is one chain, often called the spine:

```
Black → Mix → Mix → … → Mix → Post → Output
          ↑ B    ↑ B          (Post is optional)
        layer   layer
```

Each Mix composites one layer (a pass node) over the picture below it. The Mix directly above Black is the bottom layer. Later Mixes draw on top.

The Nodes tab lists the structure nodes under "Structure" with these button labels: Black, Palette, **Add** (a new Mix, labelled by its default blend), **Sustain** (a new Gate, titled by its default hold), Post and Output (`src/studio-next/index.ts:181`). The Add node search lists them as Black, Palette, Mix, Gate, Post and Output.

### Black

Kind `black`. Title "Black". The start of the picture chain.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `frame` ("Frame") | out | frame | An empty picture. The node body says "The accumulator clears to black each frame." |

Parameters: none.

Rules (`src/graph/compile.ts:163-181`):

- In a native graph, the chain of Mix `a` inputs, walked down from Output, must end at Black. Otherwise: "The picture is one chain that starts at Black. This input must come from the previous Mix (or Black)."
- A graph that plays an AVS preset does not need a Black.

### Palette

Kind `palette`. Title "Palette". Holds the four colours every layer picks from.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `bg` | out | color | Background slot. The output row shows a swatch. |
| `primary` | out | color | |
| `secondary` | out | color | |
| `accent` | out | color | |

Parameters (node setting `palette`, edited in Properties in one group per slot; `src/studio-next/index.ts:348`):

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| l | `palette.<slot>.l` | setting | 0 – 1 | see below | No | OKLCH lightness. |
| c | `palette.<slot>.c` | setting | 0 – 0.5 | see below | No | OKLCH chroma. |
| h | `palette.<slot>.h` | setting | −360 – 720 | see below | No | Hue in degrees. |
| intensity | `palette.<slot>.intensity` | setting | 0 – 8 | see below | No | Above 1 is HDR headroom, which bloom picks up. |
| (name) | `palette.name` | setting | text | `studio` | No | Not editable in the panel. |
| (ramp) | `palette.ramp` | setting | stops `{at 0–1, color}` | empty | No | Stored and validated, sorted by `at`. Not editable in Node Studio. |

The ranges are checked by the preset validator (`src/preset.ts:233-270`). A value outside them stops the graph compiling with an `invalid-preset` error.

A new Palette node copies the settings of the Palette already in the graph. If there is none, it uses the default palette `studio` (`src/studio-next/model.ts:23-30`):

| Slot | l | c | h | intensity |
|---|---|---|---|---|
| bg | 0.02 | 0.01 | 250 | 1 |
| primary | 0.78 | 0.18 | 205 | 2 |
| secondary | 0.7 | 0.2 | 320 | 1.5 |
| accent | 0.9 | 0.15 | 80 | 2.5 |

Rules (`src/graph/compile.ts:183-188, 223-230`):

- A native graph needs exactly one Palette. With none: "Add a Palette node: every layer colour is one of its slots." With two or more: "A preset has one Palette. Remove the extra one."
- Wiring a Palette output into a pass's `color` socket sets that layer's colour slot. Only a Palette can feed `color`. Anything else is refused: "Layer colour is a palette slot; the renderer can't take a computed colour."
- A Palette is never reported as unused.

### Mix

Kind `mix`. The title is the blend label, for example "Add". Composites one layer over the picture below it.

| Port | Direction | Type | Default | Mod. | Notes |
|---|---|---|---|---|---|
| `a` ("A · under") | in | frame | — | No | The picture so far: the previous Mix, or Black. |
| `b` ("B · layer") | in | frame | — | No | The layer: a pass node's `frame`. |
| `factor` ("Gate") | in | signal | 1 | Yes | Layer timing. See below. |
| `opacity` ("Opacity") | in | signal | 1 | Yes | Layer opacity. |
| `frame` ("Frame") | out | frame | — | — | The composited picture. |

The node body shows a "Mode" row with the blend label.

Parameters:

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Blend | `blend` (setting) | setting | the 10 modes below | `add` | No | Select in Properties › Composite. |
| Opacity | `opacity` | signal | 0 – 1 | 1 | Yes | The validator rejects stored values outside 0 – 1. A driven value is clamped to 0 – 1. |
| Gate | `factor` | signal | — | 1 | Yes | The stored number is ignored by the compiler. Only a wire matters. |

Blend modes (`src/blend.ts:186-340`):

| Key | Label | What it does |
|---|---|---|
| `replace` | Replace | Overwrites everything underneath. |
| `add` | Add | Accumulates light. The default for anything glowing. |
| `max` | Lighten | Keeps whichever side is brighter. Adds without blowing out. |
| `min` | Darken | Keeps whichever side is darker. Cuts holes in what is underneath. |
| `50/50` | 50/50 | Equal parts layer and frame. |
| `subtract` | Subtract | Darkens the frame by the layer. |
| `multiply` | Multiply | Uses the layer as a mask on the frame. |
| `xor` | XOR | Bitwise interference between layer and frame. It reads the frame underneath, so it costs an extra scratch target and an extra composite pass. |
| `adjustable` | Adjustable | Crossfade with the amount exposed as a parameter. The amount is the pass's own `mix` value, clamped to 0 – 1, 0.5 when unset (`src/layers.ts:51-58`). |
| `alpha` | Alpha | Normal source-over compositing. |

How `factor` works (`src/graph/compile.ts:232-244`, `src/graph/drive.ts:90-111`):

- **Unwired**: the layer is always on. It uses the always-on timing: pulse every bar, E(1,1), probability 1, offset 0, attack 0, hold 256 beats, release 0, anchor start (`src/graph/compile.ts:80-85`).
- **Wired from a Gate** (or a group whose output comes from a Gate, such as Sustain): the Gate's pulse, envelope and anchor become the layer's own timing. One Gate can feed several Mixes. Each layer copies it.
- **Wired from any other signal**: the layer stays always on, and its opacity is multiplied by that signal every frame. The result is clamped to 0 – 1.

When the Properties panel shows a Mix (or the pass that feeds it), the **Composite** group has: Blend, Opacity, and, for the pass, Colour (palette slot) and Resolution (`resolutionScale`). When the blend is Adjustable, an extra field "Amount · params.mix" writes the pass's `mix` value (`src/studio-next/index.ts:357`).

Rules (`src/graph/compile.ts:163-217, 256-259`):

- `a` must come from the previous Mix or Black. Missing: "This Mix has nothing under it. Link A from the previous Mix (or Black)."
- `b` must come from a pass node. Missing: "This Mix has no layer: link a source or effect into B." Wrong kind: "B must be a layer (a source or an effect), not another part of the chain."
- A pass's `frame` output must feed exactly one Mix: "A layer composites once. Duplicate the node (Shift+D) to use it twice."
- Warning `mix-key`: blend is Adjustable and the pass has its own `mix` key, or reads `mix` as an alias. One value then serves both. The passes affected are kaleidoscope, tile and the nine modern post effects (key `mix`), and diffraction, riso, edgeflow and lensfield (alias `mix`). Warnings are not shown in the editor.

### Gate

Kind `gate`. Title "Sustain" when the hold is longer than 4 beats, otherwise "Pulse". A Gate is the timing of a layer: a Euclidean pulse grid, a seeded probability and an attack, hold, release envelope measured in beats.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `gate` ("Gate") | out | signal | The envelope value, 0 – 1. |

A Gate has no inputs. Any wire into a Gate is refused: "Pulse division and pattern set the layer's grid and can't change per frame. Drive opacity or the gate's envelope instead." (`src/graph/compile.ts:310-313`).

Parameters (node settings; `src/preset.ts:149-170`, `src/contracts.ts:219-262`). A new Gate, and every Gate made by adding a layer, starts with the always-on values in the Default column.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Pulse | `trigger.division` | setting | a division name (table below) | `bar` | No | Length of one pulse step. |
| Euclid k / n | `trigger.euclidK`, `trigger.euclidN` | setting | k: integer 0 – 256, at most n; n: integer 1 – 256 | 1, 1 | No | One row with two number fields (aria-labels `euclidK` and `euclidN`, `src/studio-next/index.ts:358`). k is the pulses per pattern, n the steps per pattern. |
| Probability | `trigger.probability` | setting | 0 – 1 | 1 | No | Each pulse fires with this chance, seeded, so the same graph gives the same result. |
| Offset steps | `trigger.offsetSteps` | setting | integer −1024 – 1024 | 0 | No | Rotates the pattern. |
| A · H · R (beats) | `envelope.attackBeats`, `holdBeats`, `releaseBeats` | setting | 0 – 256 each | 0, 256, 0 | No | Exponential curves (curve 5) that reach 0 and 1 exactly. Attack 0 is instant (`src/layers.ts:109-145`). |
| Lands on | `anchor` | setting | `start`, `peak`, `end` | `start` | No | Look-ahead. `start`: the envelope starts on the pulse. `peak`: it peaks on the pulse (leads by the attack). `end`: it ends on the pulse (leads by the whole envelope) (`src/contracts.ts:465-471`). |

The node body sums the pulse settings up in one line, "Pulse <division> · E(k,n) · p <probability>" (`src/studio-next/index.ts:267`).

Bad values stop the graph compiling with an `invalid-preset` error, for example "preset.layers[0].trigger.euclidK (5) exceeds euclidN (4). E(k, n) cannot place more onsets than it has steps."

Divisions (`src/clock.ts:84-101`). The beat lengths assume 4 beats per bar; `bar` is always 4 beats, whatever the song's meter.

| Name | Beats | Name | Beats |
|---|---|---|---|
| `1/64` | 0.0625 | `2bar` | 8 |
| `1/32` | 0.125 | `4bar` | 16 |
| `1/16` | 0.25 | `1/8T` | 1/3 |
| `1/8` | 0.5 | `1/16T` | 1/6 |
| `beat` | 1 | `1/4quint` | 0.2 |
| `half` | 2 | `1/8dot` | 0.75 |
| `bar` | 4 | | |

The node body shows "Pulse <division> · E(k,n) · p <probability>", "A · H · R … beats", "Lands on" and a plot of the envelope. The Properties panel has a **Gate** group with the same fields as editable controls (`src/studio-next/index.ts:267, 358`).

Two uses:

- **On a Mix `factor`**: the Gate becomes the layer's own timing. See [Mix](#mix).
- **As a plain signal** into any signal input: it is evaluated every frame as the envelope value, with the anchor look-ahead (`src/graph/drive.ts:30-39`). Its seed comes from the Gate's node id, while the layer's own pulse uses the pass's id. With probability below 1, the two can roll different results, so the Gate's meter can disagree with what the layer does.

### Post

Kind `post`. Title "Post". The display-space finish: bloom, exposure, vignette and grain on the final picture.

| Port | Direction | Type | Default | Mod. | Notes |
|---|---|---|---|---|---|
| `in` ("Picture") | in | frame | — | No | The top of the chain. |
| `bloom` ("Bloom") | in | signal | auto | Yes | |
| `exposure` ("Exposure") | in | signal | auto | Yes | |
| `vignette` ("Vignette") | in | signal | auto | Yes | |
| `grain` ("Grain") | in | signal | auto | Yes | |
| `frame` ("Frame") | out | frame | — | — | Must go to Output. |

Parameters. Unset values show "auto" and use the host defaults (`src/main.ts:181-186, 2802`). The present shader does the work (`src/shaders/present.wgsl`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Bloom | `bloom` | signal | any | 0.28 | Yes | Adds a 12-tap ring of samples, 9 px out, above a threshold of 0.6. Off at 0.001 or less. |
| Exposure | `exposure` | signal | any | 1 | Yes | Multiplies the picture before the vignette and the tone curve. |
| Vignette | `vignette` | signal | any | 0.7 | Yes | Darkens the edges. 0 is off, 1 is the full vignette. |
| Grain | `grain` | signal | any | 0.35 | Yes | Noise added after tone mapping. Off at 0.001 or less. |

Rules (`src/graph/compile.ts:129-140`):

- Only a Post directly before Output counts. Its `in` must be linked: "Post has no picture: link its input from the chain." A Post anywhere else is a chain error.
- A Post is refused on an AVS preset: "Post has no effect on AVS presets yet. Remove it."
- Without a Post node, all four host defaults apply.

### Output

Kind `output`. Title "Output". The end of the graph: what reaches it is what plays.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `in` ("Picture") | in | frame | From Post, from the last Mix, or from an AVS preset node. |

Parameters: none are stored in the graph. The node body shows "Flash <mode>". Properties has a **Photosensitivity** group with a "Flash mode" select (`limit`, `strict`, `off`). This sets the engine's flash limiter, not the graph, and is remembered by the browser (`src/studio-next/index.ts:349`). The panel note says: "Flash limiting reduces large flashes. It cannot guarantee a safe picture. Stop watching if you feel unwell. Projector protection stays on."

Rules (`src/graph/compile.ts:122-127`):

- Exactly one Output. With none: "Nothing reaches Output: add an Output node." With two: "A preset has one Output. Remove the extra one."
- Output `in` unlinked: "Nothing reaches Output."
- What feeds Output decides the lane. An AVS preset node plays on the AVS lane. Anything else plays the native chain.

### AVS preset

Kind `avs-preset`. The title is the preset name. Holds one classic Winamp AVS preset as its original bytes.

| Port | Direction | Type | Mod. | Notes |
|---|---|---|---|---|
| `audio` ("Audio") | in | audio | No | Cannot be connected: no node outputs `audio`. The AVS player takes its audio from the engine. |
| `frame` ("Frame") | out | frame | — | Wire it to Output. |

Parameters (node settings, not editable as fields; `src/graph/avs-node.ts:29-36`):

| Key | Type | Notes |
|---|---|---|
| `name` | text | The preset name used by the AVS player. Set when the file is opened. |
| `bytes` | text | The whole `.avs` file as base64. The bytes are the source of truth. |
| `recordIds` | list of numbers | One stable id per record, in order, so edits can follow a record through a reorder. |
| `nextId` | number | The next record id. |

You cannot add an AVS node from the library or the Add search. It appears when you open an `.avs` file or an AVS library entry (`src/graph/migrate.ts:77-87`). The graph is then just the AVS node and an Output.

The node body shows "<n> B · <n> records" and an "Enter ordered stack" button. Properties has an **AVS bytes** group with Bytes, Records and the buttons Enter stack, Save .avs and Add to My AVS (`src/studio-next/index.ts:270, 350`).

Rules (`src/graph/compile.ts:139-150, 172-174`):

- The AVS node must be the whole picture. AVS and native layers in one picture are refused: "An AVS preset and native layers can't share one picture yet: the renderer runs one lane at a time. Cue the other as its own preset."
- The bytes must decode: "This AVS preset cannot be read: <reason>".
- No Post.
- Signal nodes in an AVS graph still run and show meters, but they drive nothing.

Editing the record stack is covered in [Groups and the AVS node](groups-and-avs.md).

---

## Group nodes

### Group instance

Kind `group:<definition id>`. The title is the instance label, which is the group's name when it is created. A group packs a subgraph into one node. The definition is stored inside the graph file, so a graph always carries the groups it uses.

Ports: the definition's declared interface (`src/graph/catalogue.ts:87-92`, `src/graph/schema.ts:60-77`).

| Port part | Meaning |
|---|---|
| Input `name`, `label`, `type` | One input socket per declared input. |
| Input `drivable` | True: "Live", a signal wire can drive it. False: "Structural", it only takes a stored value. |
| Input `default` | The value a new instance stores. Shown on the socket when it is a number. |
| Input `targets` | Inner sockets, or inner settings (a props path such as the Gate's hold), that receive the value. |
| Output `name`, `label`, `type`, `source` | One output socket per declared output, fed by an inner output. |

Parameters: the values of the declared inputs, stored on the instance. Edit them on the node body or in Properties › Inputs. A structural input cannot take a wire.

Instance settings (props):

| Key | Meaning |
|---|---|
| `groupVersion` | The definition version at creation. Written but not read. |
| `preserveIds` | True for groups made with Ctrl+G. Inner nodes keep their ids, so their seeds do not change. |
| `runtimeNamespace` | Set when a parent group is ungrouped, so inner ids stay the same. |
| `libraryGroup` | The library group it was inserted from, used by "Update from library". |

The node body has an "Enter group" button and "v<version> · <n> inner nodes" (`src/studio-next/index.ts:271`).

Limits (`src/graph/groups.ts:14-15`): nesting up to 16 levels, at most 4096 nodes after expansion, no recursion.

### Group input and Group output

While you are inside a group, the canvas draws two cards that are not stored as nodes (`src/graph/groups.ts:12-13`):

| Card | Id | Sockets |
|---|---|---|
| "Group input" | `$in` | One output per declared input. |
| "Group output" | `$out` | One input per declared output. |

Both carry the note "Declared ports · Ctrl+E exposes a socket". Wiring from or to them binds the interface.

### Built-in group: Sustain

Id `sustain`, version 1. Wraps one Gate (pulse E(1,1), probability 1, offset 0, anchor `start`). Wire its `gate` output into a Mix `factor` and it becomes that layer's timing (`src/graph/groups.ts:295-301`).

| Port | Direction | Type | Default | Mod. | Notes |
|---|---|---|---|---|---|
| `division` ("Division") | in | text | `2bar` | No | Structural. Sets the Gate's pulse division. |
| `attack` ("Attack (beats)") | in | signal | 0 | No | Structural. |
| `hold` ("Hold (beats)") | in | signal | 8.5 | No | Structural. |
| `release` ("Release (beats)") | in | signal | 2 | No | Structural. |
| `gate` ("Gate") | out | signal | — | — | The inner Gate's output. |

In the editor, a wire dropped on one of these inputs is refused silently: no wire is made and no message appears. The model's internal reason is "This setting cannot be driven." for Attack, Hold and Release (the group inputs have `drivable: false`, `src/graph/groups.ts:295`, passed through at `src/graph/catalogue.ts:87-92`) and "A signal cannot feed a text input." for Division; neither is displayed (`src/studio-next/model.ts:57-66, 484-488`; `src/studio-next/index.ts:462`).

A graph file that already stores such a wire fails to compile when the groups are expanded: a wire into `attack`, `hold` or `release` gives `group-structural`, "Group timing and other structural settings cannot be driven per frame." (`src/graph/groups.ts:171`), and a signal wire into `division` gives `group-type`, "A group wire joins incompatible or missing sockets." (`src/graph/groups.ts:168`).

### Built-in group: Accent pulse

Id `accentPulse`, version 1. The same shape as Sustain with short, beat-length timing.

| Port | Direction | Type | Default | Mod. | Notes |
|---|---|---|---|---|---|
| `division` ("Division") | in | text | `beat` | No | Structural. |
| `attack` ("Attack (beats)") | in | signal | 0.02 | No | Structural. |
| `hold` ("Hold (beats)") | in | signal | 0.12 | No | Structural. |
| `release` ("Release (beats)") | in | signal | 0.55 | No | Structural. |
| `gate` ("Gate") | out | signal | — | — | |

More on making, entering and saving groups: [Groups and the AVS node](groups-and-avs.md).

---

## Signal nodes

Signal nodes make numbers and triggers from time, the song and audio. They are evaluated once per frame on the CPU, before the layers update. Their outputs drive pass parameters, Mix opacity and factor, Post values and group inputs.

Shared rules (`src/graph/signals.ts:1-11`, `src/graph/catalogue.ts:75-78`, `src/graph/drive.ts:41-78`):

- Every signal node is stateless. Its output depends only on the time, the beat position, the graph seed, the node id, its settings and the frame's audio. A seek lands on the same value that continuous playback would reach.
- Every input socket on a signal node can be driven. An unwired input uses its stored number, then a stored boolean as 1 or 0, then the socket default.
- **Settings** (node props) are static. They cannot be driven. Edit them on the node body or in Properties › Signal settings. Selects come from `SIGNAL_PROP_OPTIONS` (`src/graph/signals.ts:66-71`).
- A trigger is stored as "the beat of the last firing". Meters show a trigger as fired (●) for a quarter beat after it fires.
- The per-node seed is `hashU32(graphSeed ^ hashString(nodeId))` (`src/graph/signals.ts:345-348`).
- The library lists signal nodes under "Signals · inputs" and "Signals · math". The Add search shows them as "Input · <label> · <class>" or "Math · <label> · <class>".

Each node shows a **determinism class** chip (`src/graph/signals.ts:94-99`):

| Class | Meaning |
|---|---|
| `pure` | A function of musical time and seed. Seek-exact. |
| `map` | Reads the song map. Exact for one map revision. Reads 0 or −1 where the map does not cover the time. A "provisional map" chip shows whenever the song map is not complete: no song or engine yet (`idle`), `cache-lookup`, `scanning`, `live` or a failed scan (`error`) (`src/studio-next/index.ts:272`, `src/song-map/session.ts:16`). |
| `lane` | Reads a recorded control lane or a step pattern. Seek-exact. |
| `live` | Reads live audio, live onsets, live controls or the live tempo tracker. Not reproducible. The compiler refuses live drivers for an offline export (`export-live`). |

The library chip shows the node's fixed class. The chip on a placed node follows its settings: MIDI / OSC control is `lane` in playback mode, and Onset classes and Tempo are `map` when their source is `map`.

### Signal inputs

#### Value

Kind `sig:value`. Class pure. A constant you can type, or a relay for a wire.

| Port | Direction | Type | Default | Notes |
|---|---|---|---|---|
| `value` ("Value") | in | signal | 0 | |
| `value` ("Value") | out | signal | — | Equals the input. |

Settings: none.

#### Time

Kind `sig:time`. Class pure. The transport clock.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `seconds` ("Seconds") | out | signal | Audio-clock seconds. |
| `beats` ("Beats") | out | signal | Continuous beat position. |
| `bars` ("Bars") | out | signal | The song map's bar position where the map covers the time, else beats ÷ 4. |

Settings: none.

#### Beat & bar clock

Kind `sig:clock`. Class pure. Phases and counters of the beat grid.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `phase` ("Phase") | out | signal | 0 – 1 ramp over one `division`, counted from beat 0. |
| `beatInBar` ("Beat in bar") | out | signal | From the song map (fractional) where covered, else floor(beats) mod 4 (whole numbers). |
| `bar` ("Bar") | out | signal | Whole bar number, from the map or beats ÷ 4. |
| `bpm` ("Tempo") | out | signal | The current tempo. |
| `barPhase` ("Bar phase") | out | signal | 0 – 1 through the bar, from the map or beats ÷ 4. |
| `beatPhase` ("Beat phase") | out | signal | 0 – 1 through the beat. |

| Setting | Values | Default | Notes |
|---|---|---|---|
| `division` | any division name ([table](#gate)) | `beat` | Only affects `phase`. |

`phase` uses the fixed 4-beat bar grid from beat 0. `bar`, `beatInBar` and `barPhase` follow the song map's downbeats and meter. With a 3/4 map, or a first downbeat that is not on beat 0, the two disagree.

#### Pulse

Kind `sig:pulse`. Class pure. A Euclidean trigger on the beat grid.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `trigger` ("Trigger") | out | trigger | Fires on each active step. |

| Setting | Values | Default | Notes |
|---|---|---|---|
| `division` | any division name | `beat` | Step length. An unknown name counts as one beat. |
| `euclidK` | number, rounded, at least 0 | 1 | Pulses per pattern. |
| `euclidN` | number, rounded, at least 1 | 1 | Steps per pattern. |
| `probability` | 0 – 1 | 1 | Seeded chance per pulse. |
| `offsetSteps` | number, rounded | 0 | Rotates the pattern. |

These settings are not checked by the validator, unlike the Gate's. The node looks back at most 512 steps; a pattern that has not fired in that window counts as never fired (`src/graph/signals.ts:135-157`). Feed it into an [Envelope](#envelope) to get a value.

#### Audio bands

Kind `sig:audio`. Class live. The live audio analysis of the current frame.

| Port | Direction | Type | Range | Notes |
|---|---|---|---|---|
| `sub` ("Sub") | out | signal | 0 – 1 | Below 80 Hz |
| `low` ("Low") | out | signal | 0 – 1 | 80 – 250 Hz |
| `mid` ("Mid") | out | signal | 0 – 1 | 250 – 2000 Hz |
| `high` ("High") | out | signal | 0 – 1 | 2 – 8 kHz |
| `air` ("Air") | out | signal | 0 – 1 | 8 – 20 kHz |
| `level` ("Level") | out | signal | 0 – 1 | Overall loudness. |
| `beat` ("Beat") | out | signal | 0 – 1 | Jumps on each detected onset, then decays. |
| `pan` ("Pan (+right)") | out | signal | −1 – 1 | Positive is right. |
| `width` ("Width") | out | signal | 0 – 1 | Stereo width. |
| `centroid` ("Centroid") | out | signal | 0 – 1 | Spectral centroid (brightness), normalised. |
| `flatness` ("Flatness") | out | signal | 0 – 1 | Noisiness. |

Settings: none. With no audio, every output is 0. Band edges and smoothing are described in [Signals and modulation](signals-and-modulation.md).

#### Section

Kind `sig:section`. Class map. Where you are in the song's sections.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `role` ("Role") | out | signal | 0 intro, 1 groove, 2 break, 3 build, 4 drop, 5 breakdown, 6 outro; −1 with no map. The meter shows the role name. |
| `index` ("Section index") | out | signal | Section number, or −1. |
| `energy` ("Energy") | out | signal | 0 – 1, or 0. |
| `progress` ("Progress") | out | signal | 0 – 1 through the section, or 0. |
| `timeToNext` ("Next boundary (s)") | out | signal | Seconds to the next section start. 0 with no map and in the last section. |
| `boundary` ("Boundary") | out | trigger | Fires at each section start. |

Settings: none. Needs a song map that covers the time.

#### Song features

Kind `sig:feature`. Class map. Feature curves from the song map, interpolated at the map's frame rate.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `rms` | out | signal | Loudness. |
| `low`, `mid`, `high` | out | signal | Band energy. |
| `drums`, `bass`, `vocal`, `other` | out | signal | Approximations from harmonic/percussive separation, not real stems. |

Settings: none. Each curve is 0 – 1. Every output is 0 without a covering map.

#### Onset classes

Kind `sig:onsets`. Class live, or map when the source is `map`. Triggers for detected hits.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `kick` ("Kick") | out | trigger | |
| `snare` ("Snare") | out | trigger | |
| `hat` ("Hat") | out | trigger | |
| `tonal` ("Tonal") | out | trigger | From the map's vocal onsets, or the live tonal class. |
| `any` ("Any") | out | trigger | The latest of the four. |
| `strength` ("Strength") | out | signal | The latest onset's strength for a quarter beat after it, else 0. |

| Setting | Values | Default | Notes |
|---|---|---|---|
| `source` | `auto`, `map`, `live` | `auto` | `auto`: the map where it covers the time, else the live detector. `map`: the map only, never live. `live`: the live detector only. |

#### Tempo

Kind `sig:tempo`. Class live, or map when the source is `map`.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `bpm` ("BPM") | out | signal | The map's local tempo where covered, else the live tempo. 0 for `map` with no map. |
| `locked` ("Locked") | out | signal | 1 or 0. Always 1 on the map. |
| `confidence` ("Confidence") | out | signal | The map's tempo confidence, or the tracker's. |

| Setting | Values | Default |
|---|---|---|
| `source` | `auto`, `map`, `live` | `auto` |

With `live`, `bpm` still follows the map where the map covers the time, because the engine's own tempo does. Only `locked` and `confidence` come from the tracker.

#### MIDI / OSC control

Kind `sig:control`. Class live, or lane in playback mode. A hardware controller, live or recorded.

| Port | Direction | Type | Default | Notes |
|---|---|---|---|---|
| `fallback` ("Fallback") | in | signal | 0 | Used when the control has no value yet, and before the first recorded point. |
| `value` ("Value") | out | signal | — | 0 – 1 from the controller. |
| `gate` ("Gate") | out | signal | — | 1 while `value` is above 0, else 0. |

| Setting | Values | Default | Notes |
|---|---|---|---|
| `binding` | text, at most 256 characters | `midi:cc:1:1` | Control key, for example `midi:cc:<channel>:<cc>`, `midi:note:<channel>:<note>`, `osc:cc:0:<address>`. Set by Learn. |
| `bindingLabel` | text | — | Optional readable name, set by Learn. |
| `mode` | `live`, `playback` | `live` | Live reads the controller. Playback replays the recorded lane. |
| `lane` | `{points: [{time, value}]}` | empty | Recorded take: up to 32768 points, increasing media times, values 0 – 1. |

In playback the value holds each point until the next one and is clamped to 0 – 1. In live mode the fallback is not clamped. The Properties panel has Learn, Arm record, Playback, Live and Clear take (`src/studio-next/index.ts:319`). Malformed settings stop the compile with messages such as "A recorded lane is limited to 32768 points." (`src/graph/signals.ts:351-363`).

#### Step lane

Kind `sig:step`. Class lane. A 16-step pattern, one bar long.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `gate` ("Gate") | out | signal | 1 on an active step, else 0. |
| `amount` ("Amount") | out | signal | `gate` × the `amount` setting. |
| `step` ("Step") | out | signal | Current step, 0 – 15. |
| `trigger` ("Trigger") | out | trigger | The last active step. |

| Setting | Values | Default | Notes |
|---|---|---|---|
| `steps` | exactly 16 on/off values | on at steps 1, 5, 9 and 13 | Edited in the step grid in Properties. |
| `amount` | 0 – 1 | 1 | |

Sixteen steps span one bar: the song map's bar and meter where covered, else 4 beats. Step 1 sits on the downbeat (`src/sequencer/control-lane.ts:23-29`).

#### Seed

Kind `sig:seed`. Class pure.

| Port | Direction | Type | Notes |
|---|---|---|---|
| `value` ("Value") | out | signal | This node's seed as a whole number from 0 to 4294967295. Not scaled to 0 – 1. |

Settings: none. It changes when the graph seed or the node id changes.

### Signal math

#### LFO

Kind `sig:lfo`. Class pure. A bar-locked wave.

| Port | Direction | Type | Default | Notes |
|---|---|---|---|---|
| `periodBars` ("Period (bars)") | in | signal | 1 | Length of one cycle. 0 or less outputs 0. |
| `phase` ("Phase") | in | signal | 0 | Offset in cycles. |
| `value` ("Value") | out | signal | — | 0 – 1. |

| Setting | Values | Default | Notes |
|---|---|---|---|
| `shape` | `sine`, `triangle`, `saw`, `square` | `sine` | sine = 0.5 − 0.5·cos, starting at 0; triangle rises then falls; saw ramps 0 → 1; square is 1 for the first half. |

The cycle is counted from bar 0: the song map's bars where covered, else beats ÷ 4. Driving `periodBars` makes the phase jump, because the LFO keeps no history.

#### Random (seeded)

Kind `sig:random`. Class pure. Sample and hold.

| Port | Direction | Type | Default | Notes |
|---|---|---|---|---|
| `periodBeats` ("Hold (beats)") | in | signal | 1 | How long each value holds. 0 or less outputs 0. |
| `value` ("Value") | out | signal | — | 0 up to (not including) 1. |

Settings: none. The value is a hash of the node seed and the hold step. It changes with the graph seed or the node id, never between runs.

#### Map Range

Kind `sig:map-range`. Class pure. Linear rescale.

| Port | Direction | Type | Default |
|---|---|---|---|
| `value` ("Value") | in | signal | 0 |
| `fromMin` ("From min") | in | signal | 0 |
| `fromMax` ("From max") | in | signal | 1 |
| `toMin` ("To min") | in | signal | 0 |
| `toMax` ("To max") | in | signal | 1 |
| `result` ("Result") | out | signal | — |

| Setting | Values | Default | Notes |
|---|---|---|---|
| `clamp` | on/off | on | On: the input position is clamped to the from-range first. |

When From min equals From max, the result is To min. Set To min above To max to invert. The Driver panel shows a "Range" from the nearest Map Range in a chain.

#### Math

Kind `sig:math`. Class pure. Two-input arithmetic.

| Port | Direction | Type | Default |
|---|---|---|---|
| `a` ("A") | in | signal | 0 |
| `b` ("B") | in | signal | 1 |
| `result` ("Result") | out | signal | — |

| Setting | Values | Default |
|---|---|---|
| `op` | `add`, `subtract`, `multiply`, `divide`, `min`, `max`, `power`, `modulo`, `abs`, `sine`, `greater`, `less` | `multiply` |

Notes (`src/graph/signals.ts:166-179`): `divide` and `modulo` give 0 when B is 0. `modulo` is floored. `abs` and `sine` use A only; `sine` is sin(2π·A), from −1 to 1. `greater` and `less` give 1 or 0. A result that is not a finite number passes on through the chain and becomes 0 only where it reaches a target.

#### Clamp

Kind `sig:clamp`. Class pure.

| Port | Direction | Type | Default |
|---|---|---|---|
| `value` ("Value") | in | signal | 0 |
| `min` ("Min") | in | signal | 0 |
| `max` ("Max") | in | signal | 1 |
| `result` ("Result") | out | signal | — |

Settings: none.

#### Switch

Kind `sig:switch`. Class pure. Picks a number from a list.

| Port | Direction | Type | Default | Notes |
|---|---|---|---|---|
| `index` ("Index") | in | signal | 0 | Rounded and clamped to the list. |
| `value` ("Value") | out | signal | — | The chosen case. |

| Setting | Values | Default | Notes |
|---|---|---|---|
| `cases` | a list of numbers, typed as a comma list | `0, 1` | An empty list, or a case that is not a number, gives 0. |

Section `role` −1 (no map) picks the first case.

#### Envelope

Kind `sig:envelope`. Class pure. Turns a trigger into a value.

| Port | Direction | Type | Default | Notes |
|---|---|---|---|---|
| `trigger` ("Trigger") | in | trigger | — | From Pulse, Onset classes, Section boundary or Step lane. |
| `attack` ("Attack (beats)") | in | signal | 0.02 | |
| `hold` ("Hold (beats)") | in | signal | 0 | |
| `release` ("Release (beats)") | in | signal | 0.5 | |
| `value` ("Value") | out | signal | — | 0 – 1. |

Settings: none. The curves are the same exponential curves as the Gate's. The output is 0 before the trigger first fires and when the trigger input is not wired.

---

## Pass nodes (layers)

A pass node is one layer of the native picture: a source that draws, an operator that transforms the picture so far, or a feedback pass with its own history.

### What every pass node has

Ports (`src/graph/catalogue.ts:62-74`):

| Port | Direction | Type | Mod. | Notes |
|---|---|---|---|---|
| `in` ("Picture so far") | in | frame | No | Operators and feedback passes only. Must come from the same spine point as the layer's Mix `a`. |
| `color` ("Colour") | in | color | No | The palette slot. Pick a slot in Properties › Composite, or wire a Palette output. |
| one socket per parameter | in | `signal`, `bool` or `text` | number and bool: Yes; text: No | Listed in each pass's table below, in this order. |
| `frame` ("Frame") | out | frame | — | Must feed exactly one Mix `b`. |

Each parameter has its own socket, X and Y included. A parameter that is a number becomes a `signal` socket, a boolean a `bool` socket and a word a `text` socket.

Layer settings, stored in the pass node's props (`src/graph/compile.ts:218-224, 261-266`):

| Label | Key | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|
| Family (read-only, in Node identity) | `family` | must equal the pass's family | the pass's family | No | A mismatch is refused: "Scope is a source pass; the renderer refuses it as 'operator'." |
| P (power) button | `enabled` | on/off | on | No | Off disables the layer. Saved and undoable. |
| Colour | `palette` | `bg`, `primary`, `secondary`, `accent` | `primary` | No | Many passes ignore it (listed below). |
| Resolution | `resolutionScale` | 0.05 – 1 | 0.5 | No | Render size as a fraction of the output. New layers always start at 0.5. |

The M (mute) and S (solo) buttons on a pass header are session-only. They are not saved and not undoable.

**Adding a layer.** Clicking a pass in the Nodes tab, or choosing "Layer · <type>" in the Add search, creates three nodes in one undo step (`src/studio-next/index.ts:432-434`):

- the pass node, id = the type (then `<type>-2`, `<type>-3`, …), with **no parameter values stored**, so every field shows auto;
- a Mix `<id>~mix` with blend **Add** and opacity 1;
- a collapsed Gate `<id>~gate` with the always-on timing.

The new Mix is spliced into the chain just before Post (or before Output when there is no Post). Operators and feedback passes also get their `in` wired. Colour starts at `primary` and Resolution at 0.5, whatever the pass's advisory resolution.

Two things to check on a new operator:

- **Blend.** Operators are written for Replace; the bundled presets use Replace for effects (`src/presets/visual-v2.ts:80-81`). With Add, the renderer keeps the picture and adds the processed picture on top, which roughly doubles its brightness (`src/renderer.ts:880-930`).
- **Resolution.** An operator below 1 renders at the lower size and is scaled back up, which softens the whole picture.

**How families render** (`src/layers.ts:383-510`):

- **source**: draws into the picture. Neighbouring sources at the same resolution share one draw pass.
- **operator**: its own pass, which reads the finished picture so far and writes a new one, composited with the Mix blend.
- **feedback**: its own pass on its own pair of history textures, then a composite step that applies the Mix blend and opacity. The bundled presets use Add for feedback.

**What every pass receives.** Opacity × the layer envelope, the envelope itself, the beat and bar position, the palette slot colour (linear RGB with intensity), and a per-layer seed (`src/renderer.ts:136-153`).

**The palette slot is ignored** by the six attractors (they choose their own hue), feedback, temporal-prism, slit-memory, kaleidoscope, mirror, polar, tile, drop-rest, edgeflow, rank-stretch, and the modern post effects bloom, chromatic, displace, glitch, crt and scanwarp. Of the modern post effects only grade, contour and neon read the slot colour (`src/shaders/op-modernfx.wgsl:61, 82, 95`).

**Driving pass parameters** (`src/graph/compile.ts:248-255`, `src/graph/drive.ts:90-111`):

- Every wire into a parameter socket writes that parameter's key every frame, as a number.
- The pass still applies its own range, rounding or snapping to the driven number.
- A driven value replaces the stored value for that frame. It is not added to it.
- A few parameters expect a word but appear as number sockets: spectrum `mode` and `ledStyle`, waterfall `orientation`, scopetunnel `mode`. A driven number falls back to the pass default.
- Booleans: mirror `flip` treats a number above 0.5 as on. Dither `mono` and waterfall `flip` ignore numbers.

**Aliases.** Some passes also read an older generic key when their own key is not stored, for example `amount` for phosphor-orbit's Orbit gain. A value stored under an alias shows in its field, and Properties notes "<label> is stored via <alias>; edits preserve that key." (`src/graph/pass-params.ts:59-68`, `src/studio-next/index.ts:356`).

**Text and boolean fields on a new layer.** A field shows a text box only when a word is stored, and a checkbox only when a boolean is stored. On a layer added from the library nothing is stored, so text and boolean parameters (scope mode, dither pattern and mono, mirror mode and flip, polar direction, tile division) appear as empty number fields. A number field cannot hold a word. You can set these parameters on a layer that came from a preset or a file that already stores them (`src/studio-next/index.ts:90, 106-108`).

### Pass index

All 63 types, in library order (`src/sources/index.ts:64-83`, `src/ops/index.ts:43-62`). "Audio" means the pass reads the audio textures on the GPU. "History" means it keeps its own frame history. "Advisory resolution" is the pass's own suggestion; Node Studio does not apply it.

The Nodes tab prints a section header each time the family changes, so with no search it reads: Sources, Operators, Feedback, Operators, Feedback, Operators.

| # | Type | Family | Input | Audio | History | Advisory resolution |
|---|---|---|---|---|---|---|
| 1 | [`phosphor-orbit`](#phosphor-orbit) | source | none | yes | no | 1 |
| 2 | [`quasicrystal`](#quasicrystal) | source | none | yes | no | 0.5 |
| 3 | [`magnetic-flux`](#magnetic-flux) | source | none | yes | no | 0.5 |
| 4 | [`spectral-loom`](#spectral-loom) | source | none | yes | no | 0.5 |
| 5 | [`harmonic-knot`](#harmonic-knot) | source | none | yes | no | 0.5 |
| 6 | [`eclipse-corona`](#eclipse-corona) | source | none | yes | no | 1 |
| 7 | [`moire-portal`](#moire-portal) | source | none | yes | no | 0.5 |
| 8 | [`ink-vortex`](#ink-vortex) | source | none | yes | no | 0.5 |
| 9 | [`signal-garden`](#signal-garden) | source | none | yes | no | 0.5 |
| 10 | [`spectral-cathedral`](#spectral-cathedral) | source | none | yes | no | 0.5 |
| 11 | [`lorenz`](#lorenz) | source | none | no (CPU audio) | no | 1 |
| 12 | [`rossler`](#rossler) | source | none | no (CPU audio) | no | 1 |
| 13 | [`thomas`](#thomas) | source | none | no (CPU audio) | no | 1 |
| 14 | [`halvorsen`](#halvorsen) | source | none | no (CPU audio) | no | 1 |
| 15 | [`clifford`](#clifford) | source | none | no (CPU audio) | no | 1 |
| 16 | [`dejong`](#dejong) | source | none | no (CPU audio) | no | 1 |
| 17 | [`scope`](#scope) | source | none | yes | no | 1 |
| 18 | [`ribbon`](#ribbon) | source | none | yes | no | 1 |
| 19 | [`spiral`](#spiral) | source | none | yes | no | 1 |
| 20 | [`wavegrid`](#wavegrid) | source | none | yes | no | 1 |
| 21 | [`spectrum`](#spectrum) | source | none | yes | no | 1 |
| 22 | [`radialbars`](#radialbars) | source | none | yes | no | 1 |
| 23 | [`butterfly`](#butterfly) | source | none | yes | no | 1 |
| 24 | [`stereofield`](#stereofield) | source | none | yes | no | 1 |
| 25 | [`waterfall`](#waterfall) | source | none | yes | no | 1 |
| 26 | [`scopetunnel`](#scopetunnel) | source | none | yes | no | 1 |
| 27 | [`chladni`](#chladni) | source | none | yes | no | 1 |
| 28 | [`particles`](#particles) | source | none | yes | no | 1 |
| 29 | [`lissajous`](#lissajous) | source | none | yes | no | 1 |
| 30 | [`reaction`](#reaction) | source | none | yes | no | 0.5 |
| 31 | [`voronoi`](#voronoi) | source | none | yes | no | 1 |
| 32 | [`flowfield`](#flowfield) | source | none | yes | no | 0.5 |
| 33 | [`heightmesh`](#heightmesh) | source | none | yes | no | 1 |
| 34 | [`hypercylinder`](#hypercylinder) | source | none | yes | no | 1 |
| 35 | [`gridtunnel`](#gridtunnel) | source | none | yes | no | 1 |
| 36 | [`dometunnel`](#dometunnel) | source | none | yes | no | 1 |
| 37 | [`pylons`](#pylons) | source | none | yes | no | 1 |
| 38 | [`negative-space`](#negative-space) | operator | picture so far | yes | no | 1 |
| 39 | [`diffraction`](#diffraction) | operator | picture so far | yes | no | 1 |
| 40 | [`engrave`](#engrave) | operator | picture so far | no | no | 1 |
| 41 | [`foldglass`](#foldglass) | operator | picture so far | yes | no | 1 |
| 42 | [`rank-stretch`](#rank-stretch) | operator | picture so far | no | no | 1 |
| 43 | [`riso`](#riso) | operator | picture so far | yes | no | 1 |
| 44 | [`edgeflow`](#edgeflow) | operator | picture so far | yes | no | 1 |
| 45 | [`lensfield`](#lensfield) | operator | picture so far | yes | no | 1 |
| 46 | [`drop-rest`](#drop-rest) | operator | picture so far | no | no | 1 |
| 47 | [`temporal-prism`](#temporal-prism) | feedback | picture so far | yes | yes | 0.5 |
| 48 | [`slit-memory`](#slit-memory) | feedback | picture so far | yes | yes | 0.5 |
| 49 | [`dither`](#dither) | operator | picture so far | no | no | 1 |
| 50 | [`feedback`](#feedback) | feedback | picture so far | no | yes | 0.5 |
| 51 | [`kaleidoscope`](#kaleidoscope) | operator | picture so far | no | no | 1 |
| 52 | [`mirror`](#mirror) | operator | picture so far | no | no | 1 |
| 53 | [`polar`](#polar) | operator | picture so far | no | no | 1 |
| 54 | [`tile`](#tile) | operator | picture so far | no | no | 1 |
| 55 | [`bloom`](#bloom) | operator | picture so far | yes | no | 0.5 |
| 56 | [`chromatic`](#chromatic) | operator | picture so far | yes | no | 1 |
| 57 | [`displace`](#displace) | operator | picture so far | yes | no | 1 |
| 58 | [`glitch`](#glitch) | operator | picture so far | yes | no | 1 |
| 59 | [`grade`](#grade) | operator | picture so far | yes | no | 1 |
| 60 | [`crt`](#crt) | operator | picture so far | yes | no | 1 |
| 61 | [`contour`](#contour) | operator | picture so far | yes | no | 1 |
| 62 | [`neon`](#neon) | operator | picture so far | yes | no | 1 |
| 63 | [`scanwarp`](#scanwarp) | operator | picture so far | yes | no | 1 |

The parameter list of every pass is generated from the pass's own code by `tools/generate-pass-params.mjs`, so it cannot drift from what the pass reads. `check:fast` fails when the generated file is stale.

---

## Sources

Sources draw new picture content. They have no `in` socket.

### V2 authored sources

Ten sources from `src/sources/visual-v2.ts`, shaders in `src/shaders/visual-v2-sources/`. Each draws one subject in its palette slot colour. The output is colour × ink × gain × opacity.

Shared behaviour (`src/sources/visual-v2.ts:58-112`):

- Each parameter has a specific key (such as `orbitGain`) and an older generic alias (such as `amount`). The pass reads the specific key, then the alias, then its default, then clamps.
- **Centre X and Y**: 0, 0 is the frame centre. −1 is the left or bottom edge and +1 the right or top edge.
- **Periods** (keys ending `PeriodBars`) are snapped to the nearest of 1/16, 1/8, 1/4, 1/2, 1, 2, 4, 8, 16, 32, 64 or 128 bars. A tie goes to the shorter period, so 24 becomes 16. A negative period runs backwards. 0 holds still. If the period is not stored, an older `rate` value (turns per bar) is converted to 1 ÷ rate and snapped. If neither is stored, the period is 4 bars.
- **The recorded default of 0.25 on every period key is the old `rate` default, not a period.** With nothing stored the period is 4 bars. Typing 0.25 gives a quarter-bar period.
- Motion is computed from the absolute bar position, so seeks are exact.
- Audio terms below: bass = sub × 0.65 + low; mids = mid; treble = high + air × 0.65.

Ports for each: `color`, then the parameters in table order, then `frame` out.

#### `phosphor-orbit`

A closed oscilloscope orbit, like a cathode-ray trace, bent by the waveform. A harmonic ripple of order 3 + floor(2 × detail) runs round it, with a faint afterglow trace. The radius is 0.30 × scale, faded by an aperture at 0.74 – 0.96 × scale. Brightness is 0.58 + level × 1.25 + crest × 0.08. The line widens with treble. The scan turns once every 32 orbit periods.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Orbit gain | `orbitGain` | signal | 0 – 4 | 1 | Yes | Alias `amount`. |
| Orbit scale | `orbitScale` | signal | 0.1 – 4 | 1 | Yes | Alias `scale`. |
| Harmonic detail | `harmonicDetail` | signal | 0.1 – 4 | 1 | Yes | Alias `detail`. Ripple order. |
| Waveform bend | `waveformBend` | signal | 0.05 – 4 | 1 | Yes | Alias `spread`. How far the waveform bends the trace. |
| Orbit period (bars) | `orbitPeriodBars` | signal | snapped | 4 | Yes | Alias `rate` (old turns per bar). Recorded default 0.25. |
| Orbit center x | `orbitCenterX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Orbit center y | `orbitCenterY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Trace thickness | `traceThickness` | signal | 0.25 – 6 | 1 | Yes | Alias `thickness`. |

#### `quasicrystal`

A bounded five-axis interference specimen. Wire lines show where axis lines overlap, and bright nodes where at least a threshold number overlap. Node bias raises or lowers that threshold. It sits inside a 0.72 × 0.55 × scale ellipse with a quiet core. The axes turn and slide (`src/shaders/visual-v2-sources/quasicrystal.wgsl:30-36`, `src/shaders/visual-v2-sources/common.wgsl:7-19`). Axis i's angle turns at phase ÷ 16 (one turn every 16 drift periods) plus i × phase ÷ 256, so each axis turns at its own rate. The line translation adds phase ÷ 128 plus i × phase ÷ 1024 inside `fract()`; phase is in radians, so axis 0's lines repeat every 128 ÷ 2π ≈ 20.4 drift periods and the others a little faster. Brightness is 0.35 + mids × 1.4 + treble × 0.55.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Crystal gain | `crystalGain` | signal | 0 – 4 | 1 | Yes | Alias `amount`. |
| Specimen scale | `specimenScale` | signal | 0.1 – 4 | 1 | Yes | Alias `scale`. |
| Axis density | `axisDensity` | signal | 0.1 – 4 | 1 | Yes | Alias `density`. |
| Ridge detail | `ridgeDetail` | signal | 0.1 – 4 | 1 | Yes | Alias `detail`. |
| Drift period (bars) | `driftPeriodBars` | signal | snapped | 4 | Yes | Alias `rate`. Recorded default 0.25. |
| Specimen center x | `specimenCenterX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Specimen center y | `specimenCenterY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Ridge thickness | `ridgeThickness` | signal | 0.25 – 6 | 1 | Yes | Alias `thickness`. |
| Node bias | `nodeBias` | signal | 0 – 1 | 0.5 | Yes | Alias `bias`. |

#### `magnetic-flux`

A two-pole magnetic field: contour lines of the dipole plus small rings at the poles. The poles sit at ±0.24 × pole separation from the field centre, so 0.48 × pole separation apart (`src/shaders/visual-v2-sources/magnetic-flux.wgsl:21-24`). The pole axis turns once every 32 rotation periods. The contours drift by phase ÷ 128 inside `fract()` with phase in radians, so they repeat about every 128 ÷ 2π ≈ 20.4 rotation periods (`src/shaders/visual-v2-sources/magnetic-flux.wgsl:29-30`). Drawn inside a 0.86 × 0.68 × scale ellipse. Brightness is 0.48 + bass × 1.1 + treble × 0.35.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Flux gain | `fluxGain` | signal | 0 – 4 | 1 | Yes | Alias `amount`. |
| Field scale | `fieldScale` | signal | 0.1 – 4 | 1 | Yes | Alias `scale`. |
| Contour density | `contourDensity` | signal | 0.1 – 4 | 1 | Yes | Alias `density`. |
| Pole separation | `poleSeparation` | signal | 0.05 – 4 | 1 | Yes | Alias `spread`. |
| Rotation period (bars) | `rotationPeriodBars` | signal | snapped | 4 | Yes | Alias `rate`. Recorded default 0.25. |
| Field center x | `fieldCenterX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Field center y | `fieldCenterY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Contour thickness | `contourThickness` | signal | 0.25 – 6 | 1 | Yes | Alias `thickness`. |

#### `spectral-loom`

The stereo spectrum as a woven cloth. 18 + floor(20 × warp density) warp threads light up with the spectrum at their x position; 12 + floor(18 × weft density) weft threads light up with the spectrum at their y position. Per-band pan shifts the warp and the waveform bends the weft, both scaled by stereo spread. An over/under checker gives the weave. The cloth is an ellipse 0.90 × 0.62 × scale. Brightness is 0.48 + stereo width × 0.8 + treble × 0.35. The weave moves once every 8 periods.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Loom gain | `loomGain` | signal | 0 – 4 | 1 | Yes | Alias `amount`. |
| Loom scale | `loomScale` | signal | 0.1 – 4 | 1 | Yes | Alias `scale`. |
| Warp density | `warpDensity` | signal | 0.1 – 4 | 1 | Yes | Alias `density`. |
| Weft density | `weftDensity` | signal | 0.1 – 4 | 1 | Yes | Alias `detail`. |
| Weave period (bars) | `weavePeriodBars` | signal | snapped | 4 | Yes | Alias `rate`. Recorded default 0.25. |
| Stereo spread | `stereoSpread` | signal | 0.05 – 4 | 1 | Yes | Alias `spread`. |
| Loom center x | `loomCenterX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Loom center y | `loomCenterY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Thread thickness | `threadThickness` | signal | 0.25 – 6 | 1 | Yes | Alias `thickness`. |

#### `harmonic-knot`

A (2,3) torus knot drawn as a tube of 64 segments, with perspective and depth shading. The tube's minor radius swells with bass and its width grows with treble. A thin resonance echo line follows it. The camera tilts once every 32 and once every 64 periods. Brightness is 0.48 + bass × 0.7 + mids × 0.85.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Knot gain | `knotGain` | signal | 0 – 4 | 1 | Yes | Alias `amount`. |
| Knot scale | `knotScale` | signal | 0.1 – 4 | 1 | Yes | Alias `scale`. |
| Resonance detail | `resonanceDetail` | signal | 0.1 – 4 | 1 | Yes | Alias `detail`. |
| Tube spread | `tubeSpread` | signal | 0.05 – 4 | 1 | Yes | Alias `spread`. |
| Camera period (bars) | `cameraPeriodBars` | signal | snapped | 4 | Yes | Alias `rate`. Recorded default 0.25. |
| Knot center x | `knotCenterX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Knot center y | `knotCenterY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Tube thickness | `tubeThickness` | signal | 0.25 – 6 | 1 | Yes | Alias `thickness`. |

#### `eclipse-corona`

A black eclipse disk (radius 0.30 × disk scale) with a spectrum-fed rim. 28 + 56 × ray density radial rays follow the spectrum by angle, and the angular scan turns once every 64 periods. A soft halo surrounds it. Rays brighten with treble.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Corona gain | `coronaGain` | signal | 0 – 4 | 1 | Yes | Alias `amount`. |
| Disk scale | `diskScale` | signal | 0.1 – 4 | 1 | Yes | Alias `scale`. |
| Ray density | `rayDensity` | signal | 0.1 – 4 | 1 | Yes | Alias `density`. |
| Halo detail | `haloDetail` | signal | 0.1 – 4 | 1 | Yes | Alias `detail`. |
| Scan period (bars) | `scanPeriodBars` | signal | snapped | 4 | Yes | Alias `rate`. Recorded default 0.25. |
| Corona spread | `coronaSpread` | signal | 0.05 – 4 | 1 | Yes | Alias `spread`. |
| Disk center x | `diskCenterX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Disk center y | `diskCenterY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Rim thickness | `rimThickness` | signal | 0.25 – 6 | 1 | Yes | Alias `thickness`. |

#### `moire-portal`

Two rotating line screens interfere inside a tilted oval portal with an empty middle. Screen frequency is 15 + 28 × density. Screen B is detuned by 1.005 + 0.010 × detune and turns at 3/4 of screen A's speed. Screen A turns once every 32 periods. The tilted oval portal (fixed angle −0.18) and its empty centre never rotate (`src/shaders/visual-v2-sources/moire-portal.wgsl:22-24, 35-39`). Brightness is 0.32 + mids × 0.92 + treble × 0.78.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Moire gain | `moireGain` | signal | 0 – 4 | 1 | Yes | Alias `amount`. |
| Portal scale | `portalScale` | signal | 0.1 – 4 | 1 | Yes | Alias `scale`. |
| Screen density | `screenDensity` | signal | 0.1 – 4 | 1 | Yes | Alias `density`. |
| Screen detune | `screenDetune` | signal | 0.1 – 4 | 1 | Yes | Alias `detail`. |
| Turn period (bars) | `turnPeriodBars` | signal | snapped | 4 | Yes | Alias `rate`. Recorded default 0.25. |
| Portal center x | `portalCenterX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Portal center y | `portalCenterY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Screen thickness | `screenThickness` | signal | 0.25 – 6 | 1 | Yes | Alias `thickness`. |

#### `ink-vortex`

Ink filaments on a logarithmic spiral, 6 + 8 × filament density bands, curling round a displaced empty centre. A ring mask runs from about 0.12 out to 0.72 – 1.08 × scale, with eddies. The spiral evolves once every 32 and once every 16 periods. Brightness is 0.12 + eddy × 0.22 + bass × 0.32 + mids × 0.24.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Ink gain | `inkGain` | signal | 0 – 4 | 1 | Yes | Alias `amount`. |
| Vortex scale | `vortexScale` | signal | 0.1 – 4 | 1 | Yes | Alias `scale`. |
| Filament density | `filamentDensity` | signal | 0.1 – 4 | 1 | Yes | Alias `density`. |
| Curl detail | `curlDetail` | signal | 0.1 – 4 | 1 | Yes | Alias `detail`. Spiral pitch. |
| Evolution period (bars) | `evolutionPeriodBars` | signal | snapped | 4 | Yes | Alias `rate`. Recorded default 0.25. |
| Vortex center x | `vortexCenterX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Vortex center y | `vortexCenterY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Filament thickness | `filamentThickness` | signal | 0.25 – 6 | 1 | Yes | Alias `thickness`. |

#### `signal-garden`

A stand of 7 + floor(8 × stem density) stems rising from a baseline near the bottom (y −0.70). Each stem's height follows the spectrum at its own frequency, and each has one side branch (reach 0.065 + 0.055 × branch detail). All stems sway at one rate, one cycle every 16 periods, by 0.035 × sway spread, but each adds its own seeded phase offset (seed × 2π), so they are not in step (`src/shaders/visual-v2-sources/signal-garden.wgsl:32, 37-38`). Brightness is 0.34 + mids × 0.75 + treble × 0.46.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Garden gain | `gardenGain` | signal | 0 – 4 | 1 | Yes | Alias `amount`. |
| Garden scale | `gardenScale` | signal | 0.1 – 4 | 1 | Yes | Alias `scale`. |
| Stem density | `stemDensity` | signal | 0.1 – 4 | 1 | Yes | Alias `density`. |
| Branch detail | `branchDetail` | signal | 0.1 – 4 | 1 | Yes | Alias `detail`. |
| Sway period (bars) | `swayPeriodBars` | signal | snapped | 4 | Yes | Alias `rate`. Recorded default 0.25. |
| Sway spread | `swaySpread` | signal | 0.05 – 4 | 1 | Yes | Alias `spread`. |
| Garden center x | `gardenCenterX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Garden center y | `gardenCenterY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Stem thickness | `stemThickness` | signal | 0.25 – 6 | 1 | Yes | Alias `thickness`. |

#### `spectral-cathedral`

A perspective nave: arches and columns over a fixed horizon (y −0.22), travelling forward one depth unit every 4 periods, with a central aisle. Bays are spaced at depth × (0.48 + 0.16 × bay density), so one bay passes every 4 ÷ (0.48 + 0.16 × bay density) periods: 6.25 at the default density of 1 (`src/shaders/visual-v2-sources/spectral-cathedral.wgsl:23-24`). The spectrum at each lateral distance lights the architecture. The frame ellipse is 1.08 × 0.92 × scale. Brightness is 0.42 + spectrum × 1.25 + bass × 0.35.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Cathedral gain | `cathedralGain` | signal | 0 – 4 | 1 | Yes | Alias `amount`. |
| Frame scale | `frameScale` | signal | 0.1 – 4 | 1 | Yes | Alias `scale`. |
| Bay density | `bayDensity` | signal | 0.1 – 4 | 1 | Yes | Alias `density`. |
| Column detail | `columnDetail` | signal | 0.1 – 4 | 1 | Yes | Alias `detail`. |
| Travel period (bars) | `travelPeriodBars` | signal | snapped | 4 | Yes | Alias `rate`. Recorded default 0.25. |
| Horizon center x | `horizonCenterX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Horizon center y | `horizonCenterY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Architecture thickness | `architectureThickness` | signal | 0.25 – 6 | 1 | Yes | Alias `thickness`. |

### Strange attractors

Six sources that simulate a chaotic system on the GPU. Each layer keeps its own state buffer, which a compute step advances every frame; that state persists from frame to frame. How the state advances depends on the kind:

- The four flows (lorenz, rossler, thomas, halvorsen) integrate the frame's beat step, capped at half a beat per frame (`src/sources/lorenz.ts:215, 340-342`, and the same `MAX_DT_BEATS` in the other three).
- The two maps (clifford, dejong) have no per-frame step or half-beat cap. They aim at an absolute iteration count, floor(max(0, beats) × Iters (/beat)), capped at 16,777,216, and Max steps limits how many iterations one frame may run to catch up (`src/sources/clifford.ts:309-313`, `src/sources/dejong.ts:257-260`).

Shared behaviour:

- **Colour**: each attractor picks its own hue (an OKLab colour at lightness about 0.8, low chroma). The hue turns once every Hue period bars and, on the passes that have Hue spread, spreads along depth or x. **The palette slot is ignored** (`src/shaders/points.wgsl:110-113`, `src/shaders/attractor-flow.wgsl:124-129`, `src/shaders/attractor-map.wgsl:103-108`).
- **Audio**: these passes do not read the GPU audio textures. Band levels and loudness reach them as numbers. The bands push the attractor's shape parameter, which changes its form, not just its brightness.
- **Envelope**: "× env" below means multiplied by the layer envelope (the Gate's value).
- **Spin** turns the figure once every Spin period bars. On the four flows it turns about the vertical, revealing depth; on clifford and dejong it is a flat rotation of the 2D figure in the picture plane (`src/shaders/attractor-map.wgsl:74-79`).
- **Brightness** per frame = Bright base + level × Bright level + envelope × Bright env. The values are small on purpose: these layers are meant to build up under a feedback trail.
- **Fit** scales the figure to the screen, multiplied by min(1, aspect × 1.15). **Thickness** is the segment half-width in screen units.
- At envelope 0 the layer draws nothing.

Ports for each: `color` (ignored), the parameters, `frame` out.

#### `lorenz`

The two-lobe Lorenz butterfly, drawn as about 24,000 soft trajectory segments. Long, fast segments fade. The low band pushes rho, which changes the shape; the envelope pushes rho and brightness (`src/sources/lorenz.ts:331-376`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Trajectories | `trajectories` | signal | 1 – 262144, whole | 24000 | Yes | Size of the layer's state buffer. |
| Substeps | `substeps` | signal | 1 – 64, whole | 6 | Yes | Integration steps per frame. |
| Sim steps (/beat) | `simPerBeat` | signal | 0 – 64 | 0.85 | Yes | Simulated time per beat. |
| Rho base | `rhoBase` | signal | 0 – 200 | 28 | Yes | |
| Rho low | `rhoLow` | signal | −64 – 64 | 14 | Yes | × low band. |
| Rho pulse | `rhoPulse` | signal | −64 – 64 | 6 | Yes | × env. |
| Sigma | `sigma` | signal | 0 – 100 | 10 | Yes | |
| Beta | `beta` | signal | 0 – 100 | 2.6667 | Yes | |
| Spin period (bars) | `spinBars` | signal | 0.001 – 4096 | 16 | Yes | |
| Hue period (bars) | `hueBars` | signal | 0.001 – 4096 | 48 | Yes | |
| Fit | `fit` | signal | 0 – 1 | 0.022 | Yes | |
| Thickness | `thickness` | signal | 0 – 0.1 | 0.0016 | Yes | |
| Bright base | `brightBase` | signal | 0 – 1 | 0.06 | Yes | |
| Bright level | `brightLevel` | signal | 0 – 1 | 0.12 | Yes | × level. |
| Bright env | `brightEnv` | signal | 0 – 1 | 0.08 | Yes | × env. |

#### `rossler`

The Rössler attractor: a single-scroll ribbon. The mid band pushes c (`src/sources/rossler.ts:317-375`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Trajectories | `trajectories` | signal | 1 – 262144, whole | 24000 | Yes | |
| Substeps | `substeps` | signal | 1 – 64, whole | 6 | Yes | |
| Sim steps (/beat) | `simPerBeat` | signal | 0 – 64 | 1.5 | Yes | |
| A | `a` | signal | −4 – 4 | 0.2 | Yes | |
| B | `b` | signal | −4 – 4 | 0.2 | Yes | |
| C base | `cBase` | signal | 0 – 32 | 5.7 | Yes | |
| C mid | `cMid` | signal | −32 – 32 | 4.5 | Yes | × mid band. |
| C pulse | `cPulse` | signal | −32 – 32 | 2 | Yes | × env. The sum of the three c terms is clamped to 2 – 24. |
| Spin period (bars) | `spinBars` | signal | 0.001 – 4096 | 24 | Yes | |
| Hue period (bars) | `hueBars` | signal | 0.001 – 4096 | 64 | Yes | |
| Fit | `fit` | signal | 0 – 1 | 0.042 | Yes | |
| Thickness | `thickness` | signal | 0 – 0.1 | 0.0016 | Yes | |
| Bright base | `brightBase` | signal | 0 – 1 | 0.06 | Yes | |
| Bright level | `brightLevel` | signal | 0 – 1 | 0.12 | Yes | |
| Bright env | `brightEnv` | signal | 0 – 1 | 0.08 | Yes | |
| Centre x | `centreX` | signal | −256 – 256 | 1 | Yes | World-space centring. |
| Centre y | `centreY` | signal | −256 – 256 | −1.5 | Yes | |
| Centre z | `centreZ` | signal | −256 – 256 | 6 | Yes | |
| Depth k | `depthK` | signal | 0.0001 – 1 | 0.018 | Yes | Perspective strength. |
| Hue spread | `hueSpread` | signal | 0 – 6.283 | 0.9 | Yes | Radians. |

#### `thomas`

Thomas' cyclically symmetric attractor, a quiet flow. The low band pushes b, sliding the figure from a loop towards a tangle (`src/sources/thomas.ts:238-277`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Trajectories | `trajectories` | signal | 1 – 262144, whole | 24000 | Yes | |
| Substeps | `substeps` | signal | 1 – 64, whole | 6 | Yes | |
| Sim steps (/beat) | `simPerBeat` | signal | 0 – 64 | 4 | Yes | |
| B base | `bBase` | signal | 0 – 1 | 0.19 | Yes | |
| B low | `bLow` | signal | −1 – 1 | −0.075 | Yes | × low band. |
| B pulse | `bPulse` | signal | −1 – 1 | −0.03 | Yes | × env. The sum of the three b terms is clamped to 0.03 – 0.32. |
| Spin period (bars) | `spinBars` | signal | 0.001 – 4096 | 32 | Yes | |
| Hue period (bars) | `hueBars` | signal | 0.001 – 4096 | 48 | Yes | |
| Fit | `fit` | signal | 0 – 1 | 0.13 | Yes | |
| Thickness | `thickness` | signal | 0 – 0.1 | 0.0018 | Yes | |
| Bright base | `brightBase` | signal | 0 – 1 | 0.055 | Yes | |
| Bright level | `brightLevel` | signal | 0 – 1 | 0.1 | Yes | |
| Bright env | `brightEnv` | signal | 0 – 1 | 0.075 | Yes | |
| Centre x | `centreX` | signal | −256 – 256 | 0 | Yes | |
| Centre y | `centreY` | signal | −256 – 256 | 0 | Yes | |
| Centre z | `centreZ` | signal | −256 – 256 | 0 | Yes | |
| Depth k | `depthK` | signal | 0.0001 – 1 | 0.07 | Yes | |
| Hue spread | `hueSpread` | signal | 0 – 6.283 | 0.8 | Yes | |

#### `halvorsen`

The Halvorsen attractor: three interlocking lobes. The sub band pushes a, which opens and closes the lobes (`src/sources/halvorsen.ts:230-268`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Trajectories | `trajectories` | signal | 1 – 262144, whole | 24000 | Yes | |
| Substeps | `substeps` | signal | 1 – 64, whole | 8 | Yes | |
| Sim steps (/beat) | `simPerBeat` | signal | 0 – 64 | 0.2 | Yes | |
| A base | `aBase` | signal | 0 – 8 | 1.4 | Yes | |
| A sub | `aSub` | signal | −8 – 8 | −0.14 | Yes | × sub band. |
| A pulse | `aPulse` | signal | −8 – 8 | −0.08 | Yes | × env. The sum of the three a terms is clamped to 1.18 – 1.90. |
| Spin period (bars) | `spinBars` | signal | 0.001 – 4096 | 20 | Yes | |
| Hue period (bars) | `hueBars` | signal | 0.001 – 4096 | 40 | Yes | |
| Fit | `fit` | signal | 0 – 1 | 0.08 | Yes | |
| Thickness | `thickness` | signal | 0 – 0.1 | 0.0018 | Yes | |
| Bright base | `brightBase` | signal | 0 – 1 | 0.06 | Yes | |
| Bright level | `brightLevel` | signal | 0 – 1 | 0.12 | Yes | |
| Bright env | `brightEnv` | signal | 0 – 1 | 0.08 | Yes | |
| Centre x | `centreX` | signal | −256 – 256 | −2 | Yes | |
| Centre y | `centreY` | signal | −256 – 256 | −2 | Yes | |
| Centre z | `centreZ` | signal | −256 – 256 | −2 | Yes | |
| Depth k | `depthK` | signal | 0.0001 – 1 | 0.03 | Yes | |
| Hue spread | `hueSpread` | signal | 0 – 6.283 | 1 | Yes | |

#### `clifford`

The Clifford map, an iterated map plotted as points that build a density image, like brush ink. The high band pushes a. The number of iterations is absolute: floor(beats × Iters per beat), capped at 16,777,216 (`src/sources/clifford.ts:301-346`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Iters (/beat) | `itersPerBeat` | signal | 0 – 100000 | 900 | Yes | |
| Max steps | `maxSteps` | signal | 1 – 4096, whole | 96 | Yes | Most iterations caught up in one frame. |
| A base | `aBase` | signal | −2.4 – 2.4 | −1.4 | Yes | |
| A high | `aHigh` | signal | −2.4 – 2.4 | 0.08 | Yes | × high band. |
| A pulse | `aPulse` | signal | −2.4 – 2.4 | 0.04 | Yes | × env. The sum of the three a terms is clamped to −2.4 – 2.4. |
| B | `b` | signal | −2.4 – 2.4 | 1.6 | Yes | |
| C | `c` | signal | −2 – 2 | 1 | Yes | |
| D | `d` | signal | −2 – 2 | 0.7 | Yes | |
| Orbits | `orbits` | signal | 1 – 524288, whole | 96000 | Yes | |
| Spin period (bars) | `spinBars` | signal | 0.001 – 4096 | 64 | Yes | |
| Hue period (bars) | `hueBars` | signal | 0.001 – 4096 | 56 | Yes | |
| Fit | `fit` | signal | 0 – 4 | 0.42 | Yes | |
| Thickness | `thickness` | signal | 0.00001 – 0.1 | 0.0022 | Yes | |
| Bright base | `brightBase` | signal | 0 – 1 | 0.035 | Yes | |
| Bright level | `brightLevel` | signal | 0 – 1 | 0.07 | Yes | |
| Bright env | `brightEnv` | signal | 0 – 1 | 0.05 | Yes | |
| Hue spread | `hueSpread` | signal | 0 – 6.283 | 0.55 | Yes | |

#### `dejong`

The Peter de Jong map: a four-armed web with caustic edges. The mid band pushes c (`src/sources/dejong.ts:252-290`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Iters (/beat) | `itersPerBeat` | signal | 0 – 100000 | 720 | Yes | |
| Max steps | `maxSteps` | signal | 1 – 4096, whole | 96 | Yes | |
| A | `a` | signal | −3 – 3 | 1.4 | Yes | |
| B | `b` | signal | −3 – 3 | −2.3 | Yes | |
| C base | `cBase` | signal | −3 – 3 | 2.4 | Yes | |
| C mid | `cMid` | signal | −3 – 3 | 0.7 | Yes | × mid band. |
| C pulse | `cPulse` | signal | −3 – 3 | 0.4 | Yes | × env. The sum of the three c terms is clamped to −3 – 3. |
| D | `d` | signal | −3 – 3 | −2.1 | Yes | |
| Orbits | `orbits` | signal | 1 – 524288, whole | 96000 | Yes | |
| Spin period (bars) | `spinBars` | signal | 0.001 – 4096 | 80 | Yes | |
| Hue period (bars) | `hueBars` | signal | 0.001 – 4096 | 40 | Yes | |
| Fit | `fit` | signal | 0 – 4 | 0.42 | Yes | |
| Thickness | `thickness` | signal | 0.00001 – 0.1 | 0.002 | Yes | |
| Bright base | `brightBase` | signal | 0 – 1 | 0.035 | Yes | |
| Bright level | `brightLevel` | signal | 0 – 1 | 0.07 | Yes | |
| Bright env | `brightEnv` | signal | 0 – 1 | 0.05 | Yes | |
| Hue spread | `hueSpread` | signal | 0 – 6.283 | 0.6 | Yes | |

### Waveform, spectrum and geometry sources

Eleven sources that draw the waveform, the spectrum or the spectrogram directly. For all of them the generated table records no default, so every field shows auto until you type a value. The Default column gives what the pass uses.

Coordinates: "unit space" means y runs −1 (bottom) to 1 (top) and x runs −aspect to +aspect (about ±1.78 at 16:9), so circles stay round. "uv" means 0 – 1 across the frame. Line work never gets thinner than one pixel; extra thinness is carried as transparency.

#### `scope`

An oscilloscope trace of the waveform, drawn as a mitred quad per segment. The stroke's weight follows the amplitude. Three modes: a horizontal line, a circle, or a Lissajous vectorscope (x = left, y = right). Off-centre by default. In circle mode the radius is radius × (1 + waveform × gain), so a few segments draw true polygons: 3 a triangle, 4 a diamond, 6 a hexagon (`src/sources/scope.ts:84-110`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Mode | `mode` | text | `line`, `circle`, `lissajous` | `line` | No | Anything else draws a line. |
| Gain | `gain` | signal | any | 0.55 | Yes | Waveform displacement. 0 gives a rigid shape. |
| Thickness | `thickness` | signal | 0 or more | 0.0035 | Yes | Full stroke width. |
| Segments | `segments` | signal | 2 or more, whole | 512 | Yes | |
| Radius | `radius` | signal | any | 0.45 | Yes | Circle mode. |
| Centre x | `centreX` | signal | any | −0.16 | Yes | Unit space. |
| Centre y | `centreY` | signal | any | 0.08 | Yes | Unit space. |
| Spread | `spread` | signal | any | 0.86 | Yes | Line mode half-length, × aspect. |
| Weight var | `weightVar` | signal | 0 – 1 | 0.7 | Yes | How much stroke weight follows amplitude. |
| Window | `window` | signal | 0 – 1 | 1 | Yes | Fraction of the waveform buffer drawn. |
| Spin period (beats) | `spinBeats` | signal | 0.001 or more | 32 | Yes | One turn per period. |

#### `ribbon`

The waveform as a twisted, lit band, with a normal and light, gloss, shade and taper. The waveform scrolls along the band and the band rolls slowly (`src/sources/ribbon.ts:93-133`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Gain | `gain` | signal | any | 0.28 | Yes | Waveform displacement. |
| Width | `width` | signal | 0 or more | 0.055 | Yes | Full band width. |
| Segments | `segments` | signal | 2 – 8192, whole | 768 | Yes | |
| Spread | `spread` | signal | any | 0.82 | Yes | Half-length, × aspect. |
| Centre x | `centreX` | signal | any | 0.05 | Yes | Unit space. |
| Centre y | `centreY` | signal | any | −0.13 | Yes | Unit space. |
| Twist (turns) | `twistTurns` | signal | any | 1.35 | Yes | Turns of twist along the band. |
| Twist (bars) | `twistBars` | signal | 0.001 or more | 24 | Yes | Roll period. |
| Weight var | `weightVar` | signal | 0 – 1 | 0.75 | Yes | |
| Window | `window` | signal | 0 – 1 | 1 | Yes | |
| Scroll (beats) | `scrollBeats` | signal | 0.001 or more | 8 | Yes | Waveform scroll period. |
| Stereo width | `stereoWidth` | signal | 0 or more | 0.9 | Yes | |
| Gloss | `gloss` | signal | 0 or more | 0.55 | Yes | × the palette slot intensity. The only term allowed above 1. |
| Shade | `shade` | signal | 0 – 1 | 0.22 | Yes | Darkness of the far side. |
| Taper | `taper` | signal | 0.05 or more | 0.55 | Yes | |

#### `spiral`

An Archimedean spiral whose radius is pushed by the waveform. Inner turns are thinned and faded so the centre does not fill in. Neighbouring turns cannot cross, because gain is limited by the turn spacing (`src/sources/spiral.ts:84-133`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Turns | `turns` | signal | 0.5 or more | 8 | Yes | |
| R inner | `rInner` | signal | 0 or more | 0.04 | Yes | |
| R outer | `rOuter` | signal | at least R inner + 0.001 | 0.92 | Yes | |
| Gain | `gain` | signal | 0 – 0.42 × (R outer − R inner) ÷ turns | 0.09 | Yes | |
| Thickness | `thickness` | signal | 0 or more | 0.004 | Yes | |
| Segments | `segments` | signal | 2 – 16384, whole | 1536 | Yes | |
| Centre x | `centreX` | signal | any | 0.12 | Yes | Unit space. |
| Centre y | `centreY` | signal | any | −0.06 | Yes | Unit space. |
| Spin period (bars) | `spinBars` | signal | 0.001 or more | 12 | Yes | |
| Window | `window` | signal | 0 – 1 | 1 | Yes | |
| Scroll (beats) | `scrollBeats` | signal | 0.001 or more | 4 | Yes | |
| Weight var | `weightVar` | signal | 0 – 1 | 0.7 | Yes | |
| Taper inner | `taperInner` | signal | 0 – 1 | 0.28 | Yes | Thinning towards the centre. |
| Inner fade | `innerFade` | signal | 0 – 1 | 0.22 | Yes | Fading towards the centre. |
| Swirl | `swirl` | signal | 0 – 8 segment steps (radians) | 0.35 | Yes | Angular wobble. |

#### `wavegrid`

A perspective line grid under a fixed horizon, rippled by the waveform. Rows approach the camera by one spacing every travel period (`src/sources/wavegrid.ts:84-130`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Rows | `rows` | signal | 2 – 192, whole | 48 | Yes | |
| Cols | `cols` | signal | 2 – 192, whole | 64 | Yes | |
| Amp | `amp` | signal | 0 or more | 0.42 | Yes | Ripple height. |
| Thickness | `thickness` | signal | 0 or more | 0.011 | Yes | |
| Span x | `spanX` | signal | 0.001 or more | 4 | Yes | Lateral extent of the sheet, in world units. |
| Z near | `zNear` | signal | 0.01 or more | 1.6 | Yes | Depth of the nearest row. |
| Depth | `depth` | signal | 0.01 or more | 26 | Yes | Depth span of the sheet. |
| Horizon | `horizon` | signal | any | 0.3 | Yes | A composition constant; the code intends it to stay fixed. |
| Camera height | `cameraHeight` | signal | any | 1.5 | Yes | |
| Focal | `focal` | signal | 0.001 or more | 1 | Yes | |
| Window | `window` | signal | 0 – 1 | 1 | Yes | |
| Weight var | `weightVar` | signal | 0 – 1 | 0.7 | Yes | |
| Fog | `fog` | signal | 0 or more | 0.11 | Yes | Fade per world unit of depth. |
| Stereo | `stereo` | signal | 0 – 1 | 0.8 | Yes | 0 = mono sum; 1 = left channel at the left edge, right at the right. |
| Z wave | `zWave` | signal | any | 0.09 | Yes | Ripple phase per unit of depth: the wavelength. |
| Depth damp | `depthDamp` | signal | 0 or more | 0.1 | Yes | Ripple falloff with depth. |
| Crest | `crest` | signal | 0 or more | 0.9 | Yes | Brightness boost on high crests. |
| Travel (beats) | `travelBeats` | signal | 0.001 or more | 1 | Yes | |
| Scroll (beats) | `scrollBeats` | signal | 0.001 or more | 16 | Yes | Waveform scroll period. |

#### `spectrum`

A log-frequency bar chart, or a filled ribbon, with peak-hold caps. Optional LED-ladder lamp styles, and an optional stereo slide of each band (`src/sources/spectrum.ts:96-155`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Mode | `mode` | signal (expects text) | `bars`, `ribbon` | `bars` | No effect | Recorded as a number, but the pass expects the word. A driven number gives bars. |
| Bars | `bars` | signal | 1 or more, whole | 48 | Yes | |
| Gain | `gain` | signal | any | 1 | Yes | |
| Gamma | `gamma` | signal | 0.001 or more | 0.62 | Yes | |
| Low frequency | `fLo` | signal | 0.00001 – 0.98 | 0.0013 | Yes | Fraction of the Nyquist frequency (about 31 Hz at 48 kHz). |
| High frequency | `fHi` | signal | Low × 1.01 – 1 | 0.64 | Yes | About 15.4 kHz at 48 kHz. |
| Gap | `gap` | signal | 0 – 0.95 | 0.32 | Yes | Empty fraction of each cell. |
| Pan | `pan` | signal | 0 – 1 | 0 | Yes | How far a band slides towards its stereo position. |
| Cap thickness | `capThickness` | signal | 0.0001 or more | 0.006 | Yes | |
| Body level | `bodyLevel` | signal | 0 or more | 0.55 | Yes | |
| Cap level | `capLevel` | signal | 0 or more | 1 | Yes | 0 turns peak-hold off. |
| Height | `height` | signal | 0 – 1 | 0.42 | Yes | |
| Segments | `segments` | signal | 1 or more, whole | 12 | Yes | LED rows. |
| Seg gap | `segGap` | signal | 0 – 0.95 | 0.32 | Yes | |
| Led off | `ledOff` | signal | 0 – 1 | 0.1 | Yes | Level of an unlit lamp. |
| Led style | `ledStyle` | signal (expects text) | `solid`, `segment`, `dot`, `capsule`, `vu`, `diamond`, `matrix`, `split` | `solid` | No effect | A driven number gives solid (plain bars). |
| Peak glow | `peakGlow` | signal | 0 or more | 0 | Yes | |
| Peak pulse | `peakPulse` | signal | 0 – 1 | 0 | Yes | Lets the envelope drive the cap. |

#### `radialbars`

A ring of log-frequency wedges round an off-centre point, with caps, an empty middle, an open sweep and a slow spin (`src/sources/radialbars.ts:75-121`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Bars | `bars` | signal | 1 or more, whole | 64 | Yes | |
| Gain | `gain` | signal | any | 1.6 | Yes | |
| Gamma | `gamma` | signal | 0.001 or more | 0.62 | Yes | |
| Low frequency | `fLo` | signal | 0.00001 – 0.98 | 0.0013 | Yes | As spectrum. |
| High frequency | `fHi` | signal | Low × 1.01 – 1 | 0.64 | Yes | |
| Gap | `gap` | signal | 0 – 0.95 | 0.34 | Yes | |
| Inner radius | `innerRadius` | signal | 0.04 – 1.5 | 0.26 | Yes | |
| Reach | `reach` | signal | 0 or more | 0.34 | Yes | How far wedges and caps reach out. |
| Centre x | `centreX` | signal | any | −0.18 | Yes | Unit space. |
| Centre y | `centreY` | signal | any | 0.06 | Yes | Unit space. |
| Cap thickness | `capThickness` | signal | 0.0001 or more | 0.008 | Yes | |
| Body level | `bodyLevel` | signal | 0 or more | 0.55 | Yes | 0 shows only the caps. |
| Cap level | `capLevel` | signal | 0 or more | 1 | Yes | 0 turns peak-hold off. |
| Weight var | `weightVar` | signal | 0 – 1.8 | 0.6 | Yes | Bass wedges heavier than treble. |
| Sweep | `sweep` | signal | 0.05 – 1 | 0.93 | Yes | Fraction of a full turn. 1 closes the ring. |
| Spin period (bars) | `spinBars` | signal | 0.001 or more | 32 | Yes | |

#### `butterfly`

A mirrored spectrum. Lows sit on the centre line and frequency rises outward both ways. The upper wing is the left channel and the lower wing the right. It has no motion of its own (`src/sources/butterfly.ts:61-90`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Gain | `gain` | signal | any | 1.6 | Yes | |
| Gamma | `gamma` | signal | 0.001 or more | 0.62 | Yes | |
| Low frequency | `fLo` | signal | 0.00001 – 0.98 | 0.0013 | Yes | |
| High frequency | `fHi` | signal | Low × 1.01 – 1 | 0.64 | Yes | |
| Span | `span` | signal | 0 – 0.5 | 0.2 | Yes | Wing reach. |
| Spread | `spread` | signal | 0.05 – 1 | 0.92 | Yes | |
| Centre y | `centreY` | signal | 0 – 1 | 0.5 | Yes | uv. There is no Centre x. |
| Cap thickness | `capThickness` | signal | 0.0001 or more | 0.0035 | Yes | |
| Body level | `bodyLevel` | signal | 0 or more | 0.4 | Yes | |
| Cap level | `capLevel` | signal | 0 or more | 1 | Yes | |
| Stereo | `stereo` | signal | 0 – 1 | 1 | Yes | 0 = plain mirror. |
| Weight var | `weightVar` | signal | 0 – 6 | 1.4 | Yes | |

#### `stereofield`

A measuring filament. x is each frequency band's pan, y is log frequency, and width and brightness are the band's level. An axis line, a faint fill and peak marks complete it. Silent bands are hidden (`src/sources/stereofield.ts:73-109`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Gain | `gain` | signal | any | 1.8 | Yes | |
| Gamma | `gamma` | signal | 0.001 or more | 0.55 | Yes | |
| Low frequency | `fLo` | signal | 0.00001 – 0.98 | 0.0013 | Yes | |
| High frequency | `fHi` | signal | Low × 1.01 – 1 | 0.64 | Yes | |
| Spread | `spread` | signal | 0.05 – 1 | 0.8 | Yes | How far a full pan reaches towards the edge. |
| Thickness | `thickness` | signal | 0.00001 or more | 0.0022 | Yes | |
| Width var | `widthVar` | signal | 0 or more | 6 | Yes | Level as line weight. |
| Body level | `bodyLevel` | signal | 0 or more | 1 | Yes | |
| Fill level | `fillLevel` | signal | 0 or more | 0.1 | Yes | |
| Axis level | `axisLevel` | signal | 0 or more | 0.08 | Yes | |
| Peak level | `peakLevel` | signal | 0 or more | 0.22 | Yes | |
| Gate | `gate` | signal | 0 – 0.9 | 0.05 | Yes | Level below which a band is hidden. |

#### `waterfall`

A scrolling spectrogram panel: time on one axis, log frequency on the other. Colour comes from a ramp built from the palette slot. A line marks the "now" edge (`src/sources/waterfall.ts:97-145`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Orientation | `orientation` | signal (expects text) | `vertical`, `horizontal` | `vertical` | No effect | A driven number gives vertical. |
| Flip | `flip` | signal (expects boolean) | on/off | off | No effect | Numbers are ignored. |
| Span | `span` | signal | 0.02 – 1 | 1 | Yes | Fraction of the held history shown, not beats. |
| Gain | `gain` | signal | 0 or more | 1.5 | Yes | |
| Gamma | `gamma` | signal | 0.001 or more | 0.55 | Yes | |
| Low frequency | `fLo` | signal | 0.00001 – 0.98 | 0.0013 | Yes | |
| High frequency | `fHi` | signal | Low × 1.01 – 1 | 0.64 | Yes | |
| Floor knee | `floorKnee` | signal | 0.0001 – 0.9 | 0.14 | Yes | Keeps quiet cells black. |
| Centre x | `centreX` | signal | any | 0.5 | Yes | uv. |
| Centre y | `centreY` | signal | any | 0.62 | Yes | uv. |
| Half width | `halfWidth` | signal | 0.001 – 0.5 | 0.46 | Yes | 0.5 with half height 0.5 fills the frame. |
| Half height | `halfHeight` | signal | 0.001 – 0.5 | 0.3 | Yes | |
| Hue spread | `hueSpread` | signal | 0 – 0.9 | 0.32 | Yes | |
| Edge level | `edgeLevel` | signal | 0 or more | 0.55 | Yes | The "now" line. |
| Top level | `topLevel` | signal | 0 or more | 1 | Yes | × the palette slot's HDR headroom on the hottest cells. |

#### `scopetunnel`

Spectrogram history receding in depth. In `landscape` mode, rows march towards a fixed horizon. In `tunnel` mode, rings surround an off-centre vanishing point and the tunnel spins (`src/sources/scopetunnel.ts:99-170`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Mode | `mode` | signal (expects text) | `landscape`, `tunnel` | `landscape` | No effect | A driven number gives landscape. |
| Rows | `rows` | signal | 2 – 192, whole | 48 | Yes | |
| Span | `span` | signal | 0.02 – 1 | 1 | Yes | Fraction of the held history. |
| Gain | `gain` | signal | 0 or more | 1.6 | Yes | |
| Gamma | `gamma` | signal | 0.001 or more | 0.6 | Yes | |
| Low frequency | `fLo` | signal | 0.00001 – 0.98 | 0.0013 | Yes | |
| High frequency | `fHi` | signal | Low × 1.01 – 1 | 0.64 | Yes | |
| Height | `height` | signal | 0 – 2 | 0.24 | Yes | Row amplitude at the near plane. |
| Origin x | `originX` | signal | −2 – 2 | 0 (landscape), −0.14 (tunnel) | Yes | Unit space. Vanishing point. |
| Origin y | `originY` | signal | −1 – 1 | 0.34 (landscape), 0.06 (tunnel) | Yes | The horizon, or the vanishing point's height. |
| Far r | `farR` | signal | 0.005 – 1 | 0.12 | Yes | Where the far end stops. Sets how rows spread on screen. |
| Line width | `lineWidth` | signal | 0 – 0.2 | 0.0028 | Yes | Half stroke width at the near plane. |
| Falloff | `falloff` | signal | 0 – 12 | 2.2 | Yes | How quickly the far end goes quiet. |
| Width scale | `widthScale` | signal | 0.05 – 8 | 1 | Yes | Landscape only. |
| Weight var | `weightVar` | signal | 0 – 4 | 0.8 | Yes | |
| Hue spread | `hueSpread` | signal | 0 – 0.9 | 0.28 | Yes | |
| Spin period (bars) | `spinBars` | signal | 0.001 or more | 64 | Yes | Tunnel only. |

#### `chladni`

Chladni plate figures: the nodal lines of a vibrating square plate. At each division the pass picks a whole-number mode pair (n, m) from the two strongest audio bands, plus a seeded ±1 on m, and holds it. The plate brightens at each change ("struck") and settles over Settle beats. The chosen pair is kept per layer on the CPU, so it depends on the audio at the moment of each change (`src/sources/chladni.ts:147-285`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Division (beats) | `divisionBeats` | signal | 0.001 or more | 4 | Yes | How often a new figure is chosen. |
| N min | `nMin` | signal | 1 or more, whole | 3 | Yes | |
| N max | `nMax` | signal | at least N min + 1, whole | 11 | Yes | |
| N | `n` | signal | N min – N max, whole | none (audio picks) | Yes | Pins n. |
| M | `m` | signal | N min – N max, whole | none (audio picks) | Yes | Pins m. n and m are always kept different. |
| Thickness (px) | `thicknessPx` | signal | 0.05 or more | 1.6 | Yes | |
| Size | `size` | signal | 0.001 or more | 0.62 | Yes | |
| Centre x | `centreX` | signal | any | −0.10 | Yes | Unit space. |
| Centre y | `centreY` | signal | any | 0.04 | Yes | Unit space. |
| Settle (beats) | `settleBeats` | signal | 0.001 or more | 0.75 | Yes | Decay of the strike. |
| Excite | `excite` | signal | 0 – 1 | 0.6 | Yes | Strength of the strike. |
| Weight var | `weightVar` | signal | 0 – 1 | 0.7 | Yes | |
| Spin period (beats) | `spinBeats` | signal | any | 0 | Yes | 0.001 or less means no spin. |

### Procedural audio fields

Ten full-screen sources from `src/sources/generative.ts`, all drawn by one shader with a mode number (`src/shaders/src-generative.wgsl`). They keep no state, so seeks are exact.

All ten have the same six parameters (`src/sources/generative.ts:41-54`):

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Amount | `amount` | signal | 0 or more | 1 | Yes | Output gain. |
| Scale | `scale` | signal | 0.05 or more | 1 | Yes | |
| Density | `density` | signal | 0.05 or more | 1 | Yes | |
| Detail | `detail` | signal | 0.05 or more | 1 | Yes | |
| Speed | `speed` | signal | 0 or more | 1 | Yes | Motion runs on beats × speed. |
| Spread | `spread` | signal | 0.05 or more | 1 | Yes | |

Shared output: palette slot colour × ink × (0.32 + level × 1.45 + √spectrum × 0.45) × amount × opacity. Bass = low + sub × 0.55; high = high + air × 0.65. Each node below says what the parameters do in that mode. Ports for each: `color`, the six parameters, `frame` out.

#### `particles`

A seeded lattice of dots, each drifting on its own phase. Drift grows with bass; dot size with highs.

| Parameter | Effect here |
|---|---|
| Scale, Density | Lattice cell size: 4 + 8 × density cells per unit, divided by scale. |
| Spread | How far each dot is jittered from its cell. |
| Speed | Drift speed. |
| Detail | Not used. |

#### `lissajous`

A Lissajous interference curve bent by the waveform, inside a soft round envelope. Brightness is 0.52 + level × 1.6.

| Parameter | Effect here |
|---|---|
| Detail | x frequency: 5 + floor(3 × detail). |
| Scale | y frequency: 7 + floor(3 × scale). |
| Spread | Waveform bend and envelope radius. |
| Speed | Phase drift. |
| Density | Not used. |

#### `reaction`

A reaction-diffusion look made from interference rings. It is procedural, so there is no stale texture after a seek. Bass shifts the pattern.

| Parameter | Effect here |
|---|---|
| Scale | Field size. |
| Detail | Second field's frequency. |
| Density | Ring frequency: 16 + 20 × density. |
| Speed | Drift. |
| Spread | Not used. |

#### `voronoi`

Voronoi cell edges with a glow near each seed. Points wobble with highs; edge width grows with bass.

| Parameter | Effect here |
|---|---|
| Density, Scale | Cell size: 2 + 3 × density cells per unit, divided by scale. |
| Speed | Wobble speed. |
| Detail, Spread | Not used. |

#### `flowfield`

Domain-warped contour filaments that bend round an empty "eye" left of centre. Highs widen the filaments; bass bends them.

| Parameter | Effect here |
|---|---|
| Scale | Field size. |
| Detail | Warp frequency. |
| Spread | Warp amount. |
| Density | Band frequency. |
| Speed | Flow speed. |

#### `heightmesh`

A perspective wire height-field below a gently bobbing horizon. Relief and brightness follow the bass.

| Parameter | Effect here |
|---|---|
| Density | Row spacing. |
| Detail | Column and diagonal spacing. |
| Speed | Travel and wave speed. |
| Scale, Spread | Not used. |

#### `hypercylinder`

A pinched cylinder seen head-on as a wire cage, with a scanning band lit by bass.

| Parameter | Effect here |
|---|---|
| Detail | Axial lines: 7 + 8 × detail. |
| Density | Rings: 4 + 5 × density. |
| Spread | Flare towards top and bottom. |
| Speed | Ring travel and scan speed. |
| Scale | Not used. |

#### `gridtunnel`

A neon tunnel: log-spaced rings and radial spokes converging on a moving vanishing point, with rails. Brightness is 0.42 + bass × 1.05.

| Parameter | Effect here |
|---|---|
| Density | Ring spacing: 2.1 + 1.25 × density. |
| Detail | Spokes: 10 + 14 × detail. |
| Speed | Ring travel and vanishing-point drift. |
| Scale, Spread | Not used. |

#### `dometunnel`

A wide dome of arches and spokes above a narrow central cage, the "throat", with two dark eyes. Brightness is 0.52 + bass × 0.92.

| Parameter | Effect here |
|---|---|
| Density | Dome ring and cage row frequency. |
| Detail | Dome spoke and cage column frequency. |
| Speed | Ring drift. |
| Scale, Spread | Not used. |

#### `pylons`

Mirrored spectrum pylons, 18 + floor(24 × detail) bars on each side, rising from a horizon with a faint reflection. Height comes from the spectrum, density and bass. Brightness is 0.82 + high × 0.72 + level × 0.55.

| Parameter | Effect here |
|---|---|
| Detail | Bars per side. |
| Density | Height range. |
| Scale, Spread, Speed | Not used. |

---

## Operators

Operators read the picture so far through their `in` socket and write a processed picture. `in` must come from the same spine point as the layer's Mix `a`: "X reads the whole picture so far, not one source. …" (`src/graph/compile.ts:208-217`). Set the Mix blend to Replace for the intended look (see [Adding a layer](#what-every-pass-node-has)).

### V2 composition operators

Nine operators from `src/ops/visual-v2.ts`, shaders in `src/shaders/visual-v2-ops/`. Shared behaviour (`src/ops/visual-v2.ts:153-224`):

- Each crossfades its effect with the untouched picture by its own "… mix" value × the layer opacity, and keeps the alpha. At envelope 0 the picture passes through unchanged.
- Each parameter reads its own key, then one older alias, then its default, then clamps.
- **Centre X and Y**: 0, 0 is the frame centre; −1 is the left or bottom edge, +1 the right or top edge.
- Where the effect reads audio, "audio" below means low + 0.7 × mid + 0.35 × high.
- **Rotating axes**: angle = offset turns + bars × numerator ÷ denominator, in turns. The numerator is truncated to a whole number −256 – 256, the denominator to 1 – 4096. When neither is stored but an old `rate` is, the speed is round(rate × 8) ÷ (divisor × 8) turns per bar. When the offset is not stored, an old `angle` is read as half-turns. The generated table lists `rate` as the alias of both the numerator and the denominator.
- The "… mix" parameters clamp to 0 – 1.

Ports for each: `in`, `color`, the parameters, `frame` out.

#### `negative-space`

An elliptical aperture at the centre. Everything outside is dimmed. A thin edge glow in the palette colour brightens with the audio. The aperture radii are (0.30 + 0.20 × r) by (0.24 + 0.15 × r).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Aperture mix | `apertureMix` | signal | 0 – 1 | 1 | Yes | Alias `amount`. |
| Outside dim | `outsideDim` | signal | 0 – 1 | 0.5 | Yes | Alias `strength`. |
| Aperture radius | `apertureRadius` | signal | 0.1 – 8 | 1 | Yes | Alias `radius`. |
| Edge definition | `edgeDefinition` | signal | 0.1 – 6 | 1 | Yes | Alias `detail`. Edge sharpness. |
| Centre x | `centreX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Centre y | `centreY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |

#### `diffraction`

Star streaks from bright pixels: 9 taps along an axis that turns a fixed fraction of a turn per bar, tinted towards the palette colour, × flare gain × (0.5 + 0.9 × audio). Tap spacing is sample radius × (4 + 3 × spacing) px.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Flare mix | `flareMix` | signal | 0 – 1 | 1 | Yes | Alias `amount`. |
| Flare gain | `flareGain` | signal | 0 – 4 | 0.5 | Yes | Alias `strength`. |
| Sample radius (px) | `sampleRadiusPx` | signal | 0.1 – 8 | 1 | Yes | Alias `radius`. |
| Sample spacing | `sampleSpacing` | signal | 0.1 – 6 | 1 | Yes | Alias `detail`. |
| Luminance threshold | `luminanceThreshold` | signal | 0 – 4 | 0.55 | Yes | Alias `threshold`. |
| Spectral tint | `spectralTint` | signal | 0 – 1 | 1 | Yes | Alias `mix` (see Mix `mix-key`). |
| Axis offset (turns) | `axisOffsetTurns` | signal | any | 0 | Yes | Alias `angle` (half-turns). |
| Axis turn numerator | `axisTurnNumerator` | signal | −256 – 256, whole | 1 | Yes | Alias `rate`. |
| Axis bar denominator | `axisBarDenominator` | signal | 1 – 4096, whole | 128 | Yes | Alias `rate`. Default speed: 1/128 turn per bar. Old `rate` divisor 32. |

#### `engrave`

Replaces the picture with a single-colour engraving in the palette colour: a paper tone, bright edges (1.8 + 4 × edge gain), and hatch lines that follow the image gradient (spacing 3 + 3 × hatch definition px), drawn where marks pass the threshold. No audio.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Engraving mix | `engravingMix` | signal | 0 – 1 | 1 | Yes | Alias `amount`. |
| Edge gain | `edgeGain` | signal | 0 – 4 | 0.5 | Yes | Alias `strength`. |
| Gradient radius (px) | `gradientRadiusPx` | signal | 0.1 – 8 | 1 | Yes | Alias `radius`. |
| Hatch definition | `hatchDefinition` | signal | 0.1 – 6 | 1 | Yes | Alias `detail`. |
| Mark threshold | `markThreshold` | signal | 0 – 4 | 0.55 | Yes | Alias `threshold`. |
| Hatch offset (turns) | `hatchOffsetTurns` | signal | any | 0 | Yes | Alias `angle` (half-turns). A fixed angle; it does not rotate. |

#### `foldglass`

A V-shaped glass fold through the centre (slope 0.46 + 0.16 × fold slope), on an axis that turns per bar. The picture refracts along the crease (offset ∝ strength × (0.008 + 0.010 × audio)), with a caustic in the palette colour.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Glass mix | `glassMix` | signal | 0 – 1 | 1 | Yes | Alias `amount`. |
| Refraction strength | `refractionStrength` | signal | 0 – 4 | 0.5 | Yes | Alias `strength`. |
| Crease width | `creaseWidth` | signal | 0.1 – 8 | 1 | Yes | Alias `radius`. |
| Fold slope | `foldSlope` | signal | 0.1 – 6 | 1 | Yes | Alias `detail`. |
| Centre x | `centreX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Centre y | `centreY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |
| Fold offset (turns) | `foldOffsetTurns` | signal | any | 0 | Yes | Alias `angle`. |
| Fold turn numerator | `foldTurnNumerator` | signal | −256 – 256, whole | 1 | Yes | Alias `rate`. |
| Fold bar denominator | `foldBarDenominator` | signal | 1 – 4096, whole | 256 | Yes | Alias `rate`. Default speed: 1/256 turn per bar. Old `rate` divisor 64. |

#### `rank-stretch`

Pixel-sort-like streaks. Along a slowly turning scan axis, each pixel takes the brightest or darkest of 7 taps (spacing search radius × (2 + 3 × sample spread) px), alternating in stripes, only where local contrast passes the threshold. No audio, no palette colour.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Sample spread | `sampleSpread` | signal | 0.1 – 6 | 1 | Yes | Alias `detail`. |
| Rank mix | `rankMix` | signal | 0 – 1 | 1 | Yes | Alias `amount`. |
| Extrema mix | `extremaMix` | signal | 0 – 1 | 0.5 | Yes | Alias `strength`. Brightest vs darkest. |
| Search radius (px) | `searchRadiusPx` | signal | 0.1 – 8 | 1 | Yes | Alias `radius`. |
| Contrast threshold | `contrastThreshold` | signal | 0 – 4 | 0.55 | Yes | Alias `threshold`. |
| Stripe width (px) | `stripeWidthPx` | signal | 1 – 128 | 7 + 9 × sample spread | Yes | No alias. Recorded default 16. |
| Scan offset (turns) | `scanOffsetTurns` | signal | any | 0 | Yes | Alias `angle`. |
| Scan turn numerator | `scanTurnNumerator` | signal | −256 – 256, whole | 1 | Yes | Alias `rate`. |
| Scan bar denominator | `scanBarDenominator` | signal | 1 – 4096, whole | 256 | Yes | Alias `rate`. Old `rate` divisor 64. |

#### `riso`

A two-plate risograph print. Plate A is the palette colour, plate B a fixed red-to-blue ink set by plate balance. The plates are mis-registered (shift = registration radius × (1 + 6 × strength), rotated by the offset, widened by stereo width), screened as halftone dots (2.5 + 3.5 × dot definition px) and cut by an ink threshold.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Print mix | `printMix` | signal | 0 – 1 | 1 | Yes | Alias `amount`. |
| Registration strength | `registrationStrength` | signal | 0 – 4 | 0.5 | Yes | Alias `strength`. |
| Registration radius (px) | `registrationRadiusPx` | signal | 0.1 – 8 | 1 | Yes | Alias `radius`. |
| Dot definition | `dotDefinition` | signal | 0.1 – 6 | 1 | Yes | Alias `detail`. |
| Plate balance | `plateBalance` | signal | 0 – 1 | 1 | Yes | Alias `mix` (see Mix `mix-key`). |
| Ink threshold | `inkThreshold` | signal | 0 – 4 | 0.55 | Yes | Alias `threshold`. |
| Registration offset (turns) | `registrationOffsetTurns` | signal | any | 0 | Yes | Alias `angle`. A fixed angle. |

#### `edgeflow`

Moves pixels along edges (the brightness gradient turned 90°) by advection strength × (2 + 7 × travel detail) × (0.35 + audio) px, blending forward and backward travel. Only edges move, scaled by structure mix. No palette colour.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Flow mix | `flowMix` | signal | 0 – 1 | 1 | Yes | Alias `amount`. |
| Advection strength | `advectionStrength` | signal | 0 – 4 | 0.5 | Yes | Alias `strength`. |
| Gradient radius (px) | `gradientRadiusPx` | signal | 0.1 – 8 | 1 | Yes | Alias `radius`. |
| Travel detail | `travelDetail` | signal | 0.1 – 6 | 1 | Yes | Alias `detail`. |
| Structure mix | `structureMix` | signal | 0 – 1 | 1 | Yes | Alias `mix` (see Mix `mix-key`). |
| Forward bias | `forwardBias` | signal | 0 – 1 | 0.66 | Yes | No alias. |
| Reverse travel | `reverseTravel` | signal | 0 – 2 | 0.55 | Yes | No alias. |

#### `lensfield`

A round lens (radius 0.18 + 0.17 × lens radius) with a bulging refraction (× strength × 0.035) and a palette-colour rim that brightens with the audio.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Lens mix | `lensMix` | signal | 0 – 1 | 1 | Yes | Alias `amount`. |
| Refraction strength | `refractionStrength` | signal | 0 – 4 | 0.5 | Yes | Alias `strength`. |
| Lens radius | `lensRadius` | signal | 0.1 – 8 | 1 | Yes | Alias `radius`. |
| Rim definition | `rimDefinition` | signal | 0.1 – 6 | 1 | Yes | Alias `detail`. |
| Refraction mix | `refractionMix` | signal | 0 – 1 | 1 | Yes | Alias `mix` (see Mix `mix-key`). |
| Centre x | `centreX` | signal | −1.5 – 1.5 | −0.22 | Yes | Alias `focusX`. |
| Centre y | `centreY` | signal | −1.5 – 1.5 | 0.06 | Yes | Alias `focusY`. |

#### `drop-rest`

Dims the whole picture by blackout, crossfaded by rest mix. The bundled V2 presets fire it on a phrase-rest gate. No audio, no palette colour.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Rest mix | `restMix` | signal | 0 – 1 | 1 | Yes | Alias `amount`. |
| Blackout | `blackout` | signal | 0 – 1 | 0.5 | Yes | Alias `strength`. |

### Classic operators

Five spatial operators. None of them reads audio. All advise full resolution.

#### `dither`

Quantises the picture to a number of levels through an ordered threshold per cell. Patterns: `bayer` (4 × 4 ordered), `halftone` (crossed-cosine clustered dots) and `noise` (hashed per cell, seeded by the layer). The amount is multiplied by the envelope, so at envelope 0 nothing changes. Tint uses the palette colour (`src/ops/dither.ts:104-131`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Amount | `amount` | signal | 0 – 1 | 1 | Yes | × envelope. |
| Pattern | `pattern` | text | `bayer`, `halftone`, `noise` | `bayer` | No | Unknown words give bayer. |
| Cell (px) | `cellPx` | signal | 1 or more | 3 | Yes | In the layer's render-target pixels, after its resolution scale (`src/shaders/op-dither.wgsl:85-87`, `src/renderer.ts:137`). A layer below resolution 1 is rendered small and scaled up (`src/renderer.ts:911-916`), so the on-screen cell grows as resolution falls: at 0.5, where Node Studio starts every new layer (`src/studio-next/index.ts:433`), a 3 px cell covers about 6 output pixels. Only resolution 1 gives output-pixel cells. |
| Levels | `levels` | signal | 2 or more, whole | 4 | Yes | 2 is pure black and white. |
| Mono | `mono` | bool | on/off | off | No effect | Only a stored `true` turns it on. A driven number is ignored. |
| Tint | `tint` | signal | 0 – 1 | 0 | Yes | Towards the palette colour. |
| Screen scale | `screenScale` | signal | 0.05 or more | 0.5 | Yes | Halftone screen size, separate from the cell grid. |

#### `kaleidoscope`

Folds the picture into wedges round the frame centre and turns the fold once every Rot bars, mixed with the original. The centre is fixed (`src/ops/kaleido.ts:148-160`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Segments | `segments` | signal | 0 – 64, whole (rounded down) | 6 | Yes | Below 2 passes the picture through. |
| Rot (bars) | `rotBars` | signal | 0.001 – 4096 | 64 | Yes | One turn per period. |
| Mix | `mix` | signal | 0 – 1 | 0.7 | Yes | Against the unfolded picture. Shares the key with an Adjustable blend. |

#### `mirror`

Reflection. `horizontal` reflects across a vertical line at Pos x and `vertical` across a horizontal line at Pos y; Flip chooses which half is kept. `fold` is a dihedral reflection with Folds sectors round (Pos x, Pos y), turned by offset + bars × spin. Soften rounds the creases (`src/ops/mirror.ts:229-258`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Mode | `mode` | text | `horizontal`, `vertical`, `fold` | `horizontal` | No | Unknown words give horizontal. |
| Folds | `folds` | signal | 2 – 16, rounded up to even | 6 | Yes | Fold mode. |
| Offset (turns) | `offsetTurns` | signal | −64 – 64 | 0 | Yes | |
| Spin turns (/bar) | `spinTurnsPerBar` | signal | −8 – 8 | 0 | Yes | |
| Pos x | `posX` | signal | −1 – 2 | 0.5 | Yes | uv. |
| Pos y | `posY` | signal | −1 – 2 | 0.5 | Yes | uv. |
| Flip | `flip` | bool | on/off | off | Yes | A driven number above 0.5 is on. |
| Soften (px) | `softenPx` | signal | 0 – 8 | 1 | Yes | |

#### `polar`

Remaps the picture between straight and polar coordinates. `wrap` reads the screen as angle and radius, so a bar chart along the bottom lands on a rim. `unwrap` is the reverse. A rotation offset and a spin per bar turn the result (`src/ops/polar.ts:217-241`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Offset (turns) | `offsetTurns` | signal | −64 – 64 | 0 | Yes | |
| Spin turns (/bar) | `spinTurnsPerBar` | signal | −8 – 8 | 0 | Yes | |
| Direction | `direction` | text | `wrap`, `unwrap` | `wrap` | No | A stored boolean also works: true = unwrap. Other words give wrap. |
| Zoom | `zoom` | signal | 0.05 – 8 | 1 | Yes | |
| Min radius | `minRadius` | signal | 0 – 0.5 | 0.02 | Yes | |
| Centre x | `centreX` | signal | −1 – 2 | 0.5 | Yes | uv. |
| Centre y | `centreY` | signal | −1 – 2 | 0.5 | Yes | uv. |
| Seam (px) | `seamPx` | signal | 0.5 – 8 | 1.5 | Yes | Blend width at the seam. |

#### `tile`

Repeats the picture in a grid of tiles. On each division tick the column and row counts are re-chosen from a seeded hash (jitter adds 0 up to N) and held until the next tick. Each tile gets a seeded rotation (in quantised steps, by chance), flips, a scale jitter, a breathing pulse with decay and a per-tile phase offset. Brick offset, gutter inset and a mix with the untiled picture complete it (`src/ops/tile.ts:219-257`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Division | `division` | text | any division name | `bar` | No | Unknown words give bar. |
| Cols | `cols` | signal | 1 – 64 | 3 | Yes | |
| Cols jitter | `colsJitter` | signal | 0 – 8 | 0 | Yes | |
| Rows | `rows` | signal | 1 – 64 | 3 | Yes | |
| Rows jitter | `rowsJitter` | signal | 0 – 8 | 0 | Yes | |
| Brick | `brick` | signal | −1 – 1 | 0 | Yes | |
| Rotate steps | `rotateSteps` | signal | 0 – 64 | 4 | Yes | |
| Rotate chance | `rotateChance` | signal | 0 – 1 | 0.5 | Yes | |
| Rotate drift | `rotateDrift` | signal | −4 – 4 | 0 | Yes | |
| Flip chance | `flipChance` | signal | 0 – 1 | 0.25 | Yes | |
| Scale jitter | `scaleJitter` | signal | 0 – 2 | 0.25 | Yes | In octaves. |
| Breathe | `breathe` | signal | 0 – 1 | 0.06 | Yes | |
| Decay | `decay` | signal | 0 – 64 | 6 | Yes | |
| Offset (beats) | `offsetBeats` | signal | 0 – 16 | 1 | Yes | Per-tile phase offset. |
| Gutter | `gutter` | signal | 0 – 0.5 | 0 | Yes | |
| Mix | `mix` | signal | 0 – 1 | 1 | Yes | Against the untiled picture. Shares the key with an Adjustable blend. |

### Modern post effects

Nine operators from `src/ops/modernfx.ts`, all drawn by one shader with a mode number (`src/shaders/op-modernfx.wgsl`). All read audio. Bloom advises half resolution; the rest advise full.

All nine have the same six parameters (`src/ops/modernfx.ts:37-47`):

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Amount | `amount` | signal | 0 or more, then × envelope; the shader uses 0 – 1 | 1 | Yes | Crossfade between the untouched and the processed picture. |
| Strength | `strength` | signal | 0 or more | 0.5 | Yes | |
| Radius | `radius` | signal | 0.1 or more | 1 | Yes | |
| Speed | `speed` | signal | 0 or more | 1 | Yes | Motion runs on beats × speed. |
| Detail | `detail` | signal | 0.05 or more | 1 | Yes | |
| Mix | `mix` | signal | 0 – 1 | 1 | Yes | Effect-specific. Shares the key with an Adjustable blend. |

The whole output is multiplied by the layer opacity. With Replace, an opacity below 1 therefore darkens the picture. "Audio" below means level + low × 0.65 + high × 0.25. Ports for each: `in`, `color`, the six parameters, `frame` out.

#### `bloom`

A glow from a 3 × 3 bright-pass (above 0.55), added × strength × (0.4 + audio). This is a layer glow inside the stack; the Post node's bloom is separate.

| Parameter | Effect here |
|---|---|
| Radius | Tap spacing: radius × 3 px. |
| Strength | Glow amount. |
| Speed, Detail, Mix | Not used. |

#### `chromatic`

Splits red and blue along a slowly turning direction. Shift = radius × (1.5 + 9 × strength) × (0.45 + audio) px.

| Parameter | Effect here |
|---|---|
| Radius, Strength | Shift distance. |
| Speed | How fast the direction turns. |
| Detail, Mix | Not used. |

#### `displace`

Moves pixels by hashed blocks plus sine waves. Magnitude = radius × 18 × strength × (0.2 + audio) px.

| Parameter | Effect here |
|---|---|
| Detail | Block grid size and wave frequency. |
| Radius, Strength | Displacement size. |
| Speed | Wave motion. |
| Mix | Not used. |

#### `glitch`

Horizontal row bands (16 + 90 × detail rows); about 28 % of rows are gated every half beat at speed 1. Gated rows shift sideways by (hash − 0.5) × strength × (0.02 + 0.06 × audio), where the hash is seeded per row, so each row moves at most ±0.5 × strength × (0.02 + 0.06 × audio), left or right (`src/shaders/op-modernfx.wgsl:52-55`), and colour channels swap (to BGR) by mix × 0.45.

| Parameter | Effect here |
|---|---|
| Detail | Row count. |
| Speed | Gate rate. |
| Strength | Row shift. |
| Mix | Channel swap. |
| Radius | Not used. |

#### `grade`

A tone map and contrast curve, then a tint towards the palette colour.

| Parameter | Effect here |
|---|---|
| Strength | Contrast curve amount. |
| Mix | Tint: mix × 0.38. |
| Radius, Speed, Detail | Not used. |

#### `crt`

A cathode-ray tube look: barrel warp, scanlines, an aperture grille and a vignette.

| Parameter | Effect here |
|---|---|
| Strength | Barrel warp: strength × 0.16. |
| Detail | Scanline frequency (at least 0.5). |
| Mix | Vignette amount. |
| Radius, Speed | Not used. |

#### `contour`

Posterised brightness (3 + floor(8 × detail) steps) with inked edges, tinted by the palette colour.

| Parameter | Effect here |
|---|---|
| Detail | Number of steps. |
| Radius | Edge sample distance in px. |
| Strength | Poster contrast and ink strength. |
| Mix | Tint: mix × 0.35. |
| Speed | Not used. |

#### `neon`

A tight, coloured multi-tap halo round bright lines, along a wobbling direction, × strength × (0.65 + 1.35 × audio).

| Parameter | Effect here |
|---|---|
| Radius, Detail | Tap step: radius × (2 + 3.5 × detail) px. |
| Speed | Wobble speed. |
| Strength | Halo amount. |
| Mix | Tint towards the palette colour: mix × 0.45. |

#### `scanwarp`

Rolling scan strips (28 + 110 × detail rows) that resample the picture, with a red/blue split. Row offsets are strength × (0.004 + 0.012 × audio); the split is radius × strength × (0.7 + 2 × beam) px.

| Parameter | Effect here |
|---|---|
| Detail | Strip count. |
| Speed | Sweep speed: 0.55 + 0.22 × speed. |
| Strength | Row offset and split size. |
| Radius | Split size. |
| Mix | Not used. |

---

## Feedback passes

Three passes that keep their own frame history, a pair of high-precision textures per layer. A separate composite step then applies the Mix blend and opacity (`src/layers.ts:416-447`). Each frame keeps exp(−dt ÷ τ) of the history, where dt is in beats. Gain sets the steady-state brightness. A soft clip with a knee and a ceiling stops runaway brightness; the ceiling is always at least knee + 0.05. All three advise half resolution and ignore the palette slot. While the transport is paused, the trail holds still.

Ports for each: `in`, `color` (ignored), the parameters, `frame` out.

#### `temporal-prism`

Red, green and blue re-read the history at different offsets: a common drift, plus a split along the tangent round an off-centre focus. The split pulses with sin(bars × rate × 2π + radius × (8 + 4 × detail)) and grows with stereo width, giving time-separated colour trails. Injection is × (0.62 + 0.72 × (mid + 0.45 × high)) (`src/ops/temporal-v2.ts:55-79`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Trail length τ (beats) | `tauBeats` | signal | 0.05 – 32 | 1.5 | Yes | |
| Gain | `gain` | signal | 0 – 2.5 | 0.72 | Yes | |
| Clip knee | `clipKnee` | signal | 0 – 4 | 0.78 | Yes | |
| Drift x | `driftX` | signal | −2 – 2 | 0 | Yes | Frame widths per bar. Positive moves the trail left. |
| Drift y | `driftY` | signal | −2 – 2 | 0 | Yes | Positive moves the trail down: history is read at uv + (driftX, −driftY) and uv y grows downward (`src/shaders/op-temporal-v2.wgsl:34, 47-49, 60`, `src/renderer.ts:173-175`). The same holds for slit-memory. |
| Split (px) | `splitPx` | signal | 0 – 64 | 2 | Yes | |
| Rate | `rate` | signal | −4 – 4 | 0.25 | Yes | Pulse cycles per bar. |
| Detail | `detail` | signal | 0.1 – 6 | 1 | Yes | |
| Focus x | `focusX` | signal | −1.5 – 1.5 | −0.18 | Yes | 0 is the centre, ±1 the edges. |
| Focus y | `focusY` | signal | −1.5 – 1.5 | 0.08 | Yes | |
| Clip ceiling | `clipCeiling` | signal | 0 – 6, at least knee + 0.05 | 1.24 | Yes | |

#### `slit-memory`

The picture is cut into 8 + floor(18 × detail) vertical strips. Each strip re-reads the history at a vertical age offset that sweeps once per 1 ÷ rate bars, with a seeded phase per strip. A bright moving slit boosts the injection. Same parameters, ranges and defaults as temporal-prism. Focus x and Focus y are read but have no effect in this mode.

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Trail length τ (beats) | `tauBeats` | signal | 0.05 – 32 | 1.5 | Yes | |
| Gain | `gain` | signal | 0 – 2.5 | 0.72 | Yes | |
| Clip knee | `clipKnee` | signal | 0 – 4 | 0.78 | Yes | |
| Drift x | `driftX` | signal | −2 – 2 | 0 | Yes | |
| Drift y | `driftY` | signal | −2 – 2 | 0 | Yes | |
| Split (px) | `splitPx` | signal | 0 – 64 | 2 | Yes | Size of the age offset. |
| Rate | `rate` | signal | −4 – 4 | 0.25 | Yes | Sweeps per bar. |
| Detail | `detail` | signal | 0.1 – 6 | 1 | Yes | Strip count. |
| Focus x | `focusX` | signal | −1.5 – 1.5 | −0.18 | Yes | Unused here. |
| Focus y | `focusY` | signal | −1.5 – 1.5 | 0.08 | Yes | Unused here. |
| Clip ceiling | `clipCeiling` | signal | 0 – 6, at least knee + 0.05 | 1.24 | Yes | |

#### `feedback`

The classic AVS-style trail. Every frame the pass zooms, rotates and drifts its own previous output round a centre, fades it by τ and adds the picture beneath (injection = gain × (1 − keep) × opacity). Zoom per beat is limited to below exp(0.94 ÷ (2 τ)) so the trail stays stable. The border fades out. No audio (`src/ops/feedback.ts:272-321`).

| Label | Key | Type | Range | Default | Mod. | Notes |
|---|---|---|---|---|---|---|
| Trail length τ (beats) | `tauBeats` | signal | 0.05 – 64 | 1.5 | Yes | |
| Gain | `gain` | signal | 0 – 4 | 0.85 | Yes | Steady-state brightness as a multiple of the picture beneath. |
| Zoom (/beat) | `zoomPerBeat` | signal | 0.25 – 4, then the stability limit | 1 | Yes | Above 1 zooms in. |
| Rotation (turns/bar) | `rotTurnsPerBar` | signal | −4 – 4 | 0 | Yes | |
| Drift x | `driftX` | signal | −2 – 2 | 0 | Yes | Per bar. |
| Drift y | `driftY` | signal | −2 – 2 | 0 | Yes | Per bar. |
| Clip knee | `clipKnee` | signal | 0 – 4 | 0.8 | Yes | |
| Clip ceiling | `clipCeiling` | signal | 0 – 8, at least knee + 0.05 | 1.3 | Yes | |
| Centre x | `centreX` | signal | −1 – 2 | 0.5 | Yes | uv. |
| Centre y | `centreY` | signal | −1 – 2 | 0.5 | Yes | uv. |
| Edge fade | `edgeFade` | signal | 0.002 – 0.5 | 0.03 | Yes | Width of the border fade. |

---

## Design compared with the build

The original design plan describes intent. The build differs in these ways that affect the node catalogue:

| Original design plan | Build |
|---|---|
| X/Y(/Z) parameters fold into one `vector` socket. | One `signal` socket per axis. The generated table records a vector name, but nothing uses it. |
| Parameters carry real ranges, steps and hints. | Only heuristic soft ranges, which the editor does not use. Clamping happens inside each pass. |
| Section 4.2 counts 37 sources and 26 operators. | 37 sources, 23 operators and 3 feedback passes (63 types). |
| Mix has an `amount` socket for the Adjustable blend. | Mix sockets are `a`, `b`, `factor` and `opacity`. The amount is the pass's `mix` value, set by a Properties field. |
| Always-on timing holds for 1e6 beats. | Hold 256 beats, re-armed every bar. |
| The `mix` key conflict under Adjustable is refused. | It is only a warning (`mix-key`), and warnings are not shown. |
| The Gate ships as a built-in group the compiler recognises, beside Sustain, Accent pulse and Phrase rest. | The Gate is a native structure node. Sustain and Accent pulse wrap one Gate each. Phrase rest is not built. Accent pulse lands on `start`. |
| Output has a flash-mode field. | Flash mode is an engine setting, not stored in the graph. |
| "Group input" and "Group output" are catalogue nodes. | They are cards drawn only inside a group, not stored nodes. |
| The AVS node exposes one socket per exposed field; AVS fields can be driven (rule C12). | Only the unconnectable `audio` input and the `frame` output. AVS fields cannot be driven. An `.avs` file opens as AVS node → Output, without a group input. |
| Signal kinds are prefixed `signal:`. | Prefixed `sig:`. |
| Signal nodes: Perceptual bands, Float Curve, Compare, Smooth/Lag, Hold, Counter, Separate/Combine. | Not built. Compare is covered by Math `greater` and `less`. |
| Time has a `frame` output. | No `frame` output. |
| Beat & bar clock has `locked` and `confidence`. | They are on the Tempo node. The clock adds `barPhase` and `beatPhase`. |
| Audio bands has `crest`. | No `crest`; it has `beat`. |
| Song features include chroma and mel. | rms, low, mid, high, drums, bass, vocal and other only. |
| Map Range has curve modes. | Linear, with an optional clamp. |
| LFO has a `steps` shape. | sine, triangle, saw and square. |
| Random can be per division and smooth. | Sample and hold in beats only. |
| Pulse has swing. | No swing. |
| Envelope is attack/release, optionally in milliseconds. | Attack, hold and release, in beats only. |
| Switch selects by index, bool or section role. | By index only. |
| Step lane is class `pure` and reads a 1/16 slot grid. | Class `lane`: 16 steps per mapped bar, meter-aware, with extra `step` and `trigger` outputs. |
| Onset classes are map or live; Control is lane, live when unarmed. | Onset classes and Tempo are live unless their source is `map`. Control is live unless its mode is `playback`; arming a recording forces live. |
| A signal wired to a bool converts at 0.5. | The raw number is written; each pass decides (see [Driving pass parameters](#what-every-pass-node-has)). |
| Global live parameters (kaleidoscope, feedback, transport and preset actions) appear as nodes. | No node represents them. |

---

Source map for developers: socket catalogue `src/graph/catalogue.ts`; signal nodes `src/graph/signals.ts`; pass parameter table `src/graph/pass-params.generated.ts` (generated by `tools/generate-pass-params.mjs` from `tools/pass-params-probe.ts`); compiler `src/graph/compile.ts`; per-frame drive `src/graph/drive.ts`; groups `src/graph/groups.ts`; AVS node `src/graph/avs-node.ts`; editor `src/studio-next/index.ts` and `src/studio-next/model.ts`; pass registries `src/sources/index.ts` and `src/ops/index.ts`.
