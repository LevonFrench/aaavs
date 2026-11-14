# Multiview: preset sets and independent panels

## Dynamic director

The shared Player's Multiview controls now include **Dynamic**, **Intensity** (Calm / Normal / Wild), **Max tiles** (1–16), a seven-pattern mask and **Hold layout**. Dynamic is on for a first-run plan. Existing saved static plans remain static. Old saved plans still load as static plans; enabling Multiview remains explicit each launch. Randomize reseeds a dynamic plan while keeping its sources and controls. Hold layout captures the currently displayed layout/count; the manual layout controls then edit that lock.

A complete song map supplies the beat/downbeat grid, section roles and onset timing. Provisional maps use the saved BPM, meter, offset and tempo map with a groove treatment; a completed map is adopted at a bar boundary (or while paused). Intro starts with one/two panes, builds multiply each bar, drops cut to a hero or maximum density, breaks use a slow two-up, and outros collapse. Layout choices are made only on downbeats. Added layouts: dense 3×3 / 4×4 grids, strips, diagonal split, kaleido grid and letterbox stack.

Chase replaces one tile per beat; Wave visits diagonal ranks on eighths; Checkerboard alternates parity on quantized snare onsets; Unison changes on the downbeat. Canon shares a preset with each tile delayed by n/16 beat; Mirror shares one renderer with flipped faces; Seeds sends different seeds to independent renderers of the same preset. These last three deliberately repeat content. Other patterns avoid duplicate selections where the pool permits; a fully occupied pool may hold a tile rather than create a duplicate. Dynamic rating filtering applies even when the saved legacy Shuffle switch is off. Sources and failure exclusions use the existing clock pools. Manual selection holds that pane; pane Auto resumes it.

Intensity caps density and replacements per beat at 4 / 9 / 16, further limited by Max tiles. Calm halves the chase/wave cadence and reduces kick zoom. All patterns off holds content while structural layouts continue. The director selects shared transition vocabulary, keeps drop cuts immediate, rotates hue offsets per bar and drives kick punches, border pulses/chases and a small one-tile fill accent. Reduced motion removes spatial punches, hue cycling and fill accents and substitutes dissolves. The host FlashGate still measures the **final composite**.

`./src/multi-view-director.ts` owns the deterministic event ledger. `./src/multi-view-budget.ts` owns device adaptation. Auto quality measures accepted pane frames, lowers resolution first, then the tile ceiling at a bar boundary; recovery requires sustained headroom. Authored selections never read those measurements: adaptation projects fewer tiles from the same director.

Selection, layout and effect decisions replay from time/seed/map/settings. Rendered-pixel identity is a separate boundary: classic AVS feedback is stateful, outgoing fade faces are frozen bitmaps, and Canon's bounded history must refill after a cold seek. Canon keeps at most 64 frames / 2 seconds / 32 MiB of already-rendered images, including their audio response. Cold-seek fades reconstruct their previous preset through the one incoming renderer; a slow load can still shorten or miss a brief transition. Newly split tiles temporarily share an available face while their first frame loads. This work does not add Studio/projector/offline Multiview export.

Validation and capture commands (run in the repository root):

```powershell
npm run check:multiview
npm run check
npm run build
npm run build:player
npm run build:mpc
node tools/bench-dynamic-multiview.mjs --gpu --seconds 8 --out .tmp/dynamic-multiview/bench-final
node tools/bench-dynamic-multiview.mjs --gpu --capture --seconds 60 --out .tmp/dynamic-multiview/captures-final
```

**The two browser commands need a GPU, and hardware measurements are pending.** The browser harness uses the real shared session, Command Center show workers, composite FlashGate, original generated music and its authored section/onset ground truth. It does not validate song-map inference on commercial music or native MPC playback. CPU checks, builds, browser measurements, inspected captures and live acceptance are separate states.

The remaining sections describe the original static mode; its independent panel clocks and controls remain available when Dynamic is off.

Status: implemented in the shared Player. The CPU suite and both Player builds pass. Mixed native playback and sustained performance remain unverified.

The new show layer displays two, three or four independent presets. Each panel consumes the same song position and audio analysis, but has its own Auto interval, stagger, shuffle, source and transition. A large catalog is a selection pool: only visible panels render, never the entire library at once.

## Use in the Player

Open **Multiview** on the artwork, or press **Ctrl+F9**, then enable it and choose the panel count, layout and source. Panel controls select the active panel and set its own source, Auto, shuffle, duration, stagger, transition and fit. Click a visible panel to select it. Preset Manager selection, previous/next, rating and marking follow that panel. A manual preset inside its current Auto pool queues at the next boundary; a choice outside the pool holds that panel. The transport's global Auto can hold all selections while the pictures continue animating.

Plans persist in optional device-local Player storage. Enabling remains explicit on each launch. Disabling hands presentation back to the single-preset Player.

## Sources

| Choice | Behavior |
| --- | --- |
| One set | Every panel draws from the chosen set's preset order. Initial panel offsets differ. |
| All sets: cycle sets | Panels start in different nonempty sets and move through the sets after the chosen musical interval. |
| All sets: mix presets | Set members are interleaved and duplicate members removed; every panel traverses the combined pool. |
| All presets | Panels traverse the installed playable library, including supported AVS and Command Center entries. |
| Selected presets | A list of content hashes becomes the pool; no absolute media or preset paths are stored. |
| Per-panel source | A panel can override the show source with its own set, all sets, library or selected list. |

Saved setups and catalog folders supply set descriptors. Manual folders can supply descriptors through the host adapter. Missing set IDs show an empty panel rather than unexpectedly falling back to the library. Missing members are skipped. Existing eligibility, not-working, failure and shuffle-rating rules apply.

Set membership is reused; multiview panel clocks govern timing. Multiple sets do not establish competing playback clocks or independent audio decoders. Song BPM, meter, offset, tempo map and named intervals come from the show. Changing a layout does not reset a preset. Optional duplicate avoidance may displace a competing panel when another panel selects the same preset; it defaults off to preserve independent cadence.

## Layout and motion

Layouts include vertical halves/columns, horizontal halves/rows, grids, a large left or top panel with smaller panels, upper thirds, lower thirds, a side rail, picture-in-picture and cards. Three-pane grids use one large half and two smaller quadrants. Shared pixel-edge rounding prevents gaps on odd display sizes. Overlay hit testing selects the topmost panel.

Each panel supports cut, dissolve, horizontal/vertical slide and wipe, and flips around either axis. The existing 33 shared transition choices can also run inside a clipped panel. Card flips use Canvas foreshortening and a face swap at the edge-on midpoint; they are an affine presentation effect, not a 3D scene renderer. Borders can be solid, gently pulse with shared level/beat decoration, or chase around the perimeter. Width, color and gaps are adjustable.

Layout transitions support cut, dissolve, slide, wipe, card turn and rectangle morphing. Layout motion is separate from preset replacement, so the same live pictures can rearrange themselves. Contain preserves the whole preset, cover crops to fill a panel, and stretch is explicit. Contain is the default for HUD legibility.

Reduced motion replaces card/push motion with a dissolve and removes moving border decoration. The final composite passes through the existing FlashGate; per-preset protection alone is not sufficient for a multi-panel output.

## Clock and lifetime

The director evaluates panel selection in musical beats through the existing scene selector and one shared beat grid. Staggering does not shift global beat phase, tempo changes or named intervals. Independent panel intervals reconstruct on seek. A set boundary clips a preset interval if the set changes first. Manual choices inside a panel's current pool can queue at the next boundary; a selection outside the pool becomes a held panel.

The runtime permits at most four current workers and one incoming renderer. Startup and preloading are serialized across panels with a rotating cursor. A ready incoming frame commits at the musical boundary. Slow arrivals retain the current panel until a usable frame is available, shortening the fade if necessary; they do not stall the other panels. Outgoing workers stop, while their final transferred frame remains available for the fade. This first implementation freezes outgoing faces rather than running eight live renderers.

Hidden views start no new work. There is one in-flight render per worker. Asset/initialization waits are bounded to 15 seconds and renders to five seconds. Abort, superseded loads, wrong generations and late frames close their resources. Closing or shrinking the view terminates removed workers and releases bitmaps. Worker sizes follow panel viewports through the shared resolution policy; paused panels rerender when a resized viewport settles.

No pixel-identical AVS replay is promised: classic AVS feedback state and live audio remain stateful. Deterministic panel selection does not establish deterministic rendered pixels.

## Shared modules

- `multi-view-model.ts`: versioned plan parsing, source and layout vocabulary, pane rectangles and hit testing.
- `multi-view-clock.ts`: read-only source pools, independent musical lane selection and queued choices.
- `multi-view-compositor.ts`: panel content, shared transitions, layout motion and borders.
- `multi-view-runtime.ts`: fair, bounded renderer and bitmap lifetime.
- `multi-view-worker.ts`: existing AVS/Command Center message protocol; host loaders retain SHA and asset confinement checks.
- `multi-view-controls.ts`: shared controls and guarded optional device-local plan persistence.
- `multi-view-session.ts`: shared Player adapter (Dynamic ON in a first-run plan; enabling Multiview remains explicit), panel sizing, Command Center frame construction and control launcher.

The stock Studio, projector and legacy offline renderer remain separate and unchanged. These modules do not add multiview offline support. Source changes belong in this repository; private catalog, setup, asset and history data never enter public source.

## Verification

Run from the repository root:

```sh
npm run check:multiview
npm run check
npm run build
npm run build:player
```

The CPU suite uses synthetic catalogs, fake renderers/workers and Canvas/DOM spies. It exercises source filtering, all-set traversal, tempo changes, independent timing, odd-size layouts, every new motion and shared transition, reduced motion, resource ceilings, hidden work, cancellation, stale frames, seek, teardown, controls and blocked storage. Canvas call checks are not a pixel/visual acceptance claim.

The real shared host fixture verifies opt-in worker handoff, shared PCM/audio, pane navigation/rating, native seek handling, saved-set controls, final FlashGate presentation and pagehide cleanup. The real session fixture covers mixed AVS/Command Center protocol frames, panel sizes and paused resizing without worker restarts. These use fake DOM/workers, not native application playback.

Remaining live acceptance includes mixed AVS and Command Center playback, seek/pause/repeat, pane selection, narrow/wide artwork sizes, all layouts and transitions, flash protection and sustained render/memory measurements on the target GPU. No throughput claim is inferred from the CPU worker-count check or browser FPS label.
