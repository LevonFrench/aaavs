# Documentation index

## Getting started

- [AAAVS overview, setup, and controls](../README.md)
- [Studio guide](STUDIO.md)
- [Node Studio guide](node-editor/README.md)
- [Troubleshooting and support](#support-and-troubleshooting)

## Shows and content

- [Command Center scenes](COMMAND-CENTER-SCENES.md)
- [Long Haul plates](LONG-HAUL-PLATES.md)
- [Cinema plates](CINEMA-PLATES.md)
- [VJ Lines plates](VJ-LINES-PLATES.md)
- [Night Desk plates](NIGHT-DESK-PLATES.md)
- [Preset credits](PRESET-CREDITS.md)
- [Remastered preset credits](REMASTER-CREDITS.md)
- [Preset management](PRESET-MANAGEMENT.md)

## Audio and playback

- [Track information](TRACK-INFO.md)
- [Lyrics overlay](LYRICS-LAYER.md)
- [Song map](SONG-MAP.md)
- [Audio wiring](AUDIO-WIRING.md)
- [Multiview](MULTI-VIEW.md)
- [Transitions](AVS-TRANSITIONS.md)

## Development and release

- [Development setup and checks](DEVELOPMENT.md)
- [v0.1.0 release notes](RELEASE-0.1.0.md)
- [Type FX clean-room record](design/TYPE-FX-CLEANROOM.md)

## Support and troubleshooting

Use the local server URL rather than opening a page with `file://`. Confirm port 4300 is available. If WebGPU is unavailable in the Studio, check browser and graphics-driver support. For live audio, verify the selected input and operating-system microphone permissions. Online lyrics, MIDI, and Spotify metadata are optional and can fail independently without preventing local-track playback.

For feature-specific behavior, use the relevant guide above. Report the exact browser, page, preset/show label, and playback mode when filing an issue. Avoid including audio, personal library paths, private packs, or credentials in reports.
