# Studio guide

AAAVS has three browser workspaces. The Player is `/` and is the normal playback screen. The Legacy Studio is `/studio` (also `/studio-legacy`); it exposes the layer editor, AVS inspector, projector, and offline renderer. Node Studio is `/studio-next`; its separate guide is [Node Studio](node-editor/README.md).

Use the local server, not `file://`, so the app can use its audio worker, local library endpoints, and cross-origin isolation. From a source checkout, `npm run dev` builds and serves on <http://127.0.0.1:4300/>.

## Play a track

Drop a local audio file onto the Player or use **Open audio…**. The Player reads supported audio in the browser. Use the transport to play, pause, seek, stop, change tracks, and adjust volume. **Live input** captures a selected system input through the browser. The track title and available tags are shown above the visualizer.

The Player’s **Music** view browses configured local folders and queues tracks. **Preset Manager** selects, rates, filters, and organizes available presets. **Setup Builder** makes ordered show or preset sequences and configures song-clock timing. Selection and settings are local to this installation.

## Player keys

| Key | Action |
|---|---|
| Space | Play or pause unless focus is on a control |
| Left / Right | Skip one bar |
| F6 / F7 | Lower / raise the current rating |
| F8 | Mark the current entry as not working |
| Ctrl+F6 | Preset Manager |
| Ctrl+F7 | Setup Builder |
| Ctrl+F8 | Play the last selected folder |
| Ctrl+F9 | Multiview controls |
| Shift+F10 | Options |

Use the on-screen controls if a key is intercepted by the browser or operating system.

## Shows and presets

The Player can run authored shows and classic AVS presets. Show selection and timing are song-aware: a song map, when available, helps the director place changes on sections, beats, and bars. Live audio remains available before analysis exists. The shows are Command Center, Long Haul, Cinema, Type Wall, VJ Lines and Night Desk. Pixel Stage is a demo show for the sprite layer and is not one of them. Read each show's plate guide from [the documentation index](README.md#shows-and-content).

The AVS lane executes classic `.avs` presets. It retains its own recursive effect-stack and pixel behavior. Native layers and AVS are separate playback lanes. The release catalog has seven third-party presets cleared for attributed redistribution plus original AAAVS entries; the larger source corpus exists for development checks.

## Studio and projector

The Legacy Studio shares the Player’s engine and edits native layers or AVS records. Choose a layer to see its parameters, enable state, blend, palette and timing controls. AVS files open as an ordered compatibility stack; use the inspector for supported fields and the raw payload view for inspection. A decoded AVS file can be saved as `.avs`; this does not convert it into a native graph.

The **Projector** opens an audience view in another browser window. Move it to the display you want and fullscreen it. The projector uses the same selected track and visual state. Its flash limiter remains enabled.

The **Offline Render** workbench renders a selected track and cue plan to a video file. It is a separate path from live show playback; not every Player feature is an offline-render feature. Set export size, frame rate, quality, cue range, audio and flash-limiting options in that workbench, then review the render and its manifest.

## Live input and controls

The live-input panel shows available MIDI devices, OSC bridge status and learnable targets. Use **Enable MIDI** to request device access. Learn binds the next supported event to a target. OSC input comes through the local server bridge; AAAVS does not send control feedback to devices.

The 16-step grid writes values on the audio clock. A written control lane can replay MIDI/OSC movements at media time. Live device values depend on the connected device; recorded lanes are the reproducible option.

## Lyrics and track information

Lyrics can come from track tags, a matching `.lrc` sidecar, the configured local lyrics directory, or an optional LRCLIB lookup. Lookup is off unless enabled in Options. The Player overlays lyrics only when the operator turns the overlay on. Title cards and selected show plates can use track metadata.

## Flash protection and performance

The Player defaults to the limiter. The projector always protects the audience output. The operator can choose the available Player modes in the Flash control; offline exports use an explicit opt-in. The limiter changes presentation only when a frame crosses the configured flash threshold.

The release uses ANGLE D3D11 as its graphics backend. Quality policy is framerate-first: Auto reduces render resolution before reducing frame delivery. Start with Auto and raise quality only if playback stays smooth. WebGPU is required by the Studio and AVS GPU lane; show plates use WebGL2.

## More detail

- [Node Studio guide](node-editor/README.md)
- [Track information](TRACK-INFO.md)
- [Lyrics overlay](LYRICS-LAYER.md)
- [Transitions](AVS-TRANSITIONS.md)
- [Multiview](MULTI-VIEW.md)
- [Command Center scenes](COMMAND-CENTER-SCENES.md)
- [Troubleshooting index](README.md#support-and-troubleshooting)
