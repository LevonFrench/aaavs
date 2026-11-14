# AAAVS

AAAVS is a web music visualizer. Choose a local track or live input, then let song timing and audio drive a show, a classic AVS preset, or a graph you build in Node Studio. This repository owns the visualizer: the AVS engine, the shared Player, the Studio, the projector and offline renderer, the show engine and the shows.

AAAVS code is MIT-licensed. Third-party content keeps its own terms; see [Third-party notices](THIRD-PARTY-NOTICES.md). Seven redistributable AVS presets are included with attribution, together with the REMASTERED set, which is credited to its original authors in [Remastered preset credits](docs/REMASTER-CREDITS.md), and with original AAAVS shows and presets. The wider development corpus of third-party presets used for compatibility checks is not part of this repository, and checks that need it are skipped here.

Release status: v0.1.0 is a candidate in preparation. No tagged release or download has been published yet, and what it contains is not final.

## Related projects

- The MPC-HC port is a separate project and is parked. The `mpc-*` files in `src` are the shared Player host; only the name is historical.
- Spotifast, a Windows desktop player that shows AAAVS, is a separate project. Its source is not in this repository and it does not ship with AAAVS.
- A hosted web version is being built in its own project. It has no microphone input; live input there is shared tab or system audio.

## What you can do

- Play the song-aware shows: Command Center, Cinema, VJ Lines, Long Haul, Type Wall and Night Desk. Their plates respond to audio and musical timing.
- Play classic AVS presets. The Player starts on the REMASTERED set, which is the first folder in the Preset Manager. A remaster is an original preset, byte for byte, plus a marker that selects the resident WebGPU path. Each one is credited to its author in [Remastered preset credits](docs/REMASTER-CREDITS.md).
- Shape a performance with Multiview, transitions, live audio, MIDI or OSC controls, and a projector window.
- Open the layer Studio for editable effects and rendering tools, or use Node Studio to build graphs. Start with the [Node Studio guide](docs/node-editor/README.md).
- Play local tracks, browse configured music folders, use local tag or sidecar lyrics, and optionally fetch synced lyrics. Track cards and title cards carry track information into the visualizer. Title cards are drawn at display resolution.

Player defaults: random classic transitions, adaptive timing, manual preset changes take effect immediately, and shuffle on. The transport is one row of buttons with a status bar beneath.

The user interface uses neutral show and preset labels. Some show artwork contains franchise text; it is part of the authored plates, not a logo or wordmark graphic.

## Requirements

The Windows target is Windows 10 or 11, x64, with current Microsoft Edge or Google Chrome using ANGLE D3D11. The Studio and AVS GPU lane require WebGPU; shows use WebGL2. A compatible graphics driver is required. The Player can still use its CPU AVS path where the GPU lane is unavailable, but this is not a promise of equivalent performance.

For source development, use Node.js 24 (validated with 24.19.0). The check scripts support Node.js 22.18 or newer.

## Run from a checkout

```powershell
npm ci
npm run dev
```

Then open <http://127.0.0.1:4300/>. The development server builds the app and serves the Player at `/`; it also supplies the cross-origin isolation headers used by shared-memory audio features. Do not open the HTML with `file://`.

To start the server without building, run `npm run serve` after `npm run build`. The Studio is at `/studio` and Node Studio is at `/studio-next`. `start-aaavs.bat` builds, serves and opens the Player in Edge on ANGLE D3D11.

`npm run setup` installs the release preset collection into `avs presets` when that folder is missing.

A Windows package is built by `npm run build:release`. It is not a published download.

## Checks and builds

- `npm run check` runs the static checks, the fast checks, the AVS golden corpus check where the development corpus is present, and the host, show, song-map, pack and Player checks. The checks that need the development corpus of third-party presets are skipped in this repository, and the run says so for each one.
- `npm run build` builds the Studio and the Player. `npm run build:player` builds the Player alone. `npm run build:mpc` builds the host bundle that carries the `mpc-*` files.
- `npm run check:privacy` scans tracked files for local paths and private names. It runs at release time, inside `npm run release:verify`, and not in `npm run check`.

See [Development](docs/DEVELOPMENT.md) for the details.

## Player controls

| Key or control | Action |
|---|---|
| Space | Play or pause when focus is not on an interactive control |
| Left / Right | Skip one musical bar |
| F6 / F7 | Lower / raise the current preset rating |
| F8 | Mark the current preset as not working (clear the mark in the Preset Manager) |
| Ctrl+F6 | Open Preset Manager |
| Ctrl+F7 | Open Setup Builder |
| Ctrl+F8 | Play the last folder again |
| Shift+F10 | Open Options |
| Ctrl+F9 | Open Multiview controls |

The Player also has buttons for opening tracks, live input, transport, preset navigation, lyrics, music, the Studio, and fullscreen. The [Studio guide](docs/STUDIO.md) covers the Studio’s own controls.

## Audio, lyrics, and privacy

Local audio files are decoded in the browser. The local server stores preset ratings, setups, and music-folder configuration for this installation. AAAVS does not upload local audio to provide the visualizer.

Lyrics from tags, `.lrc` sidecars, and the local lyrics folder remain local. Online LRCLIB lookup is optional; when enabled, AAAVS sends the track title, artist, album, and duration to search for lyrics. Spotify metadata is optional and uses a Spotify Developer Client ID supplied by the user. Windows now-playing metadata is read locally from the Windows media session when available. See [Track info](docs/TRACK-INFO.md) and [Lyrics](docs/LYRICS-LAYER.md).

Live MIDI requires browser Web MIDI support and an explicit Enable MIDI action. OSC is received through the local server bridge. The app does not send OSC control feedback to devices.

## Photosensitivity and performance

Some presets and authored plates contain intentional flashes. The Player and projector use the flash limiter; the projector protection cannot be disabled. Offline export provides a separate opt-in control. If flashing imagery is unsuitable for you, stop playback or choose a different preset/show.

The default quality policy favors a steady frame rate and reduces render resolution before reducing frame delivery. Set Render quality to **Auto** for the adaptive policy. Higher output resolution can cost performance, and hardware results depend on the GPU and driver.

## Troubleshooting

- **A blank page opened from disk:** use the local server URL instead of `file://`.
- **The page does not load:** check that port 4300 is free, then restart the local server.
- **No WebGPU adapter in the Studio:** update the graphics driver and use a supported Edge or Chrome configuration on ANGLE D3D11. Do not force Vulkan for this release.
- **No live input:** select the live-input control and choose the intended device or shared audio source. Check the browser and Windows input permissions.
- **No online lyrics:** enable lyric lookup in Options. A match is not guaranteed; local tags and sidecars are used when present.
- **A preset appears black or is skipped:** check the Player status and choose another entry; incompatible or marked presets may be excluded from automatic selection.

For the detailed UI reference see [Studio](docs/STUDIO.md); for common errors see [Troubleshooting](docs/README.md#support-and-troubleshooting).

## Build and contribute

See [Development](docs/DEVELOPMENT.md) for source setup and checks. Keep AVS corpus goldens unchanged, preserve the user’s separate preset collection, and report CPU checks, builds, visual review and GPU measurements as distinct results.

## Licence

The AAAVS code is licensed under MIT; original AAAVS content is included under the project’s release terms. Third-party libraries, fonts, ports, and AVS presets retain their own licences and notices. The seven UnConeD AVS presets are redistributed byte-exact with attribution, not under the AAAVS MIT licence. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), [THIRD-PARTY-NERV.txt](THIRD-PARTY-NERV.txt), and [preset credits](docs/PRESET-CREDITS.md).
