# Groups and the AVS node

This page covers the two Node Studio nodes that hold other material:

- A **group** wraps part of a graph into one node with its own sockets. You can reuse it, nest it and keep it in a library.
- The **AVS preset** node holds one classic Winamp AVS preset (`.avs`) exactly as its file bytes.

Everything here describes the build as it is. The design documents promise more in places. Those differences are listed only in
[Design and build differences](#design-and-build-differences).

New to the editor? Start with [editor-guide.md](editor-guide.md). For other nodes see [node-reference.md](node-reference.md). For
wiring signals into parameters see [signals-and-modulation.md](signals-and-modulation.md). The JSON layout of groups and AVS nodes is
in [graph-format.md](graph-format.md). Worked examples are in [cookbook.md](cookbook.md), and error help is in
[troubleshooting.md](troubleshooting.md). The overview is [README.md](README.md).

Source references use paths from the repository root, with line numbers, for example `src/graph/groups.ts:110-187`.

## Contents

- [Part 1: Groups](#part-1-groups)
  - [What a group is](#what-a-group-is)
  - [Three ways to make a group](#three-ways-to-make-a-group)
  - [Working inside a group](#working-inside-a-group)
  - [The interface: exposed parameters](#the-interface-exposed-parameters)
  - [Built-in groups: Sustain and Accent pulse](#built-in-groups-sustain-and-accent-pulse)
  - [Nesting](#nesting)
  - [Ungroup](#ungroup)
  - [The group library and group files](#the-group-library-and-group-files)
  - [Seeds and identity](#seeds-and-identity)
  - [How a grouped graph compiles](#how-a-grouped-graph-compiles)
  - [Group limits and error messages](#group-limits-and-error-messages)
  - [Known gaps in groups](#known-gaps-in-groups)
- [Part 2: The AVS preset node](#part-2-the-avs-preset-node)
  - [What the AVS node is](#what-the-avs-node-is)
  - [Getting an AVS node](#getting-an-avs-node)
  - [Sockets and compile rules](#sockets-and-compile-rules)
  - [What runs on the CPU and what runs on the GPU](#what-runs-on-the-cpu-and-what-runs-on-the-gpu)
  - [Editing: the ordered stack](#editing-the-ordered-stack)
  - [Session controls: power, mute and solo](#session-controls-power-mute-and-solo)
  - [Saving and reusing AVS presets](#saving-and-reusing-avs-presets)
  - [Compatibility](#compatibility)
  - [AVS limits](#avs-limits)
  - [Known gaps in the AVS node](#known-gaps-in-the-avs-node)
- [Design and build differences](#design-and-build-differences)
- [Code map](#code-map)

---

## Part 1: Groups

### What a group is

| Term | Meaning |
| --- | --- |
| **Definition** | The group's body (nodes, wires and comment frames), its declared interface, a name, an id and a version number. It is stored inside the graph, in the graph's `groups` list. |
| **Instance** | A node on the canvas whose kind is `group:<definition id>`. Its sockets are the definition's declared interface. |
| **Interface** | The group's ports. Each input port names the inner sockets or inner settings it feeds. Each output port names the inner output it reads. |
| **Port** | One declared socket of the interface. It has a socket id, a label and a type. |

Key facts:

- **A preset carries its own groups.** Every definition a graph uses is embedded in the graph. A saved file or a copied URL
  therefore works on any machine. The browser's group library only keeps copies for reuse.
- **Groups never change the picture.** Before compiling, the compiler flattens every instance back into ordinary nodes
  (`expandGroups`, `src/graph/groups.ts:110-187`, called first by `compileGraph`, `src/graph/compile.ts:97-99`). The renderer and
  the signal program receive the same flat graph as before groups existed. The CPU check groups and ungroups every preset of the
  V2 bank (`PRESETS`, 16 presets) and gets an identical compiled preset back (`tools/graph-groups-check.ts:3, 26-40`). The 20
  legacy native scenes (`LEGACY_PRESETS`, "Native · legacy scenes" in the library) are not part of that loop
  (`tools/graph-check.ts:59`).
- **All definitions sit in one flat list** on the root graph, including nested ones. A nested group is simply a `group:<id>` node
  inside another definition's body.
- **One definition per instance, in practice.** The format allows several instances to share one definition, each with its own
  input values. But every editor action that makes an instance (Ctrl+G, library insert, paste, Shift+D) creates a new definition
  copy, for example `sustain-2`, or `<id>-2` on paste (`src/graph/groups.ts:189-191, 207-209, 287`;
  `src/studio-next/model.ts:546-551, 561-563`). So an edit inside a group changes only that one instance. A shared definition
  occurs only in hand-edited JSON.

### Three ways to make a group

| Way | How | Inner ids after flattening | Ports |
| --- | --- | --- | --- |
| **Group selected** | Select nodes, then press **Ctrl+G**. Also: Node menu › "Group selected · Ctrl+G", or the "Group selected" button on the Groups library tab. | Unchanged at the root or under other Ctrl+G levels, so the layers keep their seeds. Inside a library, pasted or duplicated instance they change (see [Seeds and identity](#seeds-and-identity)). | One port for every wire that crosses the edge of the selection. |
| **Insert from the library** | Click a row on the Groups library tab, or choose "Group · \<name\>" in the Add search (Shift+A, Tab, or right-click the empty canvas). | `<instance id>/<inner id>`. New seeds. | As declared in the definition. |
| **Copy, paste, duplicate** | Ctrl+C then Ctrl+V, or Shift+D, on a selected instance. | `<new instance id>/<inner id>`. New seeds. | Same as the original. |

See [Seeds and identity](#seeds-and-identity) for why the id column matters.

#### Group selected (Ctrl+G)

What happens (`groupSelection`, `src/graph/groups.ts:206-234`):

- The new definition is named **"Group"**. Its id is `group`, then `group-2`, `group-3` and so on. The instance takes the same id
  where it is free, and its label is "Group".
- The instance sits at the top-left corner of the selection (the smallest x and y). Inner positions become relative to it.
- Wires between two selected nodes move inside the group. Wires between two outside nodes stay where they are.
- **Every wire that enters the selection becomes one input port:**
  - Socket id: `<inner node id>-<socket>`. Characters other than letters, digits, `_` and `-` become `-`. A suffix (`-2`, `-3`…)
    keeps it unique.
  - Label: `<inner node label or id> · <socket label>`.
  - Type, and Live or Structural, are copied from the inner socket.
  - Default: the inner node's current stored value.
  - The outside wire now ends on the new port of the instance.
- **Every inner output that feeds the outside becomes one output port.** All outside wires from that inner output share the port.
- Inner sockets with no crossing wire are **not** exposed. Declare more ports later with Ctrl+E inside the group
  ([Declaring ports](#declaring-ports-ctrle)).
- Comment frames on the canvas are not moved into the group.
- You can group a whole layer (pass node, Mix and Gate), including its picture-spine wires. The compiled picture stays identical
  (`tools/graph-groups-check.ts:36-39`).
- Ctrl+G also works inside a group. Ports of the outer group that pointed at the selected nodes are rerouted through new ports on
  the new nested instance (`src/studio-next/model.ts:287-310`). Inside a library, pasted or duplicated instance this changes the
  grouped nodes' flat ids, and with them their seeds (see [Seeds and identity](#seeds-and-identity)).
- The whole action is one undo step.

To rename: the instance label is the **Label** field in Properties › Node. The definition name is the **Name** field in
Properties › "Group · declared interface".

#### Insert from the library

- The Groups library tab has two sections, **Built-in groups** and **Saved groups**. Each row shows the name and
  `v<version> · <n> in`, where `<n>` is the number of input ports (`src/studio-next/index.ts:57`).
- Clicking a row adds an instance at the centre of the canvas. The Add search option "Group · \<name\>" adds it at the pointer.
- Every definition in the inserted set is **copied** into your graph. If its id is already taken, the copy gets `-2`, `-3` and so on
  (`sustain` becomes `sustain-2`), and nested references are updated to match (`insertGroupBundle`,
  `src/graph/groups.ts:284-293`). Two inserts of the same library group are therefore independent copies.
- The new instance gets the definition name as its label and every port default as its input value. It also records
  `groupVersion` and `libraryGroup` (the library id that "Update from library" looks for; `src/studio-next/index.ts:54`).

#### Copy, paste and duplicate

- Copying an instance also copies its definition and every nested definition (`src/studio-next/model.ts:529-537`).
- Pasting renames a definition whose id already exists (`<id>-2`). Each pasted instance gets a **new seed identity**
  (`src/studio-next/model.ts:538-560`).
- The clipboard is internal to Node Studio, not the system clipboard. It survives opening another document, so you can carry a
  group from one preset to another.

### Working inside a group

- **Enter:** focus the instance and press **Enter**, or click **Enter group** on the node body or in Properties.
- **Leave:** press **Alt+↑**, or click **Alt+↑ back** in the editor header.
- The editor header breadcrumb shows `<preset name> › <instance id> › …` (`src/studio-next/index.ts:203`).
- You cannot open the same definition twice in one path, and you cannot go deeper than 16 levels (`src/studio-next/model.ts:245-250`).
- Inside, the canvas shows the definition body. Edits change the definition. Because every editor action gives a new instance
  its own definition copy, an edit normally reaches only this instance. It reaches several instances only when hand-edited JSON
  makes them share one definition.
- Two virtual cards frame the body (`src/studio-next/index.ts:284`):

  | Card | Where | Sockets |
  | --- | --- | --- |
  | **Group input** | left of the body | each declared **input** port appears here as an output socket |
  | **Group output** | right of the body | each declared **output** port appears here as an input socket |

  Both cards carry the note "Declared ports · Ctrl+E exposes a socket". They are drawn only while you are inside, and they are
  never saved as nodes. Wires from Group input to inner sockets, and from inner outputs to Group output, show the bindings. A
  binding to an inner setting (a structural field, see below) has no wire.
- Clicking either card shows "\<name\> · interface" in Properties. So does clicking empty canvas inside a group
  (`src/studio-next/index.ts:336`).
- **Undo** is one history for the whole document. Edits inside a group are ordinary undo steps, and Ctrl+Z works across scopes. The
  history keeps 64 steps (`src/studio-next/model.ts:33-55`).
- **Pan and zoom** inside a group last only while that group stays open. Leaving drops the inner view. Entering always frames
  the group body afresh, and leaving re-frames the view you return to, which replaces the root pan and zoom you had before
  entering (`src/studio-next/index.ts:58-59, 306-308`; `src/studio-next/model.ts:249, 254, 592-596`). Only the root view is saved
  in the file.
- Meters, driven values and pass chips inside a group show the running values of the flattened nodes
  (`src/studio-next/model.ts:218-244`). Exception: inside a Ctrl+G group that sits in a library, pasted or duplicated instance,
  the lookup misses the compiled node (see [Seeds and identity](#seeds-and-identity)).

### The interface: exposed parameters

#### Ports

| Port field | Input port | Output port |
| --- | --- | --- |
| Socket id (`name`) | yes | yes |
| Label | yes | yes |
| Type | `frame`, `signal`, `trigger`, `audio`, `color`, `vector`, `bool` or `text` | same |
| Default | optional value used when an instance stores none | — |
| Write | **Live** (drivable) or **Structural** | — |
| Targets / source | one or more inner input sockets, or inner settings (props paths) | one inner output socket |

The types are defined in `src/graph/schema.ts:60-77`. On the instance node, each input port is an input socket and each output
port is an output socket (`groupSockets`, `src/graph/catalogue.ts:87-92`).

#### Live and Structural ports

| | Live port | Structural port |
| --- | --- | --- |
| Shown as "Write" | Live | Structural |
| Wire from outside | Accepted when the types match | Accepted only for `frame`, `color` and `audio` ports. Other types are refused by the editor. |
| What a wire does | Drives the inner socket(s) every frame. The stored value stays and comes back when you cut the wire. | A frame or colour wire is plain wiring. |
| Typical binding | a pass parameter, a Mix opacity | Gate timing in Sustain; the `a`/`b`/`in` frame inputs of a grouped layer |

Two rules decide what can be Live (`validateInterface`, `src/graph/groups.ts:69-101`):

- A port bound to an inner **setting** (a props path such as a Gate's `envelope.holdBeats`) must be Structural.
- A Live port cannot feed an inner socket that is itself not drivable.

What happens to a wire into a structural port that is not `frame`, `color` or `audio` (for example Division, Attack, Hold,
Release, or any port bound to a settings path):

- **In the editor** the drag is refused silently. `connect` calls `connectionProblem` first, which returns "This setting cannot be
  driven." That message is stored in `lastError` and never shown, so no wire appears and nothing is reported
  (`src/studio-next/model.ts:64, 484-488`).
- **In a graph file that already contains such a wire** (for example hand-edited JSON), the compile refuses it with
  `group-structural`: "Group timing and other structural settings cannot be driven per frame." (`src/graph/groups.ts:171`;
  `tools/graph-groups-check.ts:55-56` tests both refusals).

#### Instance values (base values)

- Each instance stores its own value for each input port. If it stores none, the port default is used.
- At compile time the value is written into the inner node before flattening (`src/graph/groups.ts:131-142`). For a pass
  parameter it goes under the key the pass already stores, so alias keys survive (`applySocketBase`, `src/graph/groups.ts:44-51`).
  For a pass colour socket it sets the layer's palette slot (`primary`, `secondary`, `accent` or `bg`).
- Edit instance values on the node body, or in Properties › **Inputs** on the selected instance.
- A wire into a Live port overrides the value per frame. The Driver panel shows the instance socket as the destination
  (`src/graph/compile.ts:107-111`). See [signals-and-modulation.md](signals-and-modulation.md).

#### Declaring ports (Ctrl+E)

- Inside the group, click a socket to select it, then press **Ctrl+E** (or Node menu › "Expose socket · Ctrl+E").
- With no socket selected, Ctrl+E opens a menu of the focused node's sockets: "Input · \<label\>" and "Output · \<label\>".
- Outside a group, Ctrl+E shows "Enter a group, then select a socket to declare its interface."
- Exposing an **input** (`exposeInput`, `src/studio-next/model.ts:350-359`):
  - Socket id `<node id>-<socket>` (made unique), label = the socket label, type and Live/Structural from the socket.
  - Default = the current value (for a pass colour socket, the palette slot).
  - **Any inner wire into that socket is removed.** A declared input cannot compete with an inner wire.
  - Exposing the same socket again returns the existing port.
- Exposing an **output** reuses an existing port for the same inner output (`src/studio-next/model.ts:360-368`).
- You cannot create a port by dragging. Dragging only binds ports that already exist.
- The editor has no way to expose an inner **setting** (for example a Gate's hold time) as a structural port. The model function
  exists (`exposeField`, `src/studio-next/model.ts:369-382`) and is tested, but no UI calls it. The built-in groups ship with such
  ports.

#### Binding and unbinding

- **Bind an input:** drag from a socket on the Group input card to an inner input. One port can feed several inner sockets.
  Binding removes any inner wire into that socket and any other port's binding to it (`bindGroupInput`,
  `src/studio-next/model.ts:383-387`).
- **Bind an output:** drag an inner output onto a socket of the Group output card. It replaces the previous source
  (`src/studio-next/model.ts:388-392`).
- **Unbind:** Alt+drag the bound inner input, or the Group output socket (`src/studio-next/model.ts:490-494`). A Ctrl+drag cut
  line also cuts these wires, as one undo step.
- An input port with no target, or an output port with no source, is a **draft**. A draft is a compile error, for example
  "'\<label\>' is not connected inside." The last good picture keeps playing while you finish wiring
  (`tools/graph-groups-check.ts:99-107`).

#### The "Group · declared interface" panel

Select an instance, or work inside a group with nothing selected, to see this panel in Properties (`renderGroupInterface`,
`src/studio-next/index.ts:61-62`).

- **Name** (editable) is the definition name. **Version** is read-only.
- Note: "This preset embeds its definition. Library changes apply only when you choose Update from library."
- One section per port, headed "In · \<label\> · \<type\>" or "Out · \<label\> · \<type\>", with:
  - **Label** and **Socket id**;
  - **Default** (inputs that have one; a port named `division` offers the division list);
  - **Write**: Live or Structural;
  - the targets (`<node> · <socket or settings path>`), or **Source** (`<node> · <socket>` or "Unconnected");
  - **Remove declaration**.
- Label, Default and Remove declaration are editable **only while you are inside that group**.
- Buttons: **Save to Groups**, **Export group…**; on an instance also **Enter group** and **Ungroup**; and **Update from library**
  when the saved library holds a copy of this group.

**Remove declaration** deletes the port, removes that value from every instance and deletes wires to or from that port, everywhere
in the document (`src/studio-next/model.ts:396-405`).

**Changing a default does not reach existing instances that store their own value.** Ctrl+G and library inserts copy every default
into the new instance (`src/graph/groups.ts:202, 232, 291`). A new default therefore applies only to new instances, or to ports an
instance has no value for. To change an existing instance, edit its value.

### Built-in groups: Sustain and Accent pulse

Both are on the Groups library tab under "Built-in groups" (`BUILTIN_GROUPS`, `src/graph/groups.ts:295-301`).

| Group | Id | Division | Attack (beats) | Hold (beats) | Release (beats) |
| --- | --- | --- | --- | --- | --- |
| **Sustain** | `sustain` | `2bar` | 0 | 8.5 | 2 |
| **Accent pulse** | `accentPulse` | `beat` | 0.02 | 0.12 | 0.55 |

Each one wraps a single native **Gate** node: Euclid 1 of 1, probability 1, offset 0, lands on `start`. The interface is:

- Four **Structural** inputs bound to the Gate's settings: **Division** (`text`), **Attack (beats)**, **Hold (beats)** and
  **Release (beats)** (`signal`).
- One output, **Gate** (`gate`, a `signal`).

How to use one:

1. Insert it from the Groups tab.
2. Wire its **Gate** output into a Mix's **Gate** input (the `factor` socket).
3. Set Division, Attack, Hold and Release on the instance.

After flattening, a real Gate node feeds the Mix's Gate input. So the group becomes that layer's own trigger, envelope and anchor,
exactly as a Gate node would (`src/graph/compile.ts:232-241`; tested in `tools/graph-groups-check.ts:42-53`). Editing **Hold** on
the instance changes the layer's hold time.

Notes:

- The timing inputs cannot be driven. The editor silently refuses a wire into them (no message). Only a graph file that already
  holds such a wire gets the `group-structural` compile error.
- On the instance, Division is a plain text field in Properties › Inputs. Type a division key such as `beat`, `bar` or `2bar`. The
  full list is in [node-reference.md](node-reference.md). When the group feeds a Mix's Gate input, an unknown key fails the
  compile (the preset validator checks the division).
- Wired into anything other than a Mix's Gate input (for example a pass parameter), the output behaves like a Gate used as a plain
  signal. See [signals-and-modulation.md](signals-and-modulation.md).

### Nesting

- A group may contain instances of other groups, up to **16 levels** (`MAX_GROUP_DEPTH`, `src/graph/groups.ts:14, 127`).
- A group may not contain itself, directly or through other groups (`group-recursion`, `src/graph/groups.ts:126`).
- The flattened graph may hold at most **4096 nodes**. The count covers the root's nodes and every inner node; group instance nodes
  themselves are not counted (`MAX_EXPANDED_NODES`, `src/graph/groups.ts:15, 121`).
- Flattened ids nest with `/`, for example `a/b/inner`.
- Copies, library inserts and group files always carry the nested definitions they need.

### Ungroup

Select an instance, then press **Alt+G**. Also: Node menu › "Ungroup · Alt+G", or **Ungroup** in Properties
(`ungroupInstance`, `src/graph/groups.ts:236-264`).

- It removes **one level**. Nested instances stay instances.
- The instance's values are written into the inner nodes. Outside wires reconnect to the inner sockets and outputs.
- The flat runtime ids are the same before and after, so the look does not change. Nodes from a Ctrl+G group get their original
  ids back. Nodes from a library or pasted instance come out as `<instance id>/<inner id>`. (A Ctrl+G group nested in a library,
  pasted or duplicated instance is the exception, see [Seeds and identity](#seeds-and-identity).)
- The definition's comment frames are copied onto the canvas.
- **At the root**, the definition is deleted from the graph unless another instance still uses it. **Inside a group**, the inner
  definition is always kept, even when nothing uses it any more. The check looks at the document's whole `groups` list, where the
  parent definition still holds the instance being ungrouped (`src/graph/groups.ts:262-263`; `src/studio-next/model.ts:206-210,
  315-327`).
- Ungroup inside a group keeps the outer group's ports bound (`src/studio-next/model.ts:311-331`).
- Ungroup silently does nothing when:
  - an ungrouped id would collide with an existing node ("Ungrouped node id '\<id\>' collides.", `src/graph/groups.ts:250`);
  - a port bound to an inner **setting** (props path) has an outside wire ("Structural group inputs cannot have wires.",
    `src/graph/groups.ts:255`);
  - an outside wire reads an output port with no source ("Unconnected group output.", `src/graph/groups.ts:257`);
  - the definition's interface fails validation, for example a draft port, a type mismatch or a port that competes with an inner
    wire (`validateInterface` runs first, `src/graph/groups.ts:240`).

  Structural frame or colour ports with wires, such as the `a`, `b` and `in` inputs of a grouped layer, ungroup normally
  (`tools/graph-groups-check.ts:37-39`). The reason for a refusal is not shown (`src/studio-next/model.ts:284-286`; see
  [Known gaps in groups](#known-gaps-in-groups)).

### The group library and group files

**Save to Groups** (Properties button; `saveGroupLibrary`, `src/studio-next/index.ts:55`):

- Saves the definition and all nested definitions in this browser, under localStorage key `aaavs-node-studio-groups-v1`. The
  library is per browser profile, not part of any preset.
- Version: if the library already holds a copy with this id, the new version is that copy's version + 1. Otherwise it is the
  definition's own version.
- It also writes the new version into the open document. That is an undoable edit.
- Notice: "Saved \<name\> · version \<N\>. Existing presets keep their embedded copy."

**Saved rows** on the Groups tab have **Export** and **Remove saved copy** buttons. With nothing saved, the tab shows "Make a group
with Ctrl+G, then choose Save to Groups in its properties. Presets embed a versioned snapshot."

**Files:**

| Action | Where | Result |
| --- | --- | --- |
| Export | **Export group…** in Properties, or **Export** on a saved row | downloads `<name>.aaavs-group.json` |
| Import | **Import group…** on the Groups tab (accepts `.json` and `.aaavs-group.json`) | stores the group in the library, replacing a saved copy with the same id. It does not add an instance. Notice: "Group snapshot imported. Choose it to add an instance." |

Ctrl+O cannot open a group file. It treats the file as a preset and fails. Use **Import group…**.

**Group file format** (`GroupBundle`, `src/graph/groups.ts:22`; read by `parseGroupBundle`, `src/graph/groups.ts:274-283`):

```json
{
  "version": 1,
  "root": "<definition id>",
  "groups": [
    { "id": "…", "name": "…", "version": 1,
      "interface": { "inputs": [], "outputs": [] },
      "nodes": [], "links": [], "frames": [] }
  ]
}
```

- `groups` holds the root definition and every nested definition it uses.
- Refusals: "Unsupported group library file." (wrong version, or `root`/`groups` missing); "Group library definitions are missing
  or duplicated."; "Group library dependencies are incomplete."
- Recursion is not checked when the file is read. It is refused when a graph using it compiles.

**Update from library** (`updateGroupBundle`, `src/studio-next/model.ts:342-349`):

- Shown when the library holds a copy whose id matches the instance's `libraryGroup` (or the definition id).
- It replaces this graph's definition with the saved copy and keeps the definition id. Instance values are kept
  (`tools/graph-groups-check.ts:136-143`). It is one undo step.
- A library change never alters an existing preset by itself. Updating is always this explicit button.

### Seeds and identity

A node's id seeds every random decision made for it: a layer's probability rolls and seeded pass effects, and the Random and Pulse
signal nodes (`layerSeed`, `src/layers.ts:151-153`; `nodeSeed`, `src/graph/signals.ts:345-348`). The id used is the **flat** id
after groups are flattened (`src/graph/groups.ts:143`).

| How the instance was made | Flat id of an inner node `x` | Effect |
| --- | --- | --- |
| Ctrl+G at the root, or under other Ctrl+G levels | `x` (unchanged) | The picture is exactly as before grouping. |
| Library insert | `<instance id>/x` | Fresh seeds per instance. |
| Paste or Shift+D | `<new instance id>/x` | Fresh seeds. A duplicate may look different from its original. |
| Library or pasted instance nested inside another group | `<outer>/<inner instance>/x` | — |
| Ctrl+G inside a library, pasted or duplicated instance | `<outer>//x` (an empty path segment) | Grouping there changes the nodes' flat ids, so their seeds change. |

Why the last row: a Ctrl+G instance has `preserveIds: true` and no `runtimeNamespace` (`src/graph/groups.ts:232`). Its body is
expanded under `joinId('<outer>', '')`, which is `<outer>/` (`src/graph/groups.ts:30, 143`), so an inner node `x` becomes
`<outer>//x`. The editor's `runtimeId` skips the empty part and looks for `<outer>/x` (`src/studio-next/model.ts:223-224`), so meters,
driven values and pass chips inside such a group miss the compiled node.

Practical advice:

- Use **Ctrl+G** to tidy a finished graph without changing its look.
- Use **paste** or **Shift+D** when you want a variation with fresh randomness.

### How a grouped graph compiles

For developers. `compileGraph` (`src/graph/compile.ts:97-112`) does this:

1. **Flatten** with `expandGroups`. For each instance, in order:
   1. The definition must exist (`group-missing`).
   2. It must not already be on the expansion path (`group-recursion`).
   3. The path must be shorter than 16 (`group-limit`).
   4. `validateInterface` checks the ports.
   5. Every stored instance value must name a declared input (`group-interface`).
   6. Instance values (or defaults) are written into copies of the inner nodes. The definition itself never changes.
   7. The body is expanded recursively under the instance's namespace and offset by the instance position.
2. **Rewire.** A wire into an instance input goes to every target of that port, recursively. A wire from an instance output comes
   from the port's inner source. Every resolved wire must join compatible sockets (`group-type`).
3. **Check ids.** Duplicate flat ids are refused (`group-id`). The flat graph has no `groups` list.
4. **Compile the flat graph** as usual.
5. **Re-address diagnostics.** An error or warning on an inner node is moved to the top-level instance, and its `path` lists the
   instance ids down to the inner node. Inside a group, the editor uses the path to mark the right inner node
   (`diagnosticNode`, `src/studio-next/index.ts:93`).
6. **Re-address drive targets.** A wire from the root into an instance gets `destination` = the instance socket and
   `resolvedDestination` = the inner socket.

A group refusal stops the compile with exactly one error. It is addressed to the top-level instance and has no `path`.

### Group limits and error messages

| Limit | Value |
| --- | --- |
| Nesting depth | 16 levels (also the most group scopes the editor will open) |
| Flattened graph | 4096 nodes |
| Recursion | none allowed |
| Wires per input | one, also after flattening |
| Structural ports | cannot be driven per frame |
| Library | this browser only (localStorage) |

| Code | Message (as built) | Typical cause |
| --- | --- | --- |
| `group-missing` | "Group definition '\<id\>' is not in this graph." | Hand-edited JSON lost a definition. |
| `group-recursion` | "Group '\<name\>' recursively contains itself." | A definition contains an instance of itself. |
| `group-limit` | "Group nesting is limited to 16 levels." / "Expanded graph exceeds 4096 nodes." | Too deep, or too large. |
| `group-interface` | "\<name\>: '\<label\>' has no inner target." / "…targets a missing inner node." / "…two interface inputs feed the same inner field." / "…'\<label\>' competes with an inner wire." / "…'\<label\>' is not connected inside." / "…'\<key\>' is not a declared input." / "…input port names must be nonempty and unique." | A draft port, or an instance value for a port that no longer exists. |
| `group-type` | "\<name\>: '\<label\>' has an incompatible inner input." / "…has an incompatible inner output." / "…does not match its structural field." / "…has an incompatible base value." / "A group wire joins incompatible or missing sockets." | Port type and inner socket disagree. |
| `group-structural` | "Group timing and other structural settings cannot be driven per frame." / "\<name\>: structural fields cannot be driven per frame." / "\<name\>: '\<label\>' is a structural input." | First message: a graph file (for example hand-edited JSON) holds a wire into a port bound to an inner setting; the editor itself never creates such a wire. Other two: a Live port is bound to an inner setting or to an inner socket that is not drivable (`src/graph/groups.ts:86, 90`). |
| `group-id` | "Expanded node id '\<id\>' collides. Duplicate the group with fresh identity." | A Ctrl+G group's inner id equals a node outside it. |

Messages from `src/graph/groups.ts:69-187`. For fixes, see [troubleshooting.md](troubleshooting.md).

### Known gaps in groups

Found by reading the code. They are not verified in a browser.

- **Refused group actions are silent.** "Select nodes to make a group.", "Ungrouped node id '\<id\>' collides.", "Structural group
  inputs cannot have wires." and "That declaration cannot feed this input." are stored but never shown. The action simply does
  nothing (`src/studio-next/model.ts:284-286`).
- **Refused wires are silent too.** A drag onto a socket that cannot take the wire (for example a structural timing port: "This
  setting cannot be driven.") leaves `lastError` set, and the page never reads `lastError`. No wire appears and no message is
  shown (`src/studio-next/model.ts:64, 484-488`).
- **Ctrl+G inside a library, pasted or duplicated instance changes seeds,** and meters inside the new group miss their nodes,
  because the flat id gains an empty segment (`<outer>//x`). See [Seeds and identity](#seeds-and-identity).
- **Ungroup inside a group leaves the inner definition behind,** unused, in the graph's `groups` list.
- **Inside a group, a group-level refusal is not attached to any node.** It shows only in the editor header error count. Leave the
  group to see it on the instance (`src/studio-next/index.ts:93`).
- **`groupVersion` is recorded but never read.** Nothing warns when an instance's definition is older than the library copy.
- **"Update from library" leaves old nested definitions in the graph.** If the new version drops an input that the instance still
  stores a value for, the compile fails with "'\<key\>' is not a declared input."
- **Unused definitions stay in the graph** and are never checked.
- **Dragging a wire from a signal output and choosing Sustain or Accent pulse** inserts the group but cannot connect it: its first
  signal input is structural (`src/studio-next/index.ts:437`).
- **A structural port bound to a drivable inner socket passes the check.** The editor blocks wires into it, but a hand-written JSON
  wire would compile and drive it.
- **A port whose socket id is exactly `color`** is edited through the instance's palette field by the generic Properties helpers
  (`src/studio-next/index.ts:90, 95`). Ports made by the editor are never named that way.

---

## Part 2: The AVS preset node

### What the AVS node is

- One classic AVS preset (Winamp's Advanced Visualization Studio, `.avs` file) as one node. Kind `avs-preset`
  (`src/graph/avs-node.ts:27`).
- It stores the **file bytes** (base64). The bytes are the source of truth. Decoded values are only for display
  (`src/graph/avs-node.ts:1-10`).
- It also stores a **stable id per record** (in pre-order), the next free id, and the preset name (`AvsNodeProps`,
  `src/graph/avs-node.ts:29-36`). Ids follow their records when you reorder them, so per-record controls stay attached.
- An untouched node exports exactly the bytes it imported. The CPU check opens every `.avs` file of the development corpus (not part of this repository) as AVS nodes and
  gets byte-identical files back, also after a reorder and its reverse (`tools/graph-check.ts:61-95`).

### Getting an AVS node

- **Library › Presets:** the AVS sections, headed `AVS · <collection>`. They hold the bundled presets, **My AVS** (presets you
  saved in this browser) and a local collection when the server provides one. Click a row to load it.
- **Open… or Ctrl+O** an `.avs` file, or drop one onto the window.

The result is a new graph (`avsToGraph`, `src/graph/migrate.ts:76-87`):

- Graph name = the preset name (a file's name without `.avs`). Seed 0.
- One AVS node, id `~avs`, wired from its `frame` output into an Output node, id `~output`.
- No Palette, no Black, no Post.

A file the AVS parser rejects does not open. The parser's message appears as a notice.

The AVS node is **not** in the Nodes tab or the Add search. You can still copy and paste an existing one.

### Sockets and compile rules

| Socket | Type | Notes |
| --- | --- | --- |
| `audio` (Audio) in | audio | Cannot be connected: no node in this build outputs `audio`. The preset gets its audio straight from the engine. |
| `frame` (Frame) out | frame | Must go straight to Output. |

There are no other sockets (`src/graph/catalogue.ts:48`). No AVS field can be exposed or driven.

**One picture is one lane.** A graph shows either one AVS preset or one native layer chain, never both
(`src/graph/compile.ts:139-174`):

| Graph shape | Result |
| --- | --- |
| AVS node → Output | Compiles to the AVS lane. Header: lane crumb "AVS", status chip "compiles · AVS bytes". |
| AVS node → Post → Output | `post-on-avs`: "Post has no effect on AVS presets yet. Remove it." |
| AVS node at the bottom of a Mix chain (into Mix **A**) | `two-lanes`: "An AVS preset and native layers can't share one picture yet: the renderer runs one lane at a time. Cue the other as its own preset." |
| AVS node into Mix **B** | `branch`: "B must be a layer (a source or an effect), not another part of the chain." |
| Bytes cannot be read | `avs-bytes`: "This AVS preset cannot be read: \<parser message\>" |

Other rules:

- The AVS lane needs no Palette and no Black.
- Signal nodes in an AVS graph still run for their meters, but **nothing can drive the AVS preset**. The compiled signal program has
  no targets (`src/graph/compile.ts:146`), and the engine skips driven writes while the AVS lane is active
  (`src/main.ts:2148-2170`).
- A second AVS node that does not reach Output only gets an "unused" warning. Warnings are not shown in the UI.
- An AVS node may sit inside a group, because flattening does not care about node kinds. See the session-control gap below.

### What runs on the CPU and what runs on the GPU

| Part | Where it runs |
| --- | --- |
| Graph compile and signal meters | CPU, Node Studio page |
| AVS audio, step 1: the engine waveform resampled to 576 left + 576 right samples (`fillAvsPcm`) | CPU, main thread, in the worker client's `render` before the samples are posted to the worker (`src/avs-worker-client.ts:173-180`, `src/avs/frame-utils.ts:31`) |
| AVS audio, step 2: AVS-style waveform and spectrum bytes; **AVS's own beat detector** | CPU, AVS render worker (`src/avs-render.worker.ts:197`, `src/avs/audio.ts:56-80`) |
| The effect chain and its EEL code | CPU, worker, on a packed 0x00RRGGBB framebuffer (`src/avs/executor.ts:186-233`) |
| Some effects at the very end of the chain | GPU (WebGPU), when eligible (below) |
| Presentation to the screen | WebGPU; a 2D canvas when WebGPU is missing |
| Flash limiting | follows the shared flash mode: **limit** (default), **strict** or **off**, set from the transport's Flash menu or the Output node's Photosensitivity › Flash mode (`src/studio-next/index.ts:349, 411`; `src/main.ts:966-973`). With **off**, the main window shows the AVS picture without limiting (`src/main.ts:1226-1229`, `src/flash-gate.ts:71-74`). The projector always stays limited (`src/main.ts:292`). |

The AVS preset does not read the song map, the Studio's beat clock or any signal node. Its beat comes from AVS's own detector.

The worker needs `Worker` and `OffscreenCanvas` (`src/avs-worker-client.ts:113-115`). If the worker cannot start, the preset runs on
the main thread on the CPU, with no GPU lane (`src/main.ts:1092-1132`).

**Which effects can move to the GPU** (`src/avs/gpu-preset-plan.ts:42-60`):

- Only a **suffix**: consecutive eligible effects at the end of the root list. Everything before them runs on the CPU. The CPU frame
  is then uploaded and the GPU passes finish it.
- Only when the root **clears every frame**. Otherwise the CPU needs the result as next-frame feedback, and everything stays on the
  CPU.

| GPU lane | Eligible at the end of the root list | Accuracy |
| --- | --- | --- |
| **GPU exact** (default) | Blur (modes 1 to 3); pointwise colour effects, fused into one pass (Fadeout, Color Clip, Brightness, Invert, Fast Brightness, and the APEs Channel Shift, Color Reduction and Multiplier, each with conditions); Movement with a built-in effect (2 to 17, not source-mapped); Roto Blitter (no beat reverse or beat scale); Blitter Feedback (no change-on-beat, scale not 32); Holden03 Convolution | byte-exact |
| **GPU 120** (opt-in) | Everything above, plus one Dynamic Movement, one point-mode SuperScope, or one custom Movement with EEL code, at the end of the root list, under conditions | approximate (float maths) |

- **Fail-closed:** a failed GPU 120 Dynamic Movement, custom Movement EEL or GPU convolution pass makes the worker drop its GPU
  parts and rebuild the full CPU chain (`src/avs-render.worker.ts:409-434, 459-470`). A failed GPU 120 SuperScope drops only the
  enhanced passes: the worker plans the exact GPU suffix and the GPU convolution again and keeps them, as on the GPU exact lane
  (`src/avs-render.worker.ts:436-458`). A pass that fails while drawing has that same frame re-rendered on the CPU
  (`src/avs-render.worker.ts:196-216`).
- After **3 GPU device losses** the worker stays on CPU presentation (`src/avs-render.worker.ts:45-46`).
- **Session controls turn the GPU suffix off.** When any record is powered off, muted or soloed, and the preset has GPU parts, the
  worker rebuilds the exact full CPU chain (`src/avs-render.worker.ts:134-158`). The GPU parts return only on the next load of the
  preset.

**Switch the lane** with the transport button **GPU exact** / **GPU 120** (`src/studio-next/index.ts:412`). The choice is saved in
localStorage key `aaavs.gpuLane`, shared with the Legacy Studio (`src/main.ts:321`). Switching restarts the worker and reloads the
preset, keeping session controls (`src/main.ts:940-966`).

**Display settings** are in the picture's "···" menu: AVS upscale (U), AVS raster (V) and AVS frame lock (F). They change
presentation only, never the bytes.

### Editing: the ordered stack

**Enter** the stack with **Enter ordered stack** on the node, **Enter stack** in Properties, or Enter on the focused node. The
picture shrinks to 158 px high. **Leave** with **Alt+↑** or **Alt+↑ back**.

The stack is its own view, not a group. Record order is execution order, so it is drawn as one vertical column
(`renderAvsInterior`, `src/studio-next/index.ts:370-392`):

- A **Preset input** card (Audio, Beat; note "One ordered executor. Its bytes remain authoritative.").
- A **root card**: the graph name, `AVS 0.<version> · ordered stack`, rows "Audio · 576-sample L/R" and "Beat".
- **One card per record**, in order, indented 24 px per nesting level. The title is the record path and the renderer name, for
  example `2.1  Buffer Save`. Effect List cards show `in <blend> · out <blend>`, plus "· clear" and "· off" when they apply. Other
  cards show their typed fields, the first 150 characters of their code (init, frame, beat, point, expression) or a Comment's text,
  then a summary and the payload size.
- A frame drawn around the children of each Effect List.
- **Order dependencies:** arcs from Buffer Save to its restore, labelled "buffer N · save / restore" or "saved later · restored next
  frame", and a bracket for Set Render Mode, labelled "line state: \<blend\> · \<width\> px (later siblings)".
- A **Preset output** card (Frame; note "The parent graph sees one AVS preset node.").

The header chip shows "\<n\> B · byte-exact round trip" when the bytes decode, or "\<n\> B · decode error". The chip is a label, not
a fresh byte comparison.

**Select** a record by clicking it, or with ↑, ↓, Home and End.

**Reorder** records within the same Effect List:

- Drag a record onto a sibling.
- **Alt+↓** moves the selected record one place later.
- **↑ earlier** and **↓ later** in Properties › Session.
- Dropping onto a record in another list is refused: "Reorder records within their own Effect List."
- Each reorder is one undo step. Undo restores the exact bytes (`tools/studio-next-model-check.ts:190-198`).

**Adding and deleting records is not possible.** The Add search shows "AVS is an ordered byte stack. Reorder its existing records;
effect encoders are planned for phase 3."

**Record Properties** (`renderAvsProperties`, `src/studio-next/index.ts:397-406`). The header shows the path, the renderer name and
"\<n\> B payload · stable record \<id\>".

| Group | Contents | Saved in bytes? Undoable? |
| --- | --- | --- |
| **Source** | Typed fields, marked ⟳: **Blur** (mode, round up), **Buffer Save** (direction, buffer, blend, alpha), **Set Render Mode** (enabled, blend, alpha, line width). An **Effect List** has an editable "Enabled in bytes", read-only Input blend, Output blend, Clear and Beat render, and its list code read-only. Effects with code show their values and "Code · decoded view" read-only. A Comment shows its text. | yes / yes |
| **Session** | P, M, S, ↑ earlier, ↓ later | P/M/S: no / no. Reorder: yes / yes |
| **Bytes** | Round trip, Effect id, the raw payload as hex with **Apply hex**, and **Save .avs** | yes / yes |

- Each byte edit re-encodes only that record. All other bytes are written back unchanged (`src/avs/editor-model.ts:142-190`).
- **Every byte edit reloads the preset and restarts its feedback.** The panel says: "These fields reload the preset and restart its
  feedback. AVS field drivers are reserved for phase 3."
- Raw hex needs pairs of hexadecimal digits ("Raw hex needs pairs of hexadecimal digits."). An Effect List's payload cannot be
  replaced this way.
- Code is read-only in decoded form: "Edit the authoritative raw payload below; decoded EEL remains a read-only view until dedicated
  encoders arrive."

**Broken bytes.** If a node's bytes cannot be decoded (for example after a hand edit of the JSON), the compile fails with
`avs-bytes` and the last good picture keeps playing. Inside the stack the canvas says "This AVS node could not be decoded." Properties
then shows **Repair stored bytes**: paste a valid base64 `.avs` file and click **Apply bytes** (undoable), or **Back to graph**
(`src/studio-next/index.ts:394`).

### Session controls: power, mute and solo

- Each record card has **P** (power), **M** (mute) and **S** (solo) buttons. With a record selected, the keys P, M and S do the same.
- They are **session only**: not saved in the bytes, not in the graph, and not undoable ("Power, mute and solo stay outside the saved
  bytes and graph undo."). They reset when you load another entry.
- They are kept per node and per stable record id, and sent to the engine by record path (`src/studio-next/index.ts:126-131`).
- Rules (`src/avs/executor.ts:64-76, 410-436`): mute wins over solo. A muted Effect List skips its whole subtree. Soloing a list
  includes its subtree. Soloing a single record keeps only that record and the lists above it.
- Remember that any active control turns off the GPU suffix until the next load.

### Saving and reusing AVS presets

| Action | Where | Result |
| --- | --- | --- |
| Save graph | Ctrl+S, or Node › Save graph… | `<graph name>.aaavs.json`, with the bytes inside |
| Save .avs | Properties of the node, or Bytes group of a record | `<graph name>.avs`, the current bytes |
| Add to My AVS | Properties of the node | Stores the bytes in this browser (IndexedDB) under the graph name. Appears under the My AVS section. Notice: "Saved to My AVS." |

- **Save .avs** and **Add to My AVS** use the **graph name** (Properties › Preset › Name). The name stored on the node at import stays
  fixed.
- The **Render** workbench does not read node graphs. It lists the shared AVS preset sources, including My AVS. To render an edited
  AVS preset offline, add it to My AVS first.

### Compatibility

- **File versions:** only files starting with "Nullsoft AVS Preset 0.1" or "Nullsoft AVS Preset 0.2" (`src/avs/types.ts:3-4`).
- **Effects that render** (registered in `src/avs/effects/*.ts`):
  - 37 built-in effect ids: 0, 3, 4, 5, 6, 8, 9, 11, 12, 14 to 30, 33, 35 to 38, and 40 to 45. (Id 21, Comment, draws nothing.)
  - 9 APEs: Holden03 Convolution, Color Map, Add Borders, MultiFilter, Channel Shift, Texer, Texer II, Color Reduction and
    Multiplier. Texer draws only when its bitmap is found.
- **Built-in ids 1, 2, 7, 10, 13, 31, 32, 34 and 39** have no renderer. They are skipped when drawing, counted as unsupported, and
  their bytes are kept (`src/avs/executor.ts:224-225`).
- **Unknown APEs** are skipped the same way. Their bytes survive a round trip.
- **Editable without raw hex:** Blur, Buffer Save and Set Render Mode fields, the Effect List enable flag, and record order.

### AVS limits

| Limit | As built |
| --- | --- |
| Lanes per picture | one: an AVS preset or a native chain, never both |
| Post on AVS | refused |
| Driving AVS values from signals | not possible; no exposed fields |
| `audio` input | cannot be connected |
| Adding or deleting records | not possible |
| Reordering | within one Effect List only |
| Byte edits | each one reloads the preset and resets its feedback |
| GPU | only a root-level suffix, only when the root clears every frame, and off while any session control is active |

### Known gaps in the AVS node

Found by reading the code. They are not verified in a browser.

- **Alt+↑ never moves a record earlier.** Alt+↑ always leaves the stack first (`src/studio-next/index.ts:482`). Use **↑ earlier**
  in Properties.
- **Inside the stack, the AVS node itself stays selected.** X or Delete deletes the whole node, Ctrl+X deletes it, Shift+D duplicates
  it and H collapses it. Undo restores it.
- **Session controls go to the first AVS node in the current view** (`src/studio-next/index.ts:129`). With two AVS nodes, or with an
  AVS node inside a group while you are at the root, they can miss the compiled node.
- **"Round trip: exact" and "byte-exact round trip" are fixed labels.** They are not computed.
- **GPU parts stay off after session controls are cleared,** until the preset loads again.
- **MIDI mappings made in the shared engine** can still target the engine's copy of the AVS fields, which would reload the engine's
  preset without changing the graph's bytes (`src/main.ts:1287-1290, 1316-1324`). Node Studio does not open that mapping panel.
  Untested.
- **Water and Color Map GPU plans exist but are not used** by the renderer (`src/avs/water-gpu-plan.ts`,
  `src/avs/color-map-gpu-plan.ts`; only tools call them).

---

## Design and build differences

The original design plan is not part of this repository. This table lists only what differs from it. The build is what this page describes.

| Topic | Design | Build |
| --- | --- | --- |
| `groups` in the graph | Required list. | Optional. Omitted from the file when empty (`src/graph/schema.ts:87-88, 112`). |
| Interface format | Plain socket declarations. | Input ports with explicit targets (inner sockets or settings paths), a default and Live/Structural; output ports with a source (`src/graph/schema.ts:60-77`). |
| Inner ids | Always `groupNodeId/innerId`. | That form for library, pasted and duplicated instances. Ctrl+G groups keep their inner ids (`src/graph/groups.ts:143, 232`). |
| Group input / Group output | Catalogue nodes. | Virtual cards drawn only inside a group; never saved. |
| Ctrl+E | "Expose field to the group interface". | Declares sockets only. Exposing a settings field exists in the model with no UI. |
| Gate and built-in groups | The Gate is a built-in group; built-ins are Sustain, Accent pulse and **Phrase rest**. | The Gate is a native node. Sustain and Accent pulse wrap one Gate. Phrase rest is not built (`src/graph/groups.ts:295-301`). |
| View | Saved per graph, not per group. | Only the root view is saved. A group's view lasts only while that group is open; entering re-frames the body and leaving re-frames the root. |
| AVS node sockets | One input socket per exposed field. | Only `audio` (cannot be connected) and `frame`. |
| AVS compile result | Carries `exposed` fields. | `{bytes, name, avsNode, drive, warnings}`, and the drive has no targets (`src/graph/compile.ts:146-149`). |
| Rule C12 `reload-drive` | Quantised drivers for AVS fields. | Not built. The UI says "AVS field drivers are reserved for phase 3." |
| Opening an `.avs` | "Group input → AVS preset → Output". | AVS node → Output only (`src/graph/migrate.ts:76-87`). |
| Effect Lists | Each nesting level is an enterable group. | Lists are frames around their children in one stack. The stack is its own view, not a group scope. |
| Comments (id 21) | Canvas comment frames. | Record cards showing the decoded text. |
| Dependency drawing | Also Bump / Dynamic Movement buffer sources and list blend 12. | Only Buffer Save arcs and the Set Render Mode bracket. |
| Per-effect encoders | Phase 3. | Not built. Edits are the three typed patches, list enable, raw hex and reorder, which matches the design's list for "today". |

Matching the design: groups are embedded with a version, "Update from library" is explicit, groups are
flattened before type checking, and AVS records keep stable ids with session controls re-keyed to the new paths.

## Code map

| Area | File |
| --- | --- |
| Group types and shape checks | `src/graph/schema.ts:60-77, 183-224` |
| Group sockets on an instance | `src/graph/catalogue.ts:55-58, 87-98` |
| Flattening, interface checks, Ctrl+G, ungroup, files, built-ins | `src/graph/groups.ts` |
| Diagnostic and drive re-addressing | `src/graph/compile.ts:97-112` |
| Group editing (scopes, ports, binding, clipboard, undo) | `src/studio-next/model.ts:196-410, 529-560` |
| Group library and interface panel | `src/studio-next/index.ts:51-62` |
| AVS node storage and edits | `src/graph/avs-node.ts` |
| `.avs` to graph | `src/graph/migrate.ts:76-87` |
| AVS lane compile rules | `src/graph/compile.ts:139-174` |
| AVS stack view and record properties | `src/studio-next/index.ts:360-406` |
| AVS byte editor model | `src/avs/editor-model.ts` |
| AVS engine load and fallback | `src/main.ts:1036-1133, 2790-2796` |
| AVS worker and GPU plans | `src/avs-render.worker.ts`, `src/avs/gpu-preset-plan.ts` and the other `src/avs/*-gpu-plan.ts` files |
| CPU checks | `tools/graph-groups-check.ts`, `tools/graph-check.ts:61-95, 169-202`, `tools/studio-next-model-check.ts:190-203` |

CPU checks are not visual acceptance. Pictures are judged from rendered stills and by looking at the running editor.
