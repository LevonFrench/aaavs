# Changelog

This changelog follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Entries describe repository features; they do not imply that release verification has passed.

## [0.1.0] - 2026-12-07

### Player

- Added a shared Player with local-track playback, a music browser and queue, preset management, setup builder, rating and shuffle controls, and a local library service.
- Added optional live audio input, local Windows now-playing metadata, and optional Spotify metadata using the user’s own Client ID.
- Added one Ko-fi support link in the Player Options footer.

### Shows

- Added six song-aware shows: Command Center (16 plates), Long Haul (9), Cinema (5), Type Wall (4 directed plates plus 4 preset-only variants), VJ Lines (20), and Night Desk (14). Pixel Stage (6 plates) is a demo show for the sprite layer, not one of the six.
- Added authored visual transitions, show-owned transitions, title-card interstitials, and audio-aware timing. Show names in menus and public docs are neutral; internal IDs remain stable.

### AVS

- Preserved the AVS 2.81 compatibility lane and its byte-exact corpus checks.
- Selected seven UnConeD presets with attribution: Butterfly Caught, Daedalus, Don’t Trip and Drive, Goldie, Seismogrid, Silk Strings, and Tokyo Bullet.
- Added original AAAVS presets and show content. The broader third-party corpus used for compatibility checks is excluded from the release collection.
- Added the REMASTERED set, the folder the Player starts on: classic presets, byte for byte, with a marker that selects the resident WebGPU renderer, each credited to its author in `docs/REMASTER-CREDITS.md`.

### Studio and Node Studio

- Added the graph-based Node Studio, signal nodes, groups, the VJ Bank, graph save/load, and typed AVS preset editing.
- Added the Legacy Studio’s shared editor, projector, offline renderer, and live controls.

### Track info, lyrics, and title cards

- Added tag reading, `.lrc` parsing, sidecar lyrics, synced lyric overlays, optional LRCLIB lookup, track metadata transport, and title cards.
- Added track-aware show text and lyric timing.

### Live input

- Added browser live audio capture and MIDI/OSC controls, learn, recorded control lanes, and step patterns.
- Added a local OSC bridge and optional local Windows media-session metadata.

### Multiview

- Added a song-aware Multiview with bounded visible-tile rendering and recoverable sessions.

### Transitions

- Added transition ownership, song-structure timing, show transitions, channel changes, interstitials, and GPU crossfades where supported.

### Fonts and type

- Added a curated OFL font library and original Type FX / Type Wall content.
- The four Type FX shaders that were derived from Shadertoy (dune, filament, plasma and paint) were replaced with newly authored GLSL; see `docs/design/TYPE-FX-CLEANROOM.md`.

### Backend and performance

- Standardized the release target on ANGLE D3D11 across Player, Studio, Node Studio, projector and Multiview. Vulkan remains an opt-in launcher argument only.
- Made automatic quality framerate-first: it lowers render resolution before reducing frame delivery.
- Evaluated Vulkan as an alternative backend and did not adopt it: D3D11 is the only supported backend.

### Hardening

- Added bounded stream handling, stale-lock recovery, pack validation, held-scene recovery, multiview recovery, renderer failure reporting, and deduplicated CPU checks.
- Added checks for graph compilation, signal determinism, font coverage, and show determinism. Added release metadata and public-label scans and a release verifier (`npm run release:verify`).

### Licence

- Prepared MIT licensing for AAAVS code and third-party notices for libraries, fonts, ports, and credited AVS presets.

### Not included

- The third-party AVS preset bank beyond the seven credited UnConeD presets.
- Generated HUD packs or an MPC-HC distribution zip.

### Known issues and pending evidence

- Final per-plate D3D11 measurements are pending. No final performance number is claimed here.
- Hardware GPU measurements and a full release verification run are still pending.
- The public-name scan permits franchise text inside Command Center plates and their generated worker bundles while keeping public labels neutral.
