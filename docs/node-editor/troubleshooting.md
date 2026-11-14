# Troubleshooting, limits and requirements

This page covers Node Studio (`/studio-next`) as built: what it needs to run, every message it can show and how to fix the cause,
how to keep it fast, its hard limits, and which designed features are not built yet.

Other pages: [overview](README.md) · [editor guide](editor-guide.md) · [node reference](node-reference.md) ·
[signals and modulation](signals-and-modulation.md) · [groups and AVS](groups-and-avs.md) · [graph format](graph-format.md) ·
[cookbook](cookbook.md).

How to read this page:

- Text in `code` is the exact message as the build shows it. Parts in `<angle brackets>` change with the graph.
- `<label>` is usually the node's label. Without a label it is the node id for a pass node, and the kind for anything else
  (`src/graph/compile.ts:91`). Three kinds of message use other labels. In `<label> can't be driven per frame.`
  ([section 4.2](#42-wires-and-signals)) it is the input socket's label (`src/graph/compile.ts:326`). In the `<group>: '<label>' …`
  messages ([section 5](#5-group-errors)) it is the declared port's label (`src/graph/groups.ts:76-99`). In
  `<label> must be an integer from <min> through <max>` ([section 8](#8-editing-notices)) it is the AVS field label
  (`src/avs/editor-model.ts:408`).
- `<Type>` is the pass type id with a capital first letter, for example `Kaleidoscope` (`src/graph/compile.ts:92-95`).
- Source references are paths from the repository root, with line numbers.
- This page was written from the source. Nothing on it was checked in a browser or on a GPU. Items marked
  "(observed in code)" are behaviour read from the code that no check covers.

Contents:

1. [Requirements](#1-requirements)
2. [Where messages appear](#2-where-messages-appear)
3. [Start-up and picture errors](#3-start-up-and-picture-errors)
4. [Compile errors](#4-compile-errors)
5. [Group errors](#5-group-errors)
6. [Layer and signal setting errors](#6-layer-and-signal-setting-errors)
7. [Opening, saving and sharing](#7-opening-saving-and-sharing)
8. [Editing notices](#8-editing-notices)
9. [Audio, song map, MIDI and OSC](#9-audio-song-map-midi-and-osc)
10. [Actions that fail silently](#10-actions-that-fail-silently)
11. [Surprises that are how the build works](#11-surprises-that-are-how-the-build-works)
12. [Performance tips](#12-performance-tips)
13. [Limits](#13-limits)
14. [Design versus build](#14-design-versus-build)

---

## 1. Requirements

| You need | Details | Without it |
| --- | --- | --- |
| A browser with WebGPU | The error text names Chrome, Edge, Firefox or Safari 26+. The page asks for a `high-performance` adapter (`src/gpu.ts:22-31`). | The engine never starts. See [section 3](#3-start-up-and-picture-errors). |
| A built and served checkout | `npm run dev` builds and serves. Or run `npm run build`, then `npm run serve` (`package.json`). The page loads `/dist/main.js` and `/dist/studio-next.js` (`studio-next.html:42-43`). | The page has no engine and no editor code. |
| The right address | Open `http://127.0.0.1:4300/studio-next` (`localhost` also works). The port comes from `PORT` (default 4300). The server listens on 127.0.0.1 only (`tools/serve.mjs:28`, `:280`). | Any other host name gets HTTP 421 `Use a loopback address` (`tools/serve.mjs:67-68`; `tools/http-safety.mjs:4-8`). |
| A normal GPU backend in Edge | `start-aaavs.bat studio` opens the **Legacy** Studio, not Node Studio. Any other page, including `studio-next.html`, opens in Edge with `--use-angle=vulkan`, and the batch file's own comment says Edge offers no WebGPU adapter there (`start-aaavs.bat:4-22`). | Use `AAAVS_NO_BROWSER=1` to start only the server, then open the address in a browser on its normal backend. |
| Web Workers | The song map runs in a worker (`src/song-map/host.ts:72-75`). The AVS renderer worker also needs `OffscreenCanvas` (`src/avs-worker-client.ts:113-115`). | No song map: map-class signals read 0 or -1. AVS presets fall back to a CPU renderer on the main thread. |
| Web MIDI in a secure context | Click **Enable MIDI** in the Perform workspace. `http://127.0.0.1` counts as secure. | MIDI status `unsupported` or `insecure` ([section 9](#9-audio-song-map-midi-and-osc)). |
| The OSC bridge | The dev server bridges UDP `127.0.0.1:9000` (`AAAVS_OSC_PORT`) to the WebSocket `/osc` (`tools/serve.mjs:29`). | OSC status `closed` or `disabled`. An https page never connects (`src/input/osc.ts:168-170`). |
| The song-map cache endpoint | `POST /api/aaavs/library` on the dev server (`src/song-map/host.ts:19-28`). | The map label adds ` · cache unavailable`. The scan still runs. |
| Clipboard access | **Copy URL** writes to the clipboard (`src/studio-next/index.ts:449`). | Notice `Clipboard unavailable. Save the graph file instead.` |
| Browser storage | localStorage holds saved groups, favourites, recents, flash mode, GPU lane and AVS display settings. IndexedDB holds My AVS. | Those features forget their state. The graph itself is never stored in the browser: only in files and URLs. |

Optional URL switch: `?notimer=1` turns off the GPU `timestamp-query` feature (`src/gpu.ts:33-40`). The source comment says to use
it when the frame rate is low while both the JavaScript time and the reported GPU time are low.

## 2. Where messages appear

| Surface | Where it is | What goes there |
| --- | --- | --- |
| Notice | A small box centred above the transport bar, 94 px from the bottom (`src/studio-next/style.css:486`). It hides after 5 seconds; a new notice replaces the old one (`src/studio-next/index.ts:79`). | File, sharing, bank, recording and field errors. Short confirmations such as `Graph URL copied.` |
| Status chip | Node-editor header bar. | `compiles · <L> layers → <P> passes · <T> targets`, `compiles · AVS bytes`, or `<n> error(s) · last good plan still playing` (`src/studio-next/index.ts:212-215`). |
| Node error | A red outline on the node and an error block in its footer. A wire into a socket with an error is dashed red. Properties shows a **Compile errors** group for the selected node, and also lists errors that belong to no node. With nothing selected, the **Compile** group in Properties lists every error. | Compile errors ([section 4](#4-compile-errors)). |
| Error box | A dark box with a red border over the middle of the window (`src/studio-next/style.css:430`). | WebGPU start-up failures only. |
| Status labels | Transport: the song-map label above the seek bar and the Flash button. The song-map label shows only a short status; its tooltip never appears, because the label ignores the pointer (`src/studio-next/style.css:530`). Perform properties: MIDI and OSC chips with a message line. | [Section 9](#9-audio-song-map-midi-and-osc). |
| Nowhere | — | Compile **warnings** and refused connections. See [section 10](#10-actions-that-fail-silently). |

"Last good plan still playing" means the engine keeps the last result it loaded. The editor does not send a failing graph to the
engine (`src/studio-next/index.ts:119`). If you just opened a graph that has never compiled, the picture is still the previous
preset or graph.

## 3. Start-up and picture errors

| Message | Cause | Fix |
| --- | --- | --- |
| `WebGPU is not available. aaavs is WebGPU-only by design (plan §4.9) — use Chrome, Edge, Firefox or Safari 26+.` | The browser has no `navigator.gpu` (`src/gpu.ts:23-28`). | Use a browser with WebGPU turned on. |
| `No WebGPU adapter. A GPU driver may be blocklisted.` | WebGPU exists, but no adapter was returned (`src/gpu.ts:30-31`). Edge under ANGLE Vulkan offers no WebGPU adapter (`start-aaavs.bat:12`), so it stops with this message or the one above. | Update the GPU driver, or open the page in a browser on its normal backend. |
| `Could not acquire a webgpu canvas context.` | The canvas refused a `webgpu` context (`src/gpu.ts:50-51`). | Reload. Try another browser. |
| `Use a loopback address` (HTTP 421) | The page was opened through a host name the server does not accept. | Open `http://127.0.0.1:4300/studio-next`. |
| `The engine could not load this graph. The previous picture stays available.` | The engine returned "not loaded" for a compiled graph. In the build this only happens on the AVS lane, when a newer AVS load or a restarted AVS renderer superseded this one (`src/main.ts:2791-2795`, `:1036-1133`). | Usually none: the newer load wins. Choose the preset again if the picture is wrong. |

When WebGPU fails, the main script stops (`src/main.ts:727-741`), so no engine is created. The editor code renders before the engine
exists and returns early from every engine call (`src/studio-next/index.ts:119`, `:499-501`). So the panels can still appear and
edits still compile, but there is no picture, the transport and Projector buttons do nothing, and meters stay empty (observed in
code).

The GPU device can also be lost later. The build only logs that to the browser console as `[gpu] device lost: …`
(`src/gpu.ts:45-48`). Reload the page.

## 4. Compile errors

The compiler refuses a graph it cannot express. It never renders an approximation (`src/graph/compile.ts:5-8`). Every message below
comes from `src/graph/compile.ts`. Some appear after you delete a node or cut a wire. Others can only come from a graph file that
was edited by hand; the table says which.

### 4.1 The picture chain

| Message | Code | What it means | Fix |
| --- | --- | --- | --- |
| `Nothing reaches Output: add an Output node.` | `no-output` | The graph has no Output node (`:123`). | Add an Output (add search › Output) and link the last Mix, or Post, into its `in`. |
| `Nothing reaches Output.` | `no-output` | Output's `in` has no wire (`:127`). | Link Post `frame`, or the last Mix `frame`, into Output `in`. |
| `A preset has one Output. Remove the extra one.` | `two-outputs` | More than one Output node (`:124`). | Delete one Output. |
| `Post has no picture: link its input from the chain.` | `no-output` | The Post directly before Output has no wire into `in` (`:134`). | Link the last Mix `frame` into Post `in`. |
| `Post has no effect on AVS presets yet. Remove it.` | `post-on-avs` | A Post sits between an AVS preset node and Output (`:140`). | Delete the Post. Link the AVS node straight into Output. |
| `This AVS preset cannot be read: <parser message> (byte <n>)` | `avs-bytes` | The stored AVS bytes do not parse (`:141-144`). | In Properties, use **Repair stored bytes** (paste base64, **Apply bytes**), or open the original `.avs` again. |
| `The picture chain loops back on itself.` | `cycle` | Walking back through the Mix `a` inputs meets the same Mix twice (`:166`). | Cut the wire that loops back. Each Mix `a` must come from the Mix below it, or from Black. |
| `This Mix has nothing under it. Link A from the previous Mix (or Black).` | `branch` | A Mix in the chain has no wire into `a` (`:169`). | Link the previous Mix `frame` (or Black `frame`) into `a`. |
| `An AVS preset and native layers can't share one picture yet: the renderer runs one lane at a time. Cue the other as its own preset.` | `two-lanes` | The bottom of a native Mix chain is an AVS node instead of Black (`:172-173`). | Keep the AVS preset in its own graph. Put Black at the bottom of the native chain. |
| `<label> must composite through a Mix: link it into a Mix's B input, and the Mix into the chain.` | `branch` | A pass node is wired straight into the chain (into a Mix `a`, Post or Output) (`:177`). | Link the pass into a Mix `b`, and link that Mix into the chain. Adding a pass from the library does this for you. |
| `The picture is one chain that starts at Black. This input must come from the previous Mix (or Black).` | `branch` | The chain is fed from something other than a Mix or Black (`:178`). | Rebuild the chain: Black → Mix → Mix → … → Post → Output. |
| `Add a Palette node: every layer colour is one of its slots.` | `no-palette` | A native graph has no Palette (`:185`). This applies even to an empty chain. | Add a Palette node. |
| `A preset has one Palette. Remove the extra one.` | `no-palette` | More than one Palette (`:185`). | Delete the extra Palette. |
| `This Mix has no layer: link a source or effect into B.` | `branch` | A Mix in the chain has nothing in `b` (`:196`). | Link a pass `frame` into `b`, or delete the Mix with Ctrl+X (delete and reconnect). |
| `B must be a layer (a source or an effect), not another part of the chain.` | `branch` | Mix `b` is fed by something that is not a pass, for example another Mix or an AVS node (`:200`). | Link a pass node into `b`. |
| `A layer composites once. Duplicate the node (Shift+D) to use it twice.` | `layer-fanout` | A pass `frame` output has more or fewer than one wire (`:205-206`). | Keep one wire from each pass into one Mix `b`. Use Shift+D to get a second copy. |
| `<Type> reads the whole picture so far, not one source. Link its input from the chain, or put <label> into a Mix first.` | `op-on-source` | An operator or feedback pass takes its `in` from a pass node (`:208-215`). | Link `in` from the same Mix (or Black) that feeds this layer's Mix `a`. |
| `<Type> reads the whole picture so far, not one source. Link its input from the chain: the Mix (or Black) just before this layer.` | `op-on-source` | An operator or feedback pass has no `in`, or `in` comes from the wrong point in the chain. | Same fix. |
| `<Type> is a <family> pass; the renderer refuses it as '<family>'.` | `family` | The stored `family` prop differs from the pass's real family (`:218-221`). The Family field in Properties is read-only, so this comes from a hand-edited file. | Fix or remove `props.family` in the file. |
| `Layer colour is a palette slot; the renderer can't take a computed colour.` | `color-slot` | A pass `color` socket is wired from something other than the Palette node (`:223-228`). | Wire it from a Palette output (`bg`, `primary`, `secondary`, `accent`), or cut the wire and pick the slot in Properties › Composite › Colour. |
| `<Type> isn't in this build.` | `unknown-type` | The pass type is not registered in this build, for example a graph from a newer build (`:199`, `:301`). | Replace the node with a pass this build has. |
| `Unknown node kind '<kind>'.` | `unknown-kind` | The node kind is not a known kind (`:301`). | Delete the node, or fix `kind` in the file. |
| `Missing node '<id>'.` | `type` | A wire points at a node id that is not in the graph (`:369-371`). | Remove the wire in the file. |

### 4.2 Wires and signals

| Message | Code | What it means | Fix |
| --- | --- | --- | --- |
| `An input takes one wire.` | `multi-input` | Two wires go into one input (`:307-308`). The editor replaces the old wire when you connect, so this comes from a file. | Remove one wire. |
| `Pulse division and pattern set the layer's grid and can't change per frame. Drive opacity or the gate's envelope instead.` | `structural-drive` | A wire goes into a Gate node (`:310-311`). Gates have no inputs. | Remove the wire. To shape a layer over time with a signal, wire it into Mix `opacity` or Mix `factor`. A Pulse → Envelope chain gives a drivable envelope. |
| `There is no socket '<name>' on this node.` | `type` | A wire names a socket that the node kind does not have (`:317`). | Remove or re-attach the wire. |
| `A <type> can't feed a <type> input.` | `type` | The socket types do not match (`:320-322`). Only equal types, and bool with signal, can connect. | Use a matching socket. |
| `A trigger can't feed a signal input. A trigger becomes a value through an Envelope.` | `type` | A trigger output goes into a number input. | Put an Envelope between them: trigger → Envelope `trigger`, Envelope `value` → the input. |
| `<label> can't be driven per frame.` | `structural-drive` | A wire into an input that cannot be driven (`:325-326`). Here `<label>` is the input socket's label, not the node's; for a pass parameter it is the parameter label with its unit in brackets (`src/graph/catalogue.ts:70`). | Remove the wire and set the value in the field instead. |
| `Signal loop through <label>. Signals cannot feed themselves.` | `cycle` | Signal nodes form a loop (`:339`). This also fails when the loop feeds nothing, because every placed signal node is evaluated (`:358`). | Cut one wire of the loop. |
| `<label> does not produce a signal.` | `type` | A drive chain contains a node that is not a signal node or a Gate (`:341-342`). | Feed the target from a signal node. |
| `Offline render can't reproduce live input. Record it to a lane first.` | `export-live` | Only CPU check tools compile with `forExport`; the editor never shows this (`:352-356`). | Replace live drivers with map, lane or pure ones. |

### 4.3 Warnings

The compiler also produces two warnings. The editor does not display them (observed in code: nothing in `src/studio-next/index.ts`
reads `warnings`).

| Warning | Code | Meaning |
| --- | --- | --- |
| `<label> doesn't reach Output.` | `unused` | The node is not part of the picture or of any drive chain. Palettes never get it (`:363-367`). |
| `'mix' is both this layer's blend amount and <Type>'s own mix: one value serves both.` | `mix-key` | Blend is Adjustable, and the pass also reads its own `mix` key, or a key aliased to `mix`. One value serves both (`:256-259`). |

If a layer you added does not appear, check whether its nodes reach Output. A silent `unused` warning is the likely cause.

## 5. Group errors

Groups expand before compiling. A group error points at the outermost group instance on the canvas (`src/graph/groups.ts:110-187`).
`<group>` is the group's name.

| Message | Code | Fix |
| --- | --- | --- |
| `Group definition '<id>' is not in this graph.` | `group-missing` | The instance's definition is missing. Re-insert the group from the Groups tab. |
| `Group '<group>' recursively contains itself.` | `group-recursion` | Remove the inner instance of the same group. |
| `Group nesting is limited to 16 levels.` | `group-limit` | Ungroup one level (Alt+G). |
| `Expanded graph exceeds 4096 nodes.` | `group-limit` | Remove instances or nodes. |
| `<group>: '<key>' is not a declared input.` | `group-interface` | The instance stores a value for a port the definition no longer declares. This happens after **Update from library** drops a port. Remove the value from the file, or re-declare the port. |
| `<group>: '<label>' has an incompatible base value.` | `group-type` | Give the port a value of its type. |
| `<group>: input port names must be nonempty and unique.` / `… output port names …` | `group-interface` | Rename ports in the file. |
| `<group>: '<label>' has no inner target.` | `group-interface` | Inside the group, drag from the Group input port to an inner socket, or **Remove declaration**. |
| `<group>: '<label>' targets a missing inner node.` | `group-interface` | Remove the declaration and expose the socket again (Ctrl+E). |
| `<group>: two interface inputs feed the same inner field.` | `group-interface` | Unbind one of them. |
| `A group binding cannot access prototypes.` | `group-interface` | Fix the path in the file. |
| `<group>: '<label>' does not match its structural field.` | `group-type` | Fix the port type or the path. |
| `<group>: structural fields cannot be driven per frame.` | `group-structural` | A drivable port is bound to a props path. Make it non-drivable in the file. |
| `<group>: '<label>' has an incompatible inner input.` | `group-type` | Rebind the port to a socket of its type. |
| `<group>: '<label>' is a structural input.` | `group-structural` | A drivable port is bound to a socket that cannot be driven. |
| `<group>: '<label>' competes with an inner wire.` | `group-interface` | Cut the inner wire into that socket, or unbind the port. |
| `<group>: '<label>' is not connected inside.` | `group-interface` | A declared output has no source (a draft). Drag an inner output to the Group output port, or remove the declaration. |
| `<group>: '<label>' has an incompatible inner output.` | `group-type` | Bind the output to a socket of its type. |
| `An interface wire points at a missing node.` | `group-interface` | Remove the broken wire. |
| `Group '<group>' has no input '<socket>'.` / `Group '<group>' has no connected output '<socket>'.` | `group-interface` | Re-attach the outside wire to a declared port. |
| `A group wire joins incompatible or missing sockets.` | `group-type` | Fix the wire inside the group. |
| `Group timing and other structural settings cannot be driven per frame.` | `group-structural` | A hand-edited file has a signal wire into a port bound to a structural field, such as the Attack, Hold or Release inputs of the built-in Sustain and Accent pulse groups (`src/graph/groups.ts:171`, `:295-301`). The editor never makes this wire: it refuses a signal dropped on those ports ([section 10](#10-actions-that-fail-silently)). A wire into Division (a `text` port) fails the type check first and gives `A group wire joins incompatible or missing sockets.` (`:168`). Remove the wire in the file and set the value in the field. |
| `Expanded node id '<id>' collides. Duplicate the group with fresh identity.` | `group-id` | A Ctrl+G group keeps its inner ids, and one now equals an id outside it (`src/graph/groups.ts:143`, `:180`, `:232`). Shift+D alone does not clear this: the copy gets fresh namespaced ids (`src/studio-next/model.ts:554`, `:561-564`), but the original instance keeps its flat inner ids and still collides. Duplicate the group, then delete the original (ungrouping it with Alt+G fails on the same id, `src/graph/groups.ts:250`); or rename the colliding node in the file. |

Group library files (**Import group…**) can fail with `Group library file must be an object.`, `Unsupported group library file.`,
`Group library definitions are missing or duplicated.` or `Group library dependencies are incomplete.`
(`src/graph/groups.ts:274-283`). Export the group again from the build that made it. Group operations in the editor can also fail
silently; see [section 10](#10-actions-that-fail-silently).

The following lower-level group operation errors can also surface when an imported graph has broken sockets or when an
operation is called with stale group data. Normal editor actions should not produce them from a valid graph.

| Message | Trigger | Fix |
| --- | --- | --- |
| `Property paths cannot access prototypes.` | Ungrouping a group whose structural binding names `__proto__`, `constructor` or `prototype` (`src/graph/groups.ts:56-58`). | Replace the binding path with a normal property path or remove the declaration. |
| `The selection has an unknown input socket.` / `The selection has an unknown output socket.` | Grouping a selection whose saved link names a socket missing from that node kind (`src/graph/groups.ts:214-226`). | Repair the link or remove it, then group again. |
| `Unknown group input.` | Ungrouping when an outside wire targets a port absent from the definition (`src/graph/groups.ts:254`). | Reconnect the wire to a declared input or repair the group definition. |
| `Unconnected group output.` | Ungrouping when an outside wire uses a declared output with no source (`src/graph/groups.ts:257`). | Bind the output inside the group or remove the outside wire. |
| `History limit must be a positive integer.` | Internal `GraphModel` construction with a non-positive or non-integer history limit (`src/studio-next/model.ts:38`). Node Studio does not expose this setting. | Use a positive integer in programmatic callers. |
| `An editor transaction is already active.` | An internal caller starts a second graph edit transaction before closing the first (`src/studio-next/model.ts:407`). Normal pointer edits close their transaction on release. | Finish or cancel the active transaction before beginning another. |

## 6. Layer and signal setting errors

These come out as compile errors with code `invalid-preset`.

### 6.1 Layer validator

The layer validator (`src/preset.ts`) names layers as `preset.layers[<i>]`, counted from the bottom of the chain, not by node id.
Index 0 is the layer whose Mix sits just above Black. These errors have no node, so they show in Properties for every selection.
Common messages:

| Pattern | Example | Fix |
| --- | --- | --- |
| `<path> must be within [<lo>, <hi>], got <v>.` | `preset.layers[0].resolutionScale must be within [0.05, 1], got 5.` | Use a value inside the range. Ranges are in [section 13](#13-limits). |
| `<path> must be an integer, got <v>.` | Euclid k, n or offset steps with a fraction. | Use a whole number. |
| `<path>.euclidK (<k>) exceeds euclidN (<n>). E(k, n) cannot place more onsets than it has steps.` | Gate with k 5 and n 4. | Lower Euclid k, or raise n. |
| `<path> is '<value>', which this build does not know. Expected one of: <list>.` | An unknown division, blend, anchor or palette slot. | Pick a listed value. |
| `<path>.<key> must be a number, boolean or string — preset params are flat so presets stay JSON. Got <kind>.` | Not from a graph compile: the compiler copies only number, boolean and string values from a pass node's `inputs` and silently drops anything else (`src/graph/compile.ts:248-251`). This message appears only when a layer-stack preset JSON or an old-style preset hash stores an object or array as a pass parameter (`src/preset.ts:202`; [section 7.1](#71-opening-a-file-ctrlo-open-or-drop-a-file-on-the-window)). | Store a flat value in that preset. |
| `<path>.id is empty. IDs seed per-layer variation and must be stable and unique (§4.7).` | A pass node with an empty id. | Give the node an id in the file. |
| `<path> must be a finite number, got <v>.` / `… must be a string …` / `… must be an object …` | Damaged palette or gate data in a file. | Fix the field in the file. |

### 6.2 Signal settings

From `signalValidation` (`src/graph/signals.ts:351-370`), shown on the signal node:

| Message | Fix |
| --- | --- |
| `Choose Live or Playback for this control.` | Click **Live** or **Playback** on the MIDI / OSC control. |
| `The control binding must be a normalized input key.` | Use **Learn**, or type a key such as `midi:cc:1:1` (at most 256 characters). |
| `A recorded lane needs timestamped points.` | Use **Clear take**, or fix the lane JSON. |
| `A recorded lane is limited to 32768 points.` | Use **Clear take** and record a shorter take. |
| `Recorded points must have increasing media times and values between 0 and 1.` | Fix the lane JSON, or clear the take. |
| `Choose Auto, Map or Live onset input.` | Set `source` to `auto`, `map` or `live` on Onset classes or Tempo. |
| `A step lane needs exactly 16 on/off steps.` | Fix `steps` in the file; the step grid always writes 16. |
| `Step amount must be between 0 and 1.` | Type an Amount from 0 to 1. |

## 7. Opening, saving and sharing

### 7.1 Opening a file (Ctrl+O, **Open…**, or drop a file on the window)

A `.avs` file opens as an AVS preset node. A `.json` file is parsed as JSON first. If it has a `nodes` array it is a graph;
otherwise it is read as a layer-stack preset (`src/studio-next/index.ts:450`). Any other dropped file is treated as audio.

| Message | Cause | Fix |
| --- | --- | --- |
| The browser's own JSON error (wording varies by browser) | The file is not valid JSON. The file path parses with `JSON.parse` before the graph reader. | Check the file in a text editor. |
| `Graph version <n> is not supported (this build reads 1).` | Not version 1, or `version` is missing (`src/graph/schema.ts:134`). | Only version 1 exists in this build. |
| `Two nodes have id '<id>'. Node ids seed layers and must be unique.` | Duplicate node ids (`src/graph/schema.ts:148-152`). | Rename one node in the file. Renaming a layer changes its seeded look. |
| `graph.links[<i>].from points at a node that does not exist ('<id>').` | A wire names a missing node. | Remove the wire or add the node. |
| `graph.<field> must be …` (for example `graph.seed must be a 32-bit unsigned integer.`) | A field has the wrong type or range. | Fix the field. [Graph format](graph-format.md) lists every field. |
| `preset.layers must be an array, got undefined.` | The JSON has neither `nodes` nor `layers`. A group library file dropped on the window gives this. | Import group files with **Import group…** in the Groups tab. |
| Other `preset.…` messages | A layer-stack preset failed validation ([section 6.1](#61-layer-validator)). | Fix the preset. |
| `AVS preset is shorter than its header (byte <n>)` | The `.avs` file is truncated (`src/avs/preset.ts:32`). | Get an intact copy. |
| `Unsupported AVS preset signature "<header>" (byte 0)` | Not a Nullsoft AVS 0.1 or 0.2 file (`src/avs/preset.ts:39`). | Only those two headers are read. |
| `Truncated renderer record (byte <n>)`, `Renderer <path> payload (<n> bytes) exceeds its container (byte <n>)`, `Invalid Effect List header length <n> (byte <n>)` | The `.avs` file is damaged (`src/avs/preset.ts:101-190`). | Get an intact copy. |

Opening any file, entry or URL replaces the current graph without asking, and clears the undo history
(`src/studio-next/model.ts:259-262`). Save first (Ctrl+S).

### 7.2 Saving and sharing

| Message | Cause | Fix |
| --- | --- | --- |
| `Graph URL copied.` | **Copy URL** worked. | — |
| `Clipboard unavailable. Save the graph file instead.` | The browser refused clipboard access. | Save with Ctrl+S. |
| `Saved to My AVS.` | **Add to My AVS** stored the bytes in this browser profile. | — |
| `My AVS bank imported.` | **Import My AVS bank…** worked. | — |

Ctrl+S downloads `<graph name>.aaavs.json` (`src/studio-next/index.ts:448`). A legacy scene saves its layer-stack preset instead.

### 7.3 Opening a graph from a URL

A `#g1.…` hash opens a graph at page load (`src/studio-next/index.ts:499`). An older `#<base64url preset>` hash is also read.

| Message | Cause | Fix |
| --- | --- | --- |
| `URL hash is not valid base64url — it was probably truncated in transit.` | Part of the link is missing (`src/graph/hash.ts:24-26`). The default graph loads instead. | Ask for the whole link, or the saved file. |
| `URL hash did not decode to text.` | A damaged old-style preset hash (`src/preset.ts:458`). | As above. |
| `The encoded data was not valid for encoding utf-8` (wording varies by browser) | A damaged `#g1.` hash. The build lets the browser's raw decoding error through (`src/graph/hash.ts:29`; observed in code). | As above. |
| `Graph is not valid JSON: <detail>` and the graph errors in 7.1 | The hash decoded, but the graph inside is broken (`src/graph/schema.ts:126-130`). | As above. |

- The page reads the hash only at load. There is no listener for a changed hash, so reload after pasting a new one.
- If the address also carries a Player handoff query (`?avs=…&audio=…`), the engine clears the query and the hash before the
  editor reads it (`src/main.ts:236-237`; observed in code). Open the `#g1.` link without a query.
- The hash is not compressed (`src/preset.ts:409-421`). Large graphs give very long links; the saved file is safer for those.

### 7.4 VJ Bank

| Message | Cause |
| --- | --- |
| `VJ bank could not be loaded (<status>).` | The server did not return `/presets/node-video/manifest.json` (`src/studio-next/native-bank.ts:18`). |
| `Invalid VJ bank manifest.` | The manifest is not a JSON object (`:20`). |
| `Unsupported VJ bank manifest.` | `format` is not `aaavs-node-video-bank`, `version` is not 1, or `entries` is not an array (`:22`). |
| `Invalid VJ bank entry.` | An entry is not an object (`:25`). |
| `Invalid VJ bank entry fields.` | An entry's id or graph file name breaks the slug rules, an id repeats, the name is empty, or the variant is not `reconstruction` or `creative` (`:28`). |
| `<name> could not be loaded (<status>).` | One graph file failed to load (`:37`). Choosing the entry again retries. A graph file that loads but does not parse shows the graph errors from 7.1. |

Use **Refresh bank** in the VJ Bank tab after the server is back.

## 8. Editing notices

| Message | Cause | Fix |
| --- | --- | --- |
| `Enter a finite number.` | A number field was left empty or holds text (`src/studio-next/index.ts:101`). | Type a number. An empty field is refused, so a parameter cannot go back to "auto" once it has a value. Delete the key in the saved file, or undo, to restore "auto". |
| `Vector values must be numbers.` | A comma list holds a non-number (`:102`). | Use numbers separated by commas. |
| `Enter an array of points.` | The JSON box of a signal setting does not hold an array (`:235`). | Paste a JSON array, then **Apply**. |
| `Legacy scenes are play only. Choose a V2 preset to edit nodes.` | You edited, or pressed undo, while a legacy scene plays (`:81`). | Pick a V2 preset, a VJ Bank graph or a file. |
| `Choose a V2 preset before editing its graph.` | You added a layer while a legacy scene plays (`:433`). | As above. |
| `Choose a pass or Mix to preview its native chain.` | Ctrl+Shift+click on a node that is not a pass, Mix or Black (`:445`). | Ctrl+Shift+click a pass, a Mix or Black. |
| The first compile error of the preview | The chain preview itself did not compile (`:445`). | Fix that error first. |
| `Enter a group, then select a socket to declare its interface.` | Ctrl+E outside a group (`:60`). | Enter a group (Enter on the instance), select a socket, then press Ctrl+E. |
| `AVS is an ordered byte stack. Reorder its existing records; effect encoders are planned for phase 3.` | The add search was opened inside an AVS stack (`:439`). | Records cannot be added in this build. |
| `Reorder records within their own Effect List.` | A record was dropped on a record in another Effect List (`:464`). | Move records only among their siblings. |
| `Raw hex needs pairs of hexadecimal digits.` | **Apply hex** got an odd digit count or non-hex text (`:405`). | Paste whole bytes, two hex digits each. |
| `<label> must be an integer from <min> through <max>` | An AVS typed field is out of range (`src/avs/editor-model.ts:408`). | Use a value in the stated range. |
| `Renderer <path> is a list; edit its children or enable flag instead` | **Apply hex** on an Effect List (`src/avs/editor-model.ts:148`). | Edit the records inside the list. |
| `Recording is full (32768 points). Stop and save this lane.` | A control take reached the point limit (`src/sequencer/control-lane.ts:13`). Recording stops. | Save. Record shorter takes. |
| `Copied selection` | Ctrl+C copied to the editor's own clipboard, not the system clipboard. | — |
| `Recording <name> at media time. Stop commits one undo step.` | **Arm record** started. | Click **Stop recording** when done. |
| `Saved <name> · version <n>. Existing presets keep their embedded copy.` | **Save to Groups** worked. | Use **Update from library** in other graphs to take the new version. |
| `Group snapshot imported. Choose it to add an instance.` | **Import group…** worked. It does not insert an instance. | Click the group in the Groups tab. |

## 9. Audio, song map, MIDI and OSC

### Audio

| Symptom | Cause | Fix |
| --- | --- | --- |
| Play, Space, ◀ bar and bar ▶ do nothing | No audio is loaded and no test signal runs (`src/main.ts:382-391`; `src/audio.ts:126`). | Click **Open audio**, drop an audio file, or press T for the 128 BPM test signal. |
| A notice with the browser's decoding error | The browser could not decode the file (`src/audio.ts:196`). | Convert the file to a format the browser plays. |
| Playback restarts from 0 | Loading audio always starts playing from the start (`src/audio.ts:195-208`). | Seek after loading. |

There is no microphone or line-in input in Node Studio.

### Song map

The label above the seek bar reads `Song map · <status> · <origin>`. While scanning it adds ` · provisional`, on a cache
failure ` · cache unavailable`, and while the playhead is in a mapped section that section's role, for example ` · drop`
(`src/studio-next/index.ts:427`). The full state message is set as the label's tooltip, but the label ignores the pointer
(`src/studio-next/style.css:530`), so the tooltip never appears. As built, the messages in the table below (for example the
`<detail>` of a failed scan) show nowhere in the UI; only the short label is visible.

| Status / message | Meaning | Fix |
| --- | --- | --- |
| `cache-lookup` · `Looking for a saved song map` | Checking the server cache. | Wait. |
| `scanning` · `Decoding audio` / `Scanning` | The scan runs, playhead first. Map signals are provisional: values can change between revisions. | Wait for `complete`. |
| `complete` · `Song map loaded from cache` / `Song map complete` | The map covers the whole track. | — |
| `live` · `File exceeds the browser song-map decode limit; live onset signals remain available` | The file is longer than 15 minutes (`src/main.ts:148`; `src/song-map/decode.ts:5`). No map is built. | Use a shorter file. Map signals read 0 or -1; live onsets still work. |
| `live` · `Song map needs decoded audio: <detail>` | Decoding for the map failed (`src/song-map/session.ts:143`). | As above. |
| `error` · `Song map scan failed: <detail>` | The scan worker failed (`src/song-map/session.ts:177`). | Load the audio again. |
| ` · cache unavailable` with `Song map cache unavailable: <detail>` or `Song map could not be saved: <detail>` | The cache endpoint is missing or failed (`src/song-map/session.ts:134`, `:189`). | Run the page from `tools/serve.mjs`. The scan still runs; only the cache is skipped. |

A node with a map determinism class shows a **provisional map** chip until the map is complete. The coloured section stripes on the
seek bar have tooltips that cannot appear, because the stripes ignore the pointer (`src/studio-next/style.css:531`).

### MIDI and OSC (Perform workspace › Controls · MIDI / OSC)

| Chip | Message | Fix |
| --- | --- | --- |
| MIDI `unavailable` | — | The engine is not running ([section 3](#3-start-up-and-picture-errors)). |
| MIDI `unsupported` | `navigator.requestMIDIAccess is not available in this browser` | Use a browser with Web MIDI. |
| MIDI `insecure` | `Web MIDI needs https or a localhost origin` | Open the page as `http://127.0.0.1:4300/studio-next`. |
| MIDI `denied` | The browser's reason | Allow MIDI for the site in the browser, then click **Enable MIDI** again. |
| MIDI `idle` | — | Click **Enable MIDI**. |
| OSC `closed` | `bridge not running` | Start the page from `tools/serve.mjs`; it runs the bridge. The client retries. |
| OSC `disabled` | `an https page cannot reach a ws:// bridge` or `WebSocket unavailable` | Use the http address. |

**Learn** binds the next MIDI or OSC event. A note release (note-off at 0) does not bind
(`src/studio-next/index.ts:317`).

### Flash

The Flash button reads `Flash <mode>`. It adds ` · unavailable` when the flash limiter could not read the frame; the limiter then
holds the last presented frame (`src/flash-gate.ts:76-82`; `src/main.ts:2814`). The projector is always limited.

## 10. Actions that fail silently

Some refusals set an internal error that the editor never displays (observed in code: `src/studio-next/index.ts` never reads
`model.lastError`). The action does nothing.

| You did | Hidden reason | What to do |
| --- | --- | --- |
| Dropped a wire on an incompatible socket | `A <type> cannot feed a <type> input.` (`src/studio-next/model.ts:63`) | Check socket colours: only equal types, and bool with signal, connect. |
| Dropped a wire on a text input | `A <type> cannot feed a text input.` (`model.ts:63`). No node outputs `text`, so the type check always refuses it. | Set the value in the field. |
| Dropped a signal on a group port that cannot be driven, such as Attack, Hold or Release of the built-in Sustain and Accent pulse groups | `This setting cannot be driven.` (`model.ts:64`; `src/graph/groups.ts:295`). Every pass number or boolean parameter and every signal-node input is drivable (`src/graph/catalogue.ts:70`, `:77`), so in the build only such group ports give this reason. | Set the value in the field. |
| Dropped a wire on a socket that vanished | `A socket node no longer exists.` / `That socket is not available on this node.` (`model.ts:59-62`) | Try again on the current node. |
| Dropped a node on a wire, and it did not insert | `This node cannot be inserted on that wire.` (`model.ts:498`) | Pass nodes insert only on wires into a Mix `a`, Post `in` or Output `in`. Other nodes need a wire of a matching type. |
| Bound a group port by dragging, and it did not stick | `That declaration cannot feed this input.` / `That output cannot feed this declaration.` (`model.ts:385`, `:390`) | The types differ, or a drivable port met a non-drivable socket. |
| Ctrl+G with nothing selected | `Select nodes to make a group.` (`src/graph/groups.ts:208`) | Select nodes first. |
| Alt+G with no group instance selected | None. The model returns before it tries to ungroup, so no reason is recorded (`model.ts:311-314`). | Select one group instance. |
| Alt+G on a group instance that did nothing | `Ungrouped node id '<id>' collides.` (`src/graph/groups.ts:250`); `Select a group instance to ungroup.` when the instance's definition is missing (`groups.ts:238-239`); or an interface error from [section 5](#5-group-errors) (`groups.ts:240`). | Rename the colliding node first, or re-insert the group. |
| An added layer that never appears | The `unused` warning ([section 4.3](#43-warnings)). Adding a layer splices it in before the first Post node; only a graph with no Post uses Output instead. If that node has no wire into `in`, the new layer is left unwired, even when Output is wired (`src/studio-next/index.ts:434`). | Wire the new Mix into the chain by hand. |

## 11. Surprises that are how the build works

| Symptom | Why | What to do |
| --- | --- | --- |
| An operator added from the library looks too bright or doubled | Library layers always get blend **Add** (`src/studio-next/index.ts:433`). Operators output the whole picture with their effect, so Add puts it on top of the picture. The V2 presets and the VJ Bank use **Replace** for operators. | Set Properties › Composite › Blend to `replace`. |
| A new layer renders softer than a bank layer | Library layers get Resolution 0.5 (`src/studio-next/index.ts:433`). | Raise Resolution in Composite, up to 1. |
| Every parameter of a new layer says "auto" | New layers store no parameters; each pass uses its own fallback. | Type values where you need them. |
| A V2 source's period shows a value such as 0.25, but it moves once per 4 bars; typing a period in bars gives the wrong speed | The V2 bank presets store the legacy key `rate` (turns per bar), for example `rate: 0.25` (`src/presets/visual-v2.ts:154`, `:169`, `:206`). The `<x>PeriodBars` socket reads `rate` as an alias and shows its value, and Properties notes `<label> is stored via rate; edits preserve that key.` (`src/graph/pass-params.ts:59-68`; `src/studio-next/index.ts:356`). The writer turns it into a period of 1/rate bars, so 0.25 means 4 bars (`src/sources/visual-v2.ts:101-112`). An edit writes back to `rate` (`src/studio-next/index.ts:96`), so typing 4 stores `rate` 4: a 1/4-bar period. Periods snap to the nearest of 1/16 … 128 bars. A newly added library layer stores nothing: its period shows "auto" and falls back to 4 bars (`src/sources/visual-v2.ts:141`). | Type the reciprocal of the period you want (rate = 1 / bars), or replace `rate` with the `<x>PeriodBars` key in the node's `inputs` in the file and open it again. |
| Changing a wired input's value has no effect | A wire overrides the stored base value every frame. The base value comes back when you cut the wire (`src/graph/drive.ts:125-139`). | Cut the wire, or change the driving chain. |
| Mix `factor` value does nothing | The compiler reads only a wire into `factor`, never its typed value (`src/graph/compile.ts:232-244`). | Use Opacity for a fixed level. |
| A driven value above 1 on opacity has no extra effect | Driven opacity is clamped to 0..1 (`src/graph/drive.ts:107`). | Map the range to 0..1 with Map Range. |
| A driven parameter goes out of its useful range | Drives write raw numbers; only opacity is clamped. Each pass clamps in its own writer. | Put a Map Range or Clamp in the chain. |
| A signal into dither `mono` or waterfall `flip` does nothing | Those writers accept only a real boolean, and drives write numbers (`src/ops/dither.ts:123`; `src/sources/waterfall.ts:147-150`). Mirror `flip` does read numbers above 0.5 (`src/ops/mirror.ts:159-165`). There is no Mono checkbox either: the editor shows a checkbox only when a boolean is already stored, and no preset stores `mono` (`src/studio-next/index.ts:108`). | See the next row. |
| `spectrum` Mode or Led style, `waterfall` Orientation, or `scopetunnel` Mode cannot be set to a word; `waterfall` Flip or dither Mono cannot be turned on | The editor shows these as number fields, because no preset stores them (`src/studio-next/index.ts:108`). A typed 1 stores the number 1. The writers expect words such as `ribbon` or `tunnel`, and Flip and Mono expect `true` (`src/graph/pass-params.generated.ts:359`, `:374`, `:437-438`, `:457`, `:750`). | Save the graph, write the word (or `true`) into the node's `inputs` in the file, and open it again. |
| Number keys 1–9, K, [ and ] change the picture for one frame only | They patch the running layers, and the drive restores base values every frame (`src/graph/drive.ts:125-139`; `src/main.ts:2155-2157`). | Edit the node fields instead. |
| A Gate meter disagrees with its layer when probability is below 1 | The meter seeds its dice with the Gate node id; the layer uses the pass id (`src/graph/drive.ts:49`; `src/layers.ts:181-182`). After a seek the layer can stay dark until its next pulse, while the meter shows the previous pulse. | Trust the picture. For a layer's real level, use probability 1 or watch the layer. |
| An attractor layer is very faint | Attractor brightness per frame is tiny on purpose; it is meant to build up under a feedback trail (`src/sources/lorenz.ts:174-183`). | Add a feedback layer above it, or raise `brightBase`, `brightLevel`, `brightEnv`. |
| The chain preview stays on after "Exit chain preview" disappeared | A preview is loaded straight into the engine. An edit that does not change the compiled result clears the label but not the picture (observed in code, `src/studio-next/index.ts:445`). | Make any real edit, or press Ctrl+Shift+click again and use **Exit chain preview**. |
| Alt+↑ inside an AVS stack leaves the stack instead of moving the record | Alt+↑ is caught as "leave" first (`src/studio-next/index.ts:482`; observed in code). | Use **↑ earlier** in record properties. Alt+↓ does move a record later. |
| X, Delete, Ctrl+X, Shift+D or H inside an AVS stack act on the whole AVS node | The AVS node stays selected while you view its stack (observed in code). | Undo (Ctrl+Z) restores it. |
| Keys do nothing | The Render workbench is open; the editor ignores keys while it is (`src/studio-next/index.ts:474`). | Close the workbench. |
| Ctrl+Z in a text field undoes the graph | The graph undo keys pass through text fields (`src/studio-next/index.ts:111`). | Expected in this build. |
| Undo stops after 64 steps | The history keeps 64 steps (`src/studio-next/model.ts:37`). | Save versions as files. |
| The Studio link in the Player opens the Legacy Studio | No route reaches `/studio-next` from the Player or the Legacy Studio (`src/studio-handoff.ts:38`). | Open `/studio-next` directly. |

## 12. Performance tips

### Read the plan

The status chip shows `compiles · <L> layers → <P> passes · <T> targets`. Fewer passes and targets cost less GPU time.

- The chip counts every layer, including powered-off ones (`src/graph/compile.ts:289`). It is an upper bound.
- At run time the engine replans every frame. It leaves out layers that are powered off (P), muted (M), soloed out (S), at opacity 0
  or with their envelope at 0 (`src/layers.ts:644-665`). Use these to drop a layer's cost without deleting it.
- Node footers show `pass <i> · <kind>` chips. The `— ms` and `GPU time — ms` text is a fixed placeholder, not a measurement.

### How layers turn into passes (`src/layers.ts:383-509`)

| Layer | Cost |
| --- | --- |
| Source | Consecutive sources share **one** draw pass when they have the same Resolution and none uses XOR. Keep sources next to each other in the chain, at equal Resolution. |
| Operator | Its own pass each. It reads the whole picture so far. |
| Feedback (feedback, temporal-prism, slit-memory) | Its own pass and its own pair of history targets (+2 targets each). |
| XOR blend | One extra pass and one scratch target (on a feedback layer, the extra pass only). The other nine blends cost nothing extra. |

### Resolution

- Properties › Composite › Resolution sets a layer's render scale, from 0.05 to 1.
- A draw run renders at reduced size only when every blend in it is `add`, `max` or `replace`. With other blends the run renders at
  full size and the scale is ignored, because those blends would turn black against the cleared smaller target
  (`src/renderer.ts:399-414`, `:813-818`).
- Operator passes and feedback history targets use the scale directly (`src/renderer.ts:888-890`, `:966-968`).

### Heavy parameters

| Pass | Parameters that set the cost | Cap |
| --- | --- | --- |
| lorenz, rossler, thomas, halvorsen | `trajectories` (default 24000), `substeps` (default 6–8) | 262144 trajectories, 64 substeps. Each trajectory draws 6 vertices. |
| clifford, dejong | `orbits` (default 96000), `maxSteps` (default 96), `itersPerBeat` (default 900 for clifford, 720 for dejong) | 524288 orbits, 4096 steps, 100000 iterations per beat (`src/sources/clifford.ts:189`, `:309-312`; `src/sources/dejong.ts:257-260`). A separate ceiling of 16,777,216 caps the total iteration count reached so far, not the cost per frame: when playback reaches it the figure stops animating (`src/sources/clifford.ts:194-204`). |
| scope | `segments` (default 512) | **No upper cap** (`src/sources/scope.ts:113`). Draws 6 vertices per segment. |
| ribbon / spiral | `segments` | 8192 / 16384. |
| wavegrid | `rows`, `cols` | 192 each. |
| scopetunnel | `rows` | 192. |
| tile | `cols`, `rows` | 64 each. |

### Signals and the editor

- Every placed signal node runs on the CPU every frame, wired or not (`src/graph/compile.ts:358`). Delete signal nodes you do not
  use.
- Live onset lookups scan up to 4096 remembered onsets per class (`src/main.ts:142`).
- Meters, readouts and the picture overlay text update every 100 ms, not every frame (`src/studio-next/index.ts:502`).
- Edits that change only wires swap the drive and keep the running layers. Edits to base values, blends, Post values or structure
  rebuild the layer stack and resend the whole preset to the projector (`src/main.ts:2797-2804`, `:691-706`).
- With a projector open and drive targets present, driven values are sent to it every frame (`src/main.ts:2167`).

### Flash limiting

The flash limiter reads back a small 256×144 probe of each frame (`src/flash-gate.ts:10-13`). Mode `off` skips that readback
(`src/flash-gate.ts:51-54`). The limiter is photosensitivity protection: keep it on. The projector is always limited.

### AVS presets

- **GPU exact** (default) keeps output bit-exact. **GPU 120** moves some more effects to the GPU as approximate f32 passes
  (`src/main.ts:318-326`). The choice is saved in this browser.
- Only a run of components at the end of the root list can move to the GPU, and only if the root list clears every frame
  (`src/avs/gpu-preset-plan.ts:42-55`).
- Any power, mute or solo control on an AVS record makes the worker use the exact CPU path. The GPU path comes back only on the next
  load of the preset (`src/avs-render.worker.ts:134-158`).
- Every byte edit reloads the preset and restarts its feedback.
- After 3 GPU device losses, the AVS worker stays on the CPU (`src/avs-render.worker.ts:46`).
- The picture menu (···) holds AVS upscale (U), raster (V) and frame lock (F). They change presentation only.

## 13. Limits

### Graph

| Item | Limit | Source |
| --- | --- | --- |
| Graph format version | 1 only | `src/graph/schema.ts:15`, `:134` |
| Graph seed | integer 0 … 4294967295 | `src/graph/schema.ts:176-177` |
| Node ids | unique; a layer id must not be empty | `src/graph/schema.ts:148-152`; `src/preset.ts:212-213` |
| Output | exactly one | `src/graph/compile.ts:122-127` |
| Palette | exactly one in a native graph | `src/graph/compile.ts:183-188` |
| Post | at most one, directly before Output; none on AVS | `src/graph/compile.ts:129-140` |
| Wires per input | one | `src/graph/compile.ts:307-308` |
| Wires from a pass `frame` output | exactly one, into a Mix `b` | `src/graph/compile.ts:205-206` |
| Lanes per picture | one: one AVS preset or one native chain | `src/graph/compile.ts:172-174` |
| Group nesting | 16 levels | `src/graph/groups.ts:14` |
| Expanded nodes (only when groups exist) | 4096 | `src/graph/groups.ts:15` |
| Undo history | 64 steps | `src/studio-next/model.ts:37` |

### Layer values (checked by the validator)

| Item | Range |
| --- | --- |
| Opacity | 0 … 1 |
| Resolution | 0.05 … 1 |
| Envelope attack, hold, release | 0 … 256 beats each |
| Euclid n | integer 1 … 256 |
| Euclid k | integer 0 … 256, and not above n |
| Probability | 0 … 1 |
| Offset steps | integer −1024 … 1024 |
| Pulse division | `1/64`, `1/32`, `1/16`, `1/8`, `beat`, `half`, `bar`, `2bar`, `4bar`, `1/8T`, `1/16T`, `1/4quint`, `1/8dot` |
| Palette colour | l 0 … 1, c 0 … 0.5, h −360 … 720, intensity 0 … 8 |
| Pass parameters | flat numbers, booleans or strings; the editor never clamps them |

Sources: `src/preset.ts:146-244`; `src/clock.ts:84-101`.

### Signals and performance data

| Item | Limit | Source |
| --- | --- | --- |
| Control binding | string, at most 256 characters | `src/graph/signals.ts:354` |
| Recorded control lane | 32768 points; times increasing from 0; values 0 … 1 | `src/graph/signals.ts:359-361` |
| Step lane | exactly 16 steps; amount 0 … 1 | `src/graph/signals.ts:365-367` |
| Pulse look-back | 512 pulses; older counts as "never fired" | `src/graph/signals.ts:143-156` |
| Layer pulse catch-up | 64 pulses per update | `src/layers.ts:225` |
| Live onset memory | 4096 onsets; cleared on seek and track change | `src/main.ts:137-143`, `:361-363` |
| Song map | files up to 15 minutes | `src/song-map/decode.ts:5` |

### Editor

| Item | Limit | Source |
| --- | --- | --- |
| Canvas zoom | 0.15 … 2.5 (Frame all fits within 0.2 … 1.1) | `src/studio-next/model.ts:592-602`; `src/studio-next/index.ts:306-309` |
| Library and Properties panel width | 160 … 480 px by dragging | `src/studio-next/index.ts:494` |
| Picture height | 120 px … window height − 250 px by dragging | `src/studio-next/index.ts:494` |
| Notice | 5 seconds | `src/studio-next/index.ts:79` |
| Recents | last 30 kept (never shown) | `src/studio-next/index.ts:73-77` |

### AVS presets

| Item | Limit | Source |
| --- | --- | --- |
| File headers | `Nullsoft AVS Preset 0.1` and `0.2` only | `src/avs/types.ts:3-4` |
| Record editing | reorder within one Effect List; typed fields of Blur, Buffer Save and Set Render Mode; list enable flag; raw hex of one leaf record | `src/graph/avs-node.ts:115-125` |
| Adding or deleting records | not possible | `src/studio-next/index.ts:439` |
| Driving AVS values from signals | not possible: the AVS lane has no drive targets | `src/graph/compile.ts:146` |
| AVS `audio` input | cannot be wired; no node outputs `audio` | `src/graph/catalogue.ts:48` |
| GPU device losses before CPU only | 3 | `src/avs-render.worker.ts:46` |

## 14. Design versus build

The original design plan and its mockups are not part of this repository. They are intent. This section lists
designed features that the build does not have yet, and designed features the build does differently. Everything else on this page
and in the other pages describes the build.

### 14.1 Designed features that are not built, or built differently

**Signal nodes and options** (design §3, §4.5)

| Designed | Build |
| --- | --- |
| Perceptual bands node (12 bands and 12 flux values) | not built |
| Float Curve node | not built |
| Smooth / Lag node (stateful, with seek replay) | not built; every signal node is stateless |
| Hold and Counter nodes | not built |
| Compare node | not built; use Math with `greater` or `less` |
| Separate / Combine nodes for vectors | not built |
| Song features chroma (12) and mel (64) | not built; features are rms, low, mid, high, drums, bass, vocal, other |
| Time `frame` output; Audio bands `crest` output | not built |
| Map Range curves (smooth, stepped) | not built; linear with an optional clamp |
| LFO `steps` shape | not built; sine, triangle, saw, square |
| Random smooth variant; Pulse swing; Envelope times in ms | not built |
| Switch by bool or by section role | not built; Switch takes a numeric index |
| Built-in group "Phrase rest" | not built; the built-ins are Sustain and Accent pulse |

**Sockets and parameters** (design §3, §4.2)

| Designed | Build |
| --- | --- |
| X/Y(/Z) parameter pairs folded into one `vector` socket | not built; one signal socket per axis |
| Parameter descriptors with real ranges, steps and hints | not built; fields are plain number inputs with no sliders, and only heuristic soft ranges exist |
| Mix `amount` socket for the Adjustable blend | not built; Amount is a Properties field that writes the pass's `mix` value |
| Write-cost marker (⟳) on reload-cost sockets | not built on sockets (record properties mark AVS fields with ⟳) |
| `signal → bool` conversion at 0.5 | not built; drives write the raw number and each pass reads it its own way |

**Compiler and drive** (design §5)

| Designed | Build |
| --- | --- |
| Rule C6 `source-input` and rule C12 `reload-drive` | not built |
| C9 refuses differing `mix` values | built as warning `mix-key` only |
| Warnings "strobe risk", "no effect", "provisional map" | not built; only `unused` and `mix-key` exist, and the editor shows neither |
| A refused link shows its message on the canvas (design mockup) | not built; refused connections are silent |
| Drives write blend, palette, enabled, resolution, anchor and envelope | not built; drives write parameters, opacity, a factor multiply on opacity, and Post values |
| A driven value combines with its base ("base ∘ signal") | not built; a driven value replaces the base for that frame |
| C15 offline export refusal for live drivers | in the compiler, but only CPU check tools use it |

**AVS preset node** (design §4.4, §6)

| Designed | Build |
| --- | --- |
| Exposed AVS fields as input sockets, and signal drivers for them | not built; the node has only `audio` in and `frame` out |
| Per-effect AVS encoders (phase 3) | not built; records cannot be added, and decoded EEL is read-only |
| Effect Lists as enterable groups | not built; lists are frames in one vertical stack |
| Comment records as canvas comment frames | not built; they are record cards with the text |
| Dependency arcs for Bump, Dynamic Movement buffer sources and list blend 12 | not built; only Buffer Save arcs and the Set Render Mode bracket |
| AVS **Revert** (design §8.5) | not built |
| An `.avs` opens as Group input → AVS preset → Output | not built; it opens as AVS preset → Output |

**Groups** (design §4.1, §8.2)

| Designed | Build |
| --- | --- |
| Group input and Group output as real nodes | built differently: virtual boundary cards drawn only inside a group |
| Expose a socket by dragging it to the Group output edge | not built; use Ctrl+E or Node › Expose socket |
| Expose a structural field from the UI | in the model only; no UI calls it |

**Editor** (design §8)

| Designed | Build |
| --- | --- |
| Small frame-node previews (off by default) | not built; the "previews off" chip is fixed text |
| Per-node GPU time | not built; "— ms" is fixed text |
| Ctrl+H hides unused sockets | built differently: Ctrl+H shows or hides defaulted parameter sockets for the session |
| Two-finger trackpad scroll pans | built differently: vertical scroll zooms; only scroll with a horizontal part pans |
| Shift+drag on a wire adds a reroute | built differently: Shift+click adds one; reroutes cannot be deleted |
| Breadcrumb "bank › palette › preset › group" | built as `<lane> › <name>` |
| Library recents and flash ⚠ badges | not built (recents are stored but not shown) |
| Perform workspace with the controls panel and step grid | built differently: Perform is a Properties view with Control and Step lane panels |
| Render workspace | a button that opens the existing offline workbench, which renders AVS presets only |
| Keys D, I, S unchanged (I and S open the controls panel and step grid) | I and S switch to the Perform view instead |
| Keys 1–9, K, [, ] write base values on all matching nodes, undoable (design §4.3) | not built; they patch the running layers and are reverted next frame |
| Key help per region | built as one help dialog |
| Output node holds the flash mode | built differently: the Output node shows the flash mode, but it is an engine setting saved in the browser, not in the graph |
| Directors controlled from Auto and Perform settings (design §8.5) | not built; the directors are off in Node Studio (`src/main.ts:2787`). Auto only commits a cued entry at the next bar line, or, with nothing cued, steps to the next preset every 8 bars (`src/studio-next/index.ts:424`) |
| Projector gets a small array of driven values per frame | built differently: the projector gets layer-field updates every frame |
| A plain-stack graph can be copied as the old preset hash | not built in the UI; Copy URL always writes `#g1.` |

**Schema** (design §2, §7)

| Designed | Build |
| --- | --- |
| `hiddenSockets` and `enabled` on every node | not built; `enabled` is a pass node prop |
| `meta.createdWith` | not built |
| Graph file field `graphVersion` | the field is `version` |

### 14.2 Design decisions and defaults that still stand

- Offline render of native graphs is not a recorded decision. The original design plan lists it as still open, with out of scope as
  the default until it is decided. The build follows that default.
- `/studio` still serves the Legacy Studio. The design plan switches it only after a live visual review.

