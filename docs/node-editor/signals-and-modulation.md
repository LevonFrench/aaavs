# Signals and modulation

This page explains how music moves a Node Studio picture. It covers every signal source, how to route a signal onto a parameter, how to scale and shape it, how timing locks to the tempo, and how behaviour differs between live playback, seeking and offline work. It ends with recipes and a list of known pitfalls.

It describes the build as it is. Where the original design plan (not part of this repository) says something different, the difference is listed only in [Design versus build](#14-design-versus-build).

Related pages: [Overview](README.md) · [Editor guide](editor-guide.md) · [Node reference](node-reference.md) · [Groups and AVS](groups-and-avs.md) · [Graph format](graph-format.md) · [Cookbook](cookbook.md) · [Troubleshooting](troubleshooting.md).

Source paths on this page are relative to the repository root. `file:12` means line 12; `file:12-20` means lines 12 to 20.

---

## 1. Three ways a picture follows the music

| Path | Where it runs | What it changes | How you control it |
|---|---|---|---|
| **Built-in audio reaction** | GPU, inside each pass shader | Whatever the shader does with sound: bars follow the spectrum, a trace follows the waveform, brightness follows the level | The pass's own parameters. The graph cannot route or switch it off. |
| **Layer Gate** | The layer engine (`src/layers.ts:165-306`) | When a layer appears, how long it holds, how it fades | A **Gate** node wired into a Mix's **Gate** input (socket `factor`) |
| **Signal drive** | CPU, once per frame (`src/graph/drive.ts`) | Pass parameters, layer opacity, the four Post values | Signal nodes (`sig:*`) wired into those sockets |

- **Built-in audio reaction.** 48 of the 63 pass types read the frame's audio on the GPU (`usesAudio: true` in `src/graph/pass-params.generated.ts`). They use the shared audio bind group in `src/audiogpu.ts` (spectrum, waveform, peaks, pan, spectrogram, bands). The six strange attractors are marked `usesAudio: false` but still take band and level values as uniforms. See the [Node reference](node-reference.md) for what each pass does with audio.
- **Layer Gate.** A Gate holds a pulse pattern (division, Euclid k/n, probability, offset) and an attack/hold/release envelope in beats. Wired into a Mix's Gate input, it *becomes* that layer's timing. It is structural: it is compiled into the layer, not evaluated as a signal (`src/graph/compile.ts:232-241`).
- **Signal drive.** This page is mostly about this path. Signal nodes are small stateless functions. The compiler turns every wire from a signal into a parameter, opacity or Post socket into a *drive target*. The host evaluates all targets once per frame and writes the values into the running layers (`src/main.ts:2148-2172`).

The three paths stack. A driven parameter changes how the shader draws, and the shader still reacts to audio on its own.

---

## 2. What happens each frame

Once per frame, before the layer stack updates, the host builds one *signal context* and evaluates the compiled drive program against it (`src/main.ts:2148-2149`).

| Context field | Meaning |
|---|---|
| `t` | Audio-clock seconds (media time) |
| `beats` | Continuous beat position. It is the same clock the layer stack and the pass shaders use. |
| `bpm` | Current tempo |
| `audio` | The frame's audio snapshot: level, beat, five bands, pan, width, centroid, flatness |
| `songMap` | The song map, if one exists. A node uses it only where the map covers `t`. |
| `liveOnsets` | Onsets from the live detector, newest last (at most 4096; `src/main.ts:137-143`) |
| `controls` | The latest MIDI and OSC values, keyed by binding |
| `locked`, `confidence` | Tempo-tracker state |

The context type is `SignalContext` in `src/graph/signals.ts:35-50`. It also carries a frame counter, but no node reads it.

**Where `beats` and `bpm` come from** (`src/main.ts:2056-2058`, `src/main.ts:2140-2141`):

1. If a song map covers the current time, beats and tempo come from the map. This is exact on every seek.
2. Otherwise, if the tempo tracker is locked, beats come from the tracker's beat grid.
3. Otherwise beats are `t × bpm / 60`. The tempo is the tracker's estimate, or the last tempo used, or 120 BPM.

The tracker only reports tempos between 55 and 200 BPM (`src/clock.ts:12-19`).

**Order inside a frame:** read audio → update tempo → evaluate the drive → write driven values into the layers and Post → update the layer stack → upload audio to the GPU → render. The projector window receives the driven values; it does not evaluate the graph itself (`src/main.ts:2167`, `src/main.ts:1773-1798`).

---

## 3. Determinism classes

Every signal node has a class. It tells you what happens on a seek and whether the result can be reproduced. Node Studio shows the class as a chip on the node footer and in the Driver panel.

| Class | Reads | On a seek | Reproducible? |
|---|---|---|---|
| `pure` | Musical time, the graph seed, the node's own settings | Lands on the value continuous playback would show, for the same clock | Yes, given the same clock |
| `map` | The analysed song map | Exact for a given map revision | Yes, once the map is complete |
| `lane` | A recorded control lane or a step pattern | Exact | Yes |
| `live` | The live audio snapshot, live onsets, live MIDI/OSC, the tempo tracker | Whatever the input is doing now | No |

The class can depend on a setting (`signalDeterminism`, `src/graph/signals.ts:95-99`):

- **Onset classes** and **Tempo** are `map` when their `source` setting is `map`, and `live` for `auto` and `live`.
- **MIDI / OSC control** is `lane` when its `mode` is `playback`, and `live` otherwise.

The chip in the add menu and in the Nodes tab shows the node's *default* class. The chip on the node footer shows the class for its current settings. Map-class nodes also show a **provisional map** chip whenever the song map's status is anything other than `complete`. The statuses are `idle`, `cache-lookup`, `scanning`, `live`, `complete` and `error`. So the chip also shows when there is no map at all: before audio loads, after an error, or with no song-map state (`src/studio-next/index.ts:272`, `src/song-map/session.ts:16`, `src/main.ts:2849`). The chip is drawn when the canvas renders; the live readout does not refresh it.

All signal nodes are stateless. Their output at a frame depends only on the context, the graph seed, the node id and the node's data (`src/graph/signals.ts:1-11`). There is no wall clock and no `Math.random` in the signal code. A trigger is stored as "the beat position of its last firing at or before now", not as an event that happened on some earlier frame (`src/graph/signals.ts:30-31`).

---

## 4. Signal sources

Signal nodes appear in the library's **Nodes** tab under **Signals · inputs** and **Signals · math**. They also appear in the add-node search (Shift+A, Tab, or right-click on empty canvas) as `Input · <label> · <class>` and `Math · <label> · <class>`. All definitions are in `src/graph/signals.ts:183-337`.

Every *input socket* on a signal node can take a wire. A signal node's *settings* (division, shape, op, source, mode, binding, cases, clamp, steps, amount, Euclid values) are not sockets, and they cannot be driven per frame. Where you edit them:

- The **node body** shows every setting except `lane`, `binding` and `steps` (`src/studio-next/index.ts:265`).
- **Properties › Signal settings** shows every setting except `lane` and `steps` (`src/studio-next/index.ts:345`). A MIDI / OSC control's `binding` is also in its control panel's **Binding** field, and **Learn** sets it (`src/studio-next/index.ts:317`, `src/studio-next/index.ts:319`).
- A Step lane's `steps` are edited only in the Step lane panel's 16-button grid. The panel appears in Properties when the Step lane is selected, and in Perform (`src/studio-next/index.ts:320-321`, `src/studio-next/index.ts:346`).

### 4.1 Inputs (category `input`)

| Node (kind) | Class | Inputs (default) | Outputs | Settings (default) |
|---|---|---|---|---|
| **Value** (`sig:value`) | pure | Value (0) | Value | — |
| **Time** (`sig:time`) | pure | — | Seconds, Beats, Bars | — |
| **Beat & bar clock** (`sig:clock`) | pure | — | Phase, Beat in bar, Bar, Tempo, Bar phase, Beat phase | `division` = `beat` |
| **Pulse** (`sig:pulse`) | pure | — | Trigger *(trigger)* | `division` `beat`, `euclidK` 1, `euclidN` 1, `probability` 1, `offsetSteps` 0 |
| **Audio bands** (`sig:audio`) | live | — | Sub, Low, Mid, High, Air, Level, Beat, Pan (+right), Width, Centroid, Flatness | — |
| **Section** (`sig:section`) | map | — | Role, Section index, Energy, Progress, Next boundary (s), Boundary *(trigger)* | — |
| **Song features** (`sig:feature`) | map | — | rms, low, mid, high, drums, bass, vocal, other | — |
| **Onset classes** (`sig:onsets`) | live / map | — | Kick, Snare, Hat, Tonal, Any *(triggers)*, Strength | `source` = `auto` (`auto`, `map`, `live`) |
| **Tempo** (`sig:tempo`) | live / map | — | BPM, Locked, Confidence | `source` = `auto` |
| **MIDI / OSC control** (`sig:control`) | live / lane | Fallback (0) | Value, Gate | `binding` `midi:cc:1:1`, `mode` `live` (`live`, `playback`), `lane` (recorded points) |
| **Step lane** (`sig:step`) | lane | — | Gate, Amount, Step, Trigger *(trigger)* | `steps` (16 on/off; on at steps 1, 5, 9, 13), `amount` 1 |
| **Seed** (`sig:seed`) | pure | — | Value | — |

**Value.** A constant, or a relay when its input is wired. Useful as one shared knob that feeds several targets.

**Time.** Seconds is media time. Beats is the context beat position. Bars is the song map's bar position where a map covers the time; otherwise beats ÷ 4 (`src/graph/signals.ts:190-193`).

**Beat & bar clock** (`src/graph/signals.ts:194-204`):

| Output | Value | Grid |
|---|---|---|
| Phase | 0..1 ramp, one cycle per `division` | Transport beats from beat 0 |
| Beat in bar | With a map: a fractional position 0..beats-per-bar. Without: the whole number `floor(beats) mod 4`. | Map downbeats and meter, else 4/4 from beat 0 |
| Bar | Whole bar number | Map bars, else beats ÷ 4 |
| Tempo | The context bpm | — |
| Bar phase | 0..1 ramp, one cycle per bar | Map downbeats, else beats ÷ 4 |
| Beat phase | 0..1 ramp, one cycle per beat | Transport beats |

**Pulse.** Outputs a trigger on a Euclidean pattern (`lastPulse`, `src/graph/signals.ts:135-157`):

- One step lasts one `division` (see [divisions](#83-divisions)).
- `euclidK` of every `euclidN` steps are on, spread as evenly as possible. `offsetSteps` rotates the pattern.
- With `probability` below 1, each on-step fires only if a seeded hash of the step passes. The same seed and step always give the same answer.
- The node scans back at most 512 steps. If no step fired in that window it reports "never fired".
- An unknown division counts as one beat. Pulse settings are not range-checked.

**Audio bands.** Reads the live audio snapshot (`src/graph/signals.ts:278-288`). Details are in [section 5](#5-what-the-live-audio-outputs-measure).

**Section** (`src/graph/signals.ts:289-296`). Needs a song map that covers the current time:

| Output | Value | Without a map |
|---|---|---|
| Role | Index into `intro`, `groove`, `break`, `build`, `drop`, `breakdown`, `outro`: 0..6. The meter shows the role name. | −1 (meter shows "unmapped") |
| Section index | 0-based index of the current section | −1 |
| Energy | The section's energy, 0..1 | 0 |
| Progress | 0..1 through the section | 0 |
| Next boundary (s) | Seconds until the next section starts | 0 |
| Boundary | Trigger at the start of the current section | never |

Next boundary also reads 0 in the last section. Before the first section the map reports the first section; after the end it reports the last (`src/song-map/clock.ts:107-115`).

**Song features** (`src/graph/signals.ts:297-307`). Each output is a curve from the song map, sampled at the map's frame rate (100 fps) and linearly interpolated. Each curve is smoothed (10 ms attack, 90 ms release), divided by its own 99th percentile and clamped to 0..1 (`src/song-map/dsp.ts:212-220`, `src/song-map/features.ts:96-102`). `drums`, `bass`, `vocal` and `other` are approximations from harmonic/percussive separation, not true stems. Without a covering map every output is 0.

**Onset classes** (`onsetOutputs`, `src/graph/signals.ts:77-93`):

- With `source` `auto` or `map`, and a song map that covers the time, each trigger fires at the map's onsets for that class. The map's `vocal` list drives the **Tonal** output. A class with no map onsets stays silent; it does not fall back to live input.
- Without a covering map, `auto` and `live` read the live detector. The trigger's beat position is estimated from the onset time and the current tempo.
- `map` with no covering map never fires. It never switches to live input on its own.
- **Any** fires at the latest of the four classes.
- **Strength** is the strength of that latest onset, held for a quarter beat after it, then 0. Map drum onsets range 0.2..1, map vocal onsets 0.1..1, live onsets 0.55..1 (`src/song-map/features.ts:105-109`, `src/song-map/features.ts:171`, `src/audio-features.ts:241`).

**Tempo** (`src/graph/signals.ts:313-316`). Where a map covers the time and `source` is not `live`: BPM is the map's local tempo, Locked is 1, Confidence is the map's tempo confidence. Otherwise: the context bpm, the tracker's locked flag (1 or 0) and its confidence. With `source` `map` and no map, all three read 0.

**MIDI / OSC control** (`src/graph/signals.ts:317-325`):

- `live` mode: Value is the latest value for the binding, or the Fallback input if nothing has arrived yet.
- `playback` mode: Value comes from the recorded lane at the current media time. It holds each recorded value until the next point. Before the first point it returns Fallback. The result is clamped to 0..1 (`src/sequencer/control-lane.ts:17-22`).
- Gate is 1 when Value is above 0, else 0.
- Binding, recording and playback are covered in [section 10](#10-midi-and-osc-controls).

**Step lane** (`src/graph/signals.ts:326-333`, `src/sequencer/control-lane.ts:23-29`):

- 16 steps per bar. With a covering song map, the bar is the map's bar and its meter (2 to 12 beats per bar; 4 if the map gives none). Without a map the bar is 4 beats from beat 0.
- Gate is 1 on an "on" step. Amount is Gate × the `amount` setting. Step is the current step, 0..15. Trigger fires on each "on" step.
- Step 1 sits on the downbeat. The default pattern (steps 1, 5, 9, 13) is one hit per beat in 4/4.

**Seed.** Outputs the node's own seed as a raw unsigned 32-bit integer (0 to 4294967295). It is not scaled to 0..1.

### 4.2 Math and shaping (category `math`)

| Node (kind) | Inputs (default) | Output | Settings (default) | What it computes |
|---|---|---|---|---|
| **LFO** (`sig:lfo`) | Period (bars) (1), Phase (0) | Value | `shape` `sine` (`sine`, `triangle`, `saw`, `square`) | A 0..1 wave locked to bars |
| **Random (seeded)** (`sig:random`) | Hold (beats) (1) | Value | — | A new seeded value in [0, 1) every Hold beats |
| **Map Range** (`sig:map-range`) | Value (0), From min (0), From max (1), To min (0), To max (1) | Result | `clamp` true | Linear remap |
| **Math** (`sig:math`) | A (0), B (1) | Result | `op` `multiply` | One of 12 operations |
| **Clamp** (`sig:clamp`) | Value (0), Min (0), Max (1) | Result | — | Limits Value to Min..Max |
| **Switch** (`sig:switch`) | Index (0) | Value | `cases` `0, 1` | Picks one number from a list |
| **Envelope** (`sig:envelope`) | Trigger *(trigger)*, Attack (beats) (0.02), Hold (beats) (0), Release (beats) (0.5) | Value | — | Turns a trigger into a 0..1 shape |

**LFO** (`src/graph/signals.ts:205-214`, wave shapes at `:159-164`):

- Value = wave(fraction of (bars ÷ period + phase)). Bars are the map's bars where a map covers the time, else beats ÷ 4. Phase 0 sits on bar 0, which is the map's first downbeat when a map is present.
- `sine` = 0.5 − 0.5·cos(2πp). It starts at 0, peaks at half the period and returns to 0.
- `triangle` rises 0→1 over the first half and falls back over the second.
- `saw` rises 0→1 and jumps back to 0.
- `square` is 1 for the first half of the period, then 0.
- A period of 0 or less gives 0.

**Random (seeded).** Value = a hash of the node seed and the current hold window: `floor(beats ÷ hold)` (`src/graph/signals.ts:215-222`). The value is held for the whole window and changes on the window boundary. There is no smooth variant. A hold of 0 or less gives 0.

**Map Range** (`src/graph/signals.ts:223-234`):

- u = (Value − From min) ÷ (From max − From min). If From min equals From max, u is 0.
- With `clamp` on (the default), u is limited to 0..1. With `clamp` off, values outside the From range extrapolate.
- Result = To min + u × (To max − To min). To min may be larger than To max; that inverts the signal.
- The mapping is linear. There is no curve option.

**Math** (`src/graph/signals.ts:166-179`):

| `op` | Result |
|---|---|
| `add`, `subtract`, `multiply` | A + B, A − B, A × B |
| `divide` | A ÷ B (0 when B is 0) |
| `min`, `max` | The smaller or larger of A and B |
| `power` | A to the power B |
| `modulo` | Floored remainder of A ÷ B (0 when B is 0) |
| `abs` | The absolute value of A (B is ignored) |
| `sine` | sin(2π·A), range −1..1 (B is ignored) |
| `greater`, `less` | 1 if A > B (or A < B), else 0 |

**Switch** (`src/graph/signals.ts:248-258`). Index is rounded and limited to the list, so −1 picks the first case and a large index picks the last. A non-number case, or an empty list, gives 0. The cases are edited as a comma-separated list.

**Envelope** (`src/graph/signals.ts:267-277`, curve at `src/layers.ts:109-144`):

- Measures beats since the trigger last fired, then evaluates attack, hold and release, all in beats.
- Attack and release are exponential curves (curve constant 5). They are normalised to reach exactly 1 and exactly 0. Attack 0 is instant.
- The output is 0 before the trigger first fires, and 0 when the Trigger socket has no wire.
- Because it reads only "the last firing", a new trigger restarts the shape from 0. It does not add to the previous shape.

### 4.3 The Gate node used as a signal

A **Gate** has one output, Gate, of type signal. Besides feeding a Mix's Gate input, it can feed any signal input. Used that way it reports the value its envelope has now, including the anchor look-ahead (`gateValue`, `src/graph/drive.ts:30-39`). The look-ahead is 0 for anchor `start`, the attack time for `peak`, and the whole envelope for `end` (`src/contracts.ts:465-471`). See the [pitfall about Gate seeds](#13-pitfalls).

### 4.4 Output ranges at a glance

| Output | Range |
|---|---|
| Audio bands Sub…Air, Level, Width, Centroid, Flatness | 0..1 |
| Audio bands Beat | 0..1 |
| Audio bands Pan (+right) | −1..1, positive = right |
| Song features (all) | 0..1 |
| Section Role | −1..6 |
| Section Energy, Progress | 0..1 |
| Onset Strength | 0..1 (see above for the floor of each source) |
| Tempo BPM, Clock Tempo | Raw BPM |
| Clock Phase, Bar phase, Beat phase, LFO, Envelope, Step Amount | 0..1 |
| Random | 0 up to (not including) 1 |
| Control Value | 0..1 (a live-mode Fallback is passed through unclamped) |
| Step Step | 0..15 |
| Seed | 0..4294967295 |
| Time, Math | Unbounded (Math `sine` is −1..1) |
| Triggers | Not numbers. A trigger feeds only a trigger input. |

---

## 5. What the live audio outputs measure

These facts describe the numbers **Audio bands** reads. They matter when you choose a From range for Map Range.

| Output | How it is measured |
|---|---|
| Sub, Low, Mid, High, Air | Five public bands with edges 0–80, 80–250, 250–2000, 2000–8000 and 8000–20000 Hz. Each is a weighted mean of 12 perceptual band envelopes (12 ms attack, 180 ms release), multiplied by fixed gains 1.6, 1.5, 2.2, 3.0, 3.0 and clamped to 0..1 (`src/audio-features.ts:43-55`, `src/audio-features.ts:282-292`). |
| Level | RMS × 4, clamped to 0..1 |
| Beat | Jumps up to the strength of each detected onset, then decays by e^(−7·dt) every frame. It snaps to 0 below 0.0001 (`src/worklet-host.ts:262-269`). dt is the frame duration, capped at 1/20 s (`src/main.ts:2019-2020`), so the decay per second is the same at any frame rate above 20 fps (about 143 ms time constant). Below 20 fps it decays more slowly per second. The decay is timed by the wall clock, not by media time, and a new onset is picked up when the next frame reads the ring. |
| Pan (+right) | (L − R) ÷ (L + R) with the sign flipped, so positive means right |
| Width | Side energy as a share of mid + side, 0..1 |
| Centroid | Spectral centroid, normalised 0..1 |
| Flatness | Spectral flatness (Wiener entropy), 0..1 |

The live onset detector looks for spectral flux above the mean plus 1.55 standard deviations over a 1.1 s window, at least 90 ms apart, after a 0.25 s warm-up. It labels each onset in this order: **hat** when the high band's share of the energy is above 0.40, else **snare** when spectral flatness is above 0.28, else **kick** when the low band's share is above 0.56, else **tonal**. Only the hat and kick tests use the energy balance; the snare test uses flatness (`src/audio-features.ts:47-52`, `src/audio-features.ts:254-281`).

Without loaded audio every live output reads 0.

---

## 6. Routing a signal onto a parameter

### 6.1 Which sockets connect

| From | Into | Allowed? |
|---|---|---|
| signal | signal | Yes |
| bool | signal | Yes, as 0 or 1 (`canConnect`, `src/graph/catalogue.ts:94-98`) |
| signal | bool | Yes. The raw number is passed on (see [pitfalls](#13-pitfalls)). |
| trigger | trigger (Envelope Trigger) | Yes |
| trigger | signal | No: "A trigger can't feed a signal input. A trigger becomes a value through an Envelope." (`src/graph/compile.ts:320-323`) |
| anything | a Gate node | No. A Gate has no inputs; a wire into it is refused with "Pulse division and pattern set the layer's grid and can't change per frame. Drive opacity or the gate's envelope instead." (`src/graph/compile.ts:310-313`) |
| signal | colour, frame, audio, text | No |

Each input takes one wire. Connecting a new wire to an input replaces the old one (`src/graph/schema.ts:257-262`). One output can feed any number of inputs.

### 6.2 What can be driven

| Destination | Socket(s) | Becomes | Notes |
|---|---|---|---|
| A pass parameter of kind number | the parameter's socket | `param` target | The value is written raw. The pass's own writer then clamps or rounds it. |
| A pass parameter of kind boolean | the parameter's socket (type bool) | `param` target | A number is written. Whether the pass honours it depends on the pass (see [pitfalls](#13-pitfalls)). |
| A Mix | **Opacity** | `opacity` target | Replaces the layer opacity. The final value is clamped to 0..1. |
| A Mix | **Gate** (`factor`) | `gate` target | From any signal other than a Gate node. The layer gets always-on timing, and its opacity is **multiplied** by the signal each frame. A Gate node, or a group whose output comes from one (Sustain, Accent pulse), sets the layer's timing instead. |
| Post | Bloom, Exposure, Vignette, Grain | `post` target | Written raw, no clamp |
| A signal node | any input socket | — | Feeds the next node in the chain |
| A group | an input whose Write is **Live** | resolved to the inner socket | See [Groups and AVS](groups-and-avs.md) |

Targets are built in `src/graph/compile.ts:232-278`.

**What cannot be driven:**

- Text parameters (for example `scope` mode, `mirror` mode, `tile` division). Their sockets have type text, and no node outputs text.
- A pass's Colour. It must be a palette slot: either the slot chosen in Properties, or a wire from a **Palette** output. Anything else is refused with "Layer colour is a palette slot; the renderer can't take a computed colour." (`src/graph/compile.ts:223-230`).
- The palette colours themselves (they are Palette node settings), blend mode, layer power, resolution, and the Gate's pattern and envelope.
- Signal node settings (division, shape, op, cases and so on).
- Structural group inputs, such as the timing inputs of the built-in **Sustain** and **Accent pulse** groups.
- Anything in an AVS preset. In the AVS lane the compiler builds the drive with no targets: signal nodes still run and show meters, but they drive nothing (`src/graph/compile.ts:146`).

### 6.3 Base value versus driven value

Every input keeps a *base value* in the graph. A wire never overwrites it (`src/graph/schema.ts:8-10`).

- Each frame, the host starts again from the compiled base values and writes the driven values on top (`src/graph/drive.ts:90-139`).
- A driven value **replaces** the base value for that frame. It is not added to it. The one exception is a signal on a Mix's Gate input, which multiplies opacity.
- Cutting the wire restores the base value on the next frame. Nothing accumulates.
- Opacity: final = clamp to 0..1 of (driven opacity, or base opacity) × every Gate-input factor (`src/graph/drive.ts:107`). A layer whose opacity reaches 0 is skipped that frame.
- A parameter whose base is stored under an older alias key keeps that key. The driven value is written under the canonical key beside it, and the pass reads the canonical key first.

So, to modulate *around* a value, put the whole range in the graph with Map Range (for example To min 0.8, To max 1.2). The base value field has no effect while the wire is connected.

### 6.4 Making the connection in the editor

See the [Editor guide](editor-guide.md) for the full mouse and keyboard reference. The steps that matter here:

1. Add the target layer from the **Nodes** tab. A new pass arrives with its Mix and Gate, spliced in just before Post. Its parameters start unset, so the writer's fallback values apply.
2. Unset parameter sockets are hidden on the canvas behind a **+ N more (defaults)** row. Click it, or select the node and press Ctrl+H, to show them.
3. Drag from a signal output to the parameter socket. Or drag from the socket and drop on empty canvas: the add-node search opens filtered to compatible nodes, and the new node is connected through its first compatible socket.
4. Alt+drag a connected input to detach its wire. Ctrl+drag across wires to cut them.

A refused connection does nothing. The editor does not show the reason (it is recorded but never displayed). Compile errors, by contrast, outline the node in red and are listed in Properties; the last good picture keeps playing.

---

## 7. Scaling and shaping

### 7.1 Values arrive raw

- The drive writes the number it computed. It does not clamp, and it does not use the parameter's "soft range" (`src/graph/pass-params.ts:8-11`). The soft range in the parameter table is a heuristic and the editor does not use it.
- Each pass clamps or rounds inside its own writer. For example `phosphor-orbit` limits Orbit scale to 0.1..4 (`src/sources/visual-v2.ts:134-145`), and `mirror` limits Offset to ±64 turns (`src/ops/mirror.ts:251`). The [Node reference](node-reference.md) lists the limits per parameter.
- Only opacity is clamped by the drive itself (0..1). Post values are not clamped.
- NaN and infinity pass through a chain unchanged (for example from Math `power`). They become 0 only at the final target (`src/graph/signals.ts:120`, `src/graph/drive.ts:28`).

### 7.2 Common shaping patterns

| Goal | Build it with |
|---|---|
| Fit a signal into a parameter's useful range | **Map Range**: From = the range the source really moves in, To = the range the parameter should move in |
| Invert | Map Range with To min larger than To max, or Math `subtract` with A = 1 |
| Ignore quiet input (a noise floor) | Map Range with From min above 0 and `clamp` on |
| Make small values smaller (a curve) | Math `power` with B = 2 or more, on a 0..1 signal |
| On/off threshold | Math `greater`, B = the threshold |
| Mix two signals | Math `add`, `max` or `multiply` |
| Pick one of several fixed values | **Switch** with a case list |
| Keep a value inside safe limits | **Clamp** |
| Turn a trigger into motion | **Envelope** |

### 7.3 Smoothing

There is no Smooth, Lag, Hold or Counter node in this build. Smoothing comes from these places instead:

| Source | Smoothing |
|---|---|
| Audio bands Sub…Air | 12 ms attack, 180 ms release envelopes upstream |
| Audio bands Beat | Exponential decay, e^(−7·dt) per frame |
| Song features | 10 ms attack, 90 ms release, at 100 fps |
| Any trigger | An **Envelope**, with attack and release in beats |
| A held random value | **Random (seeded)** holds for whole beat windows |

For a bass signal that moves smoothly, prefer **Song features** `bass` or `low` when a song map exists. For a punchy reaction, use a trigger and an Envelope.

---

## 8. Locking to the tempo

### 8.1 Which nodes follow musical time

Everything measured in beats or bars follows the tempo automatically. No signal node takes a time in milliseconds.

| Grid | Nodes and outputs |
|---|---|
| Transport beats, counted from beat 0 | Pulse, Envelope times, Random hold, Clock Phase and Beat phase, Gate nodes, layer Gates, and the pass shaders' own periods |
| Song-map bars and meter where a map covers the time, else 4/4 from beat 0 | LFO, Time Bars, Clock Bar, Beat in bar and Bar phase, Step lane |
| Media seconds | Time Seconds, Section Progress and Next boundary, Song features sampling, Control lane playback |
| Onset and section events | Onset triggers and Section Boundary fire at the event's beat position |

The pass shaders get beats and `bars = beats ÷ 4` from the same transport (`src/renderer.ts:143`, `src/renderer.ts:1379`).

### 8.2 The two bar grids can disagree

`bar` as a Pulse or Gate division always means 4 beats counted from beat 0. LFO, Bar phase and Step lane follow the song map's downbeats and meter. The two agree when the map's first downbeat falls on beat 0 and the song is in 4/4. They drift apart for a 3/4 song or a pickup before the first downbeat. If your accents and sweeps must line up, drive both from the same grid: for example use Step lane triggers instead of Pulse, or Clock Phase instead of LFO.

### 8.3 Divisions

Pulse, Beat & bar clock and the Gate share one list of divisions (`src/clock.ts:84-101`). One beat is 240 slots.

| Division | Length in beats | Division | Length in beats |
|---|---|---|---|
| `1/64` | 1/16 | `bar` | 4 |
| `1/32` | 1/8 | `2bar` | 8 |
| `1/16` | 1/4 | `4bar` | 16 |
| `1/8` | 1/2 | `1/8T` | 1/3 |
| `beat` | 1 | `1/16T` | 1/6 |
| `half` | 2 | `1/4quint` | 1/5 |
| | | `1/8dot` | 3/4 |

### 8.4 Changing a period while it plays

LFO and Random compute their value from the absolute position (bars ÷ period, beats ÷ hold). If you change Period (bars) or Hold (beats), by hand or with a wire, the phase jumps to where the new period puts it. Driving the LFO **Phase** input is smooth, because it only offsets the wave. To change speed without a jump, crossfade between two LFOs instead.

---

## 9. Live playback, seeking and offline

### 9.1 What a seek does

On every seek and track change the host resets the tempo tracker, the layer stack, the detector and the live onset list (`resetTransport`, `src/main.ts:361-377`).

| Class | After a seek |
|---|---|
| `pure` with a covering song map | Exact: beats come from the map |
| `pure` without a map | Correct for the clock, but the clock itself restarts: beats run at `t × bpm / 60` until the tracker locks again, then jump to the tracker's grid |
| `map` | Exact for the current map revision. While the map is still scanning, a later revision can change values, and the per-track normalisation of Song features can shift. Outside the scanned part, map outputs read 0 or −1. |
| `lane` | Exact: lanes are read from media time or bars |
| `live` | Live onsets are cleared, and the audio detector resets its band envelopes and beat value (`src/worklet-host.ts:311-316`, `src/worklets/detector.worklet.ts:168-175`). Live MIDI/OSC values are not reset. |

**Layer Gates are different.** The layer engine remembers when its Gate last fired. After a seek it fires only the current pulse; it does not replay pulses it skipped. A layer with a sparse pattern can stay dark after a seek until its next on-pulse (`src/layers.ts:211-232`). Always-on layers are unaffected.

**Pause** stops media time. Musical signals hold their values. Live controls still update.

### 9.2 Offline rendering

- The **Render** workspace tab and the **Render…** button open the shared offline render workbench. It renders AVS presets: entries from the preset sources, or a custom `.avs` file loaded with its **Load custom .avs** button (`src/offline-browser.ts:85-89`, `src/offline-browser.ts:264-269`, `src/offline-studio.ts:491`, `src/offline-studio.ts:628-633`). It does not receive the node graph, so native node graphs cannot be rendered offline in this build.
- The compiler has an export mode that refuses `live`-class drivers with "Offline render can't reproduce live input. Record it to a lane first." (`src/graph/compile.ts:352-356`). The editor and the host never use it. It is called by the CPU checks (`tools/graph-check.ts:195`, `tools/graph-signals-phase3-check.ts:33`, `tools/video-preset-check.ts:37`) and by the VJ bank builder, which uses it to refuse live drivers while it composes bank graphs (`tools/node-studio/video-preset-builder.ts:97`). Only *connected* drivers count; a live node that feeds nothing does not block it.
- To keep a graph reproducible, use `pure`, `map` and `lane` sources, and record MIDI/OSC movements into a control lane.

### 9.3 The projector

The projector window shows the driven picture. The control window evaluates the drive and sends the changed layer fields; Post values travel with each audio frame (`src/main.ts:1773-1798`, `src/main.ts:2167`). The Driver panel's "Projector · Same compiled drive" line refers to this.

### 9.4 Photosensitivity

Signals make strobes easy to wire. A fast square LFO, or a trigger with zero attack, on opacity, exposure or bloom can flash the whole picture. The presented native picture passes through the flash gate. Its mode (`limit`, `strict` or `off`) is set in the **Output** node's Photosensitivity setting or the transport's Flash menu; it is an engine setting, not saved in the graph. The projector is always limited. A CPU check sends a 30 Hz signal through the opacity, Gate-input, parameter and Post targets and checks that the gate attenuates it (`tools/studio-next-strobe-check.ts`). In the editor's own words: "Flash limiting reduces large flashes. It cannot guarantee a safe picture. Stop watching if you feel unwell."

---

## 10. MIDI and OSC controls

### 10.1 Binding keys

Every MIDI and OSC event is stored under a key `source:kind:channel:id`, with its value normalised to 0..1 (`src/input/events.ts:104-106`, `src/main.ts:1677-1681`).

| Key | Value |
|---|---|
| `midi:cc:<channel>:<cc>` | Controller value ÷ 127 |
| `midi:note:<channel>:<note>` | Velocity ÷ 127; 0 on note-off, so Gate follows the held note |
| `osc:cc:0:<address>` | The first numeric argument. 0..1 is used as is; larger values are divided by 127 and clamped (`src/input/osc.ts:34-38`). |
| `osc:trigger:0:<address>` | 1, for a message with no numeric argument. It never returns to 0. |

The host never clears stored values, so a control keeps its last value across seeks. OSC arrives through the dev server's bridge: UDP on 127.0.0.1, port 9000 by default (`AAAVS_OSC_PORT`), forwarded to the page over the WebSocket `/osc`.

### 10.2 The Perform workspace

Click **Perform** in the header, or press I (controls), or S (step grid) when the canvas does not have focus. On the canvas, S is solo. Properties then shows:

- **Controls · MIDI / OSC**: MIDI and OSC status chips, and the buttons **Enable MIDI**, **+ Control** and **+ Step lane**.
- One panel per MIDI / OSC control node: **Live** value, **Binding**, and the buttons **Learn**, **Arm record**, **Playback**, **Live** and **Clear take**, plus a status line "<n> points · <mode>".
- One panel per Step lane: a 16-button grid with the current step highlighted, and **Amount**.

### 10.3 Learn, record, play back

1. **Learn**: press it, then move a fader or press a pad. The first MIDI or OSC event binds the node (a note release does not bind). This is one undo step (`src/studio-next/index.ts:317`).
2. **Arm record**: switches the node to `live` mode and starts one undo transaction. Each incoming event for the binding adds a point at the current media time (`src/studio-next/index.ts:316-318`). Points are only added when events arrive; there is no periodic sampling. A point at an identical time replaces the earlier one.
3. **Stop recording** commits the take as one undo step. A take holds at most 32768 points; at the limit recording stops with "Recording is full (32768 points). Stop and save this lane." (`src/sequencer/control-lane.ts:13`).
4. **Playback** replays the take; the node's class becomes `lane`. **Live** returns to the live value. **Clear take** empties the lane.

The lane is saved inside the graph file, in the node's settings. The compiler refuses malformed saved lanes on the node itself (`signalValidation`, `src/graph/signals.ts:351-370`), with messages such as "Recorded points must have increasing media times and values between 0 and 1."

---

## 11. Watching signals in the editor

- **Meters.** Every signal and trigger output on a node has a thin meter bar and a number. A linked input shows the incoming value as "value ← base". Triggers show ● for a quarter beat after they fire, else ·. Section Role shows the role name. "—" means no value yet. The readout refreshes about ten times a second (`setInterval(updateReadout, 100)`, `src/studio-next/index.ts:502`), and the bar is drawn clamped to 0..1 even when the number is larger (`src/studio-next/index.ts:224-229`).
- **Unconnected signal nodes still run.** Every placed signal node is evaluated so it can show a meter before it is wired (`src/graph/compile.ts:357-358`).
- **Driver panel.** Click a driven input socket. Properties shows (`renderDriverProperties`, `src/studio-next/index.ts:328`):
  - **Driver**: the upstream chain as clickable chips, **Now** (the current value), **Base value** (editable, but inactive while wired), and **Range** (the To min … To max of the nearest Map Range in the chain).
  - **Last four bars**: a trace of the last 16 beats with a base-value line. It clears when playback jumps backwards.
  - **Evaluation**: "Every frame · before stack update", the socket it writes, a **Seek** chip with the worst class in the chain (live, then lane, then map, then pure), and "Projector · Same compiled drive". A live chain adds "Live input is a performance. Record a control lane for reproducible playback."
- **Perform view** hides unlinked parameter sockets and collapses nodes without driven inputs, so the signal chains stand out.

---

## 12. Recipes

Each recipe starts from an editable native graph: any V2 preset in the **Presets** tab, or a VJ Bank graph. Legacy scenes cannot be edited. Socket names are the labels you see on the node.

### 12.1 Kick to scale

Make a shape jump bigger on every kick, then settle.

1. **Nodes** tab › Sources › `phosphor-orbit`. The layer arrives at the top of the stack.
2. Add **Onset classes** (Signals · inputs). Leave `source` at `auto`.
3. Add **Envelope** (Signals · math). Wire Onset classes **Kick** → Envelope **Trigger**. Set **Attack (beats)** 0.02, **Hold (beats)** 0, **Release (beats)** 0.35.
4. Add **Map Range**. Wire Envelope **Value** → Map Range **Value**. Set **To min** 1 and **To max** 1.35. Leave From at 0..1 and `clamp` on.
5. On the `phosphor-orbit` node, click **+ N more (defaults)**. Wire Map Range **Result** → **Orbit scale**.
6. Play a track. Click the Orbit scale socket to watch the Driver panel.

How it behaves:

- Before the song map is ready, kicks come from the live detector (class `live`). Once the map covers the playhead, `auto` switches to the map's kick list, which is exact on every seek.
- To max 1.35 is the peak. The orbit rests at scale 1 between kicks. `phosphor-orbit` limits the scale to 0.1..4.
- For a fully reproducible version without detection, replace Onset classes with **Pulse** (`division` `beat`): one hit per beat.
- Any other scale-type parameter works the same way, for example `scale` on the procedural sources (`particles`, `voronoi` and the others).

### 12.2 Bass to hue

**There is no drivable hue in this build.** Palette colours are settings on the Palette node, and a layer's Colour is a palette slot, not a number. So a bass-to-colour mapping is built as a *colour shift*. Two ways:

**A. Tint with Grade (one extra layer)**

1. **Nodes** tab › Operators › `grade`. It arrives at the top of the stack, so it processes the whole picture below it.
2. In Properties › **Composite**, set **Blend** to `replace` (new layers always arrive as `add`, which adds the graded frame on top of the picture instead of replacing it). Set **Colour** to the slot to shift toward, for example `accent`. Choose that slot's hue on the **Palette** node.
3. Add **Audio bands**. Add **Map Range**: wire Audio bands **Low** → **Value**; set **From min** 0.1, **From max** 0.7, **To min** 0, **To max** 1.
4. On the `grade` node, show its defaults and wire Map Range **Result** → **Mix**.

As the bass rises, the picture tints toward the slot colour, up to 38% at Mix 1 (`src/shaders/op-modernfx.wgsl:58-62`). Grade also applies its own tone and contrast curve; adjust **Strength** (default 0.5) to taste. Grade limits Mix to 0..1 (`src/ops/modernfx.ts:45`).

**B. Crossfade two coloured copies**

1. Add the same source twice from the Nodes tab (for example two `spectral-loom` layers). In Composite, set the first copy's Colour to `primary` and the second's to `accent`.
2. Audio bands **Low** → **Map Range** (From 0.1..0.7, To 0..1) → second copy's Mix **Opacity**.
3. Add **Math** with `op` `subtract`. Set **A** to 1. Wire Map Range **Result** → **B**. Wire Math **Result** → first copy's Mix **Opacity**.

Quiet bass shows the primary copy; heavy bass shows the accent copy. The copies have different node ids, so their seeded details can differ. For a smoother response with a song map, use **Song features** `bass` or `low` instead of Audio bands (class `map`).

### 12.3 Bar phase to rotation

Turn a mirror fold once per bar, locked to the downbeat.

1. Open VJ Bank › VJ · Original companions › **Counterphase Gate**. Its `fold` node is a mirror that already stores Mode `fold`, Folds 8 and Blend `replace` (`presets/node-video/diamond-runway-remix.graph.json`). Select it. Set **Spin turns (/bar)** to 0, so only the signal turns it, and set **Folds** to 6. To use this mirror in your own graph, copy it (**Ctrl+C**), load your graph, paste it (**Ctrl+V**) and drag the pasted node onto a frame wire, as in the [Cookbook](cookbook.md)'s scope-polygon steps.
2. Show the mirror's defaults (**+ N more (defaults)** on the node) so **Offset (turns)** appears.
3. Add **Beat & bar clock**. Wire **Bar phase** → mirror **Offset (turns)**.

**Why not a fresh mirror from the Nodes tab?** Mode is a text parameter; when unset the mirror uses `horizontal`, which ignores rotation. A layer added from the Nodes tab starts with no stored parameters (`src/studio-next/index.ts:433`), so Mode has no value. The editor then draws a **number** field with the placeholder `auto`, and typing `fold` is refused with "Enter a finite number." The Mode field under Properties › Parameters › defaults behaves the same way. A text field appears only once Mode already holds a string, as in a bank graph (`src/graph/pass-params.ts:59-68`, `src/studio-next/index.ts:90`, `src/studio-next/index.ts:101`, `src/studio-next/index.ts:108`, `src/studio-next/index.ts:313`, `src/studio-next/index.ts:356`).

Bar phase runs 0→1 each bar, so the fold makes one full turn per bar. The jump from 1 back to 0 is invisible, because a whole turn maps the fold onto itself (`src/ops/mirror.ts:243-251`). With a song map, Bar phase follows the map's downbeats; without one it is beats ÷ 4.

Variations:

- **Slower turn:** LFO (`shape` `saw`, Period (bars) 4) → Offset (turns). One turn per four bars, still seamless.
- **Gentle sway:** LFO (`shape` `triangle`, Period (bars) 2) → Map Range (To min −0.05, To max 0.05) → Offset (turns). It swings ±18° and back. The triangle is continuous, so nothing jumps.
- **Do not** scale a saw or Bar phase into a partial range such as 0..0.25. The fold then jumps back at every bar line.
- **No signal needed** for a steady spin: set the mirror's **Spin turns (/bar)** to 1. That spin uses transport bars from beat 0, not map downbeats.
- `polar` has the same **Offset (turns)** and **Spin turns (/bar)** pair.

### 12.4 More short recipes

| Effect | Chain |
|---|---|
| Layer pulses on every beat | Select the layer's Gate. Set **Pulse** `beat` and **A · H · R** 0 / 0.1 / 0.5. This is structural timing, not a signal. Or insert the built-in **Accent pulse** group and wire its Gate output into the Mix's Gate input. |
| Brightness by song section | **Section** Role → **Switch** (cases: one exposure per role, intro to outro, e.g. `0.7, 0.9, 0.6, 0.9, 1.1, 0.6, 0.5`) → Post **Exposure**. Without a map Role is −1, which picks the first case. |
| Seeded jumping positions | **Random (seeded)** (Hold 16 beats) → **Map Range** (To −1..1) → a centre parameter, for example `scope` **Centre x**. A seek lands on the same positions; a new graph seed reshuffles them. |
| Fader controls opacity | Perform › **+ Control** › **Learn**, move the fader. Wire Value → a Mix **Opacity**. Arm, play, stop, then **Playback** for a reproducible take. |
| Step pattern gates a layer | **Step lane** Amount → a Mix **Gate** input (multiplies opacity), or Step **Trigger** → **Envelope** → Mix **Opacity** for a shaped hit. |
| Tempo-aware speed | **Tempo** BPM → **Map Range** (From 90..150, To 0.5..1.5) → a **Speed** parameter (procedural sources and the modern effects such as `glitch`). Speed multiplies beats inside the shader, so the motion jumps when the value changes; keep changes slow. |

More complete examples are in the [Cookbook](cookbook.md).

---

## 13. Pitfalls

1. **A Gate used as a plain signal rolls different dice from its layer.** The drive seeds a Gate with the Gate node's id; the layer seeds its own pulse probability with the pass id (`src/graph/drive.ts:49`, `src/layers.ts:182`). With `probability` below 1, the Gate's meter and any parameter it drives can disagree with the layer it gates.
2. **Driving a boolean parameter writes a number, and passes read it differently.** `mirror` Flip turns on above 0.5 (`src/ops/mirror.ts:158-165`). `dither` Mono turns on only for the literal value true, so a signal never enables it (`src/ops/dither.ts:123`).
3. **Some string and boolean parameters appear as number sockets** because the generated parameter table types them as numbers: `spectrum` Mode and Led style, `waterfall` Orientation, `scopetunnel` Mode. A driven number is ignored and the pass uses its default. `waterfall` Flip is the same case for a boolean: the table lists it as `number`, so it is a signal socket, but the writer accepts only a literal `true`/`false`, so a driven number always gives `false` (`src/graph/pass-params.generated.ts:438`, `src/sources/waterfall.ts:101`, `src/sources/waterfall.ts:147-150`).
4. **Live number-key tweaks do not stick in Node Studio.** Keys 1–9, K, [ and ] patch the running layers, but the drive restores every layer's base values each frame, and Post is reset each frame (`src/main.ts:2156-2157`). Use a MIDI / OSC control node for live changes.
5. **Tempo with `source` `live` still reports the map tempo** where a map covers the time, because the context bpm is the map tempo there. Only Locked and Confidence come from the tracker.
6. **Beat in bar** is a whole number without a map and fractional with one.
7. **The unlocked live clock can run backwards.** Before the tracker locks, beats are `t × bpm / 60` with a changing estimate, and they jump at lock. The Driver trace clears when beats go backwards.
8. **Next boundary (s)** reads 0 both without a map and in the last section.
9. **Seed** is a raw 32-bit integer. Scale it with Math before using it as a parameter.
10. **A signal loop fails the compile even if it feeds nothing**, because every placed signal node is evaluated: "Signal loop through <node>. Signals cannot feed themselves."
11. **Unused signal nodes cost an evaluation every frame.** They also get an "unused" compile warning, which the editor never shows.
12. **Library chips show the default class.** Onset classes always shows `live` in the Nodes tab; the node footer shows the class for its settings.

---

## 14. Design versus build

The original design plan (not part of this repository) differs from the build as follows. The build is what this page documents.

| Topic | Design | Build |
|---|---|---|
| Kind names | `signal:map-range` and similar | `sig:map-range` and similar |
| Missing nodes | Perceptual bands (12 bands + flux), Float Curve, Smooth/Lag, Hold, Counter, Compare, Separate/Combine | None of these exist. Compare is Math `greater`/`less`. The design plan's chain "low band → Smooth → lens strength" cannot be built. |
| Time | Has a `frame` output | No `frame` output |
| Beat & bar clock | Includes locked and confidence | Those are on the Tempo node; the clock adds Bar phase and Beat phase |
| Audio bands | Includes crest | No crest; adds Beat |
| Song features | Also chroma (12) and mel (64) | rms, low, mid, high, drums, bass, vocal, other only |
| Map Range | Curves: linear, smooth, stepped | Linear, with `clamp` only |
| LFO | Also a `steps` shape | sine, triangle, saw, square |
| Random | Per division, with a smooth variant | Hold in beats; no smooth variant |
| Pulse | Has swing | No swing |
| Envelope | A/R in beats, ms optional | A/H/R in beats only |
| Switch | By index, bool or section role | By index only (Role is an index) |
| Classes | Step lane `pure`; Onsets `map/live`; Control "lane (live when unarmed)" | Step lane `lane`, meter-aware; Onsets `live` unless `source` is `map`; Control `live` unless `mode` is `playback` |
| Combining with the base | The live spec receives "base ∘ signal" | A driven value replaces the base; only a signal on a Mix's Gate input multiplies |
| Driven fields | params, opacity, blend, palette, enabled, resolutionScale, anchor, envelope | params, opacity and the four Post values |
| signal → bool | Converted at ≥ 0.5 | The raw number is written; each pass interprets it |
| Warnings | strobe risk, no effect, unused node, provisional map | Only `unused` and `mix-key` exist, and the editor shows neither. Map nodes show a provisional-map chip. The flash gate protects the presented picture. |
| Projector | Receives a `Float32Array` of driven values | Receives changed layer fields; Post rides in the audio frame |
| Offline | Export refuses live drivers (C15) | The rule exists but only CPU tools use it; the Render workbench renders AVS presets only |
| Seek | "Live inputs reset on seek, like layers" | Live onsets and the audio detector reset; live MIDI/OSC values do not |
| Gate | Shipped as a built-in group; built-ins Sustain, Accent pulse, Phrase rest | Gate is a structure node; built-in groups Sustain and Accent pulse wrap it (Accent pulse uses anchor `start`); no Phrase rest |
| Always-on layer | Hold 1e6 beats | Hold 256 beats, re-armed every bar (`src/graph/compile.ts:80-85`) |
| Studio wiring | Onsets "need host wiring"; Section and Song features "need a song map in the Studio" | Both are wired: live onsets are kept by the host and the Studio builds its own song map (`src/main.ts:133-153`) |
| AVS | Exposed AVS fields with bar- or section-quantised drivers (C12) | Not built: the AVS lane gets no drive targets |

---

## 15. Source map

| Topic | Source |
|---|---|
| Signal node definitions, classes, validation | `src/graph/signals.ts` (nodes `:183-337`, classes `:95-99`, validation `:351-370`) |
| Per-frame evaluation and writes | `src/graph/drive.ts` (`evaluateDrive` `:41-78`, `drivenLayers` `:90-111`, `applyDriven` `:125-139`) |
| Drive targets and link checks | `src/graph/compile.ts` (targets `:232-278`, `checkLinks` `:293-329`, `buildDrive` `:331-361`) |
| Socket types and connection rule | `src/graph/catalogue.ts:13-98` |
| Editor-side connection check | `src/studio-next/model.ts:57-66` |
| Host context and frame order | `src/main.ts:2135-2172` |
| Control lanes and step lanes | `src/sequencer/control-lane.ts` |
| Divisions and tempo limits | `src/clock.ts:12-19`, `src/clock.ts:84-101` |
| Envelope curve | `src/layers.ts:105-144` |
| Meters, Driver panel, Perform panels | `src/studio-next/index.ts:224-229`, `:315-321`, `:328` |
| CPU checks | `tools/graph-check.ts`, `tools/graph-signals-phase3-check.ts`, `tools/studio-next-strobe-check.ts` (all in `npm run check:fast`) |

These checks run on the CPU only. They are not visual acceptance of the picture.
