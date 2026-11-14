# AAAVS agent guide

AAAVS is a web music visualizer. This repository holds the visualizer: the AVS engine, the shared Player, the Studio, the projector and offline renderer, the show engine and the shows, with their song maps, preset catalogs, asset packs and tools.

Start with [`README.md`](README.md) for what the project is and [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) for setup, checks and environment variables.

## Architecture

- Shared behaviour lives in `src/`. Player, Studio, projector and offline renderer use adapters, not duplicated engine code. The `mpc-*` files in `src/` are the shared Player host; only the name is historical.
- ANGLE D3D11 is the release graphics backend. Vulkan is not an alternate backend; any launcher override is opt-in. GPU tools and browser tests select `--use-angle=d3d11`.
- Studio and the AVS GPU lane need WebGPU. Show plates use WebGL2. Keep fallback and CPU paths explicit; CPU checks are not GPU or visual acceptance.
- Automatic quality is frame-rate first: Auto lowers render resolution before it drops frames.
- Frames are functions of media time, seed and audio. Seeks rebuild from the absolute clock. Do not add wall-clock time or uncontrolled randomness to show render code.
- The Player's local library service stores local settings and metadata. Static hosting has no library persistence. Private show packs are set through the server with `--show-packs` or `AAAVS_SHOW_PACKS`.

## Content rules

- Public show labels are neutral and use genre names. Keep internal ids, plate ids and the `.nerv` format stable.
- Shows are visualizers, not simulations. Sprite shows perform authored movement and never play out wins, losses, deaths or game-over outcomes.
- Do not draw franchise logos or wordmarks as graphics. Franchise text inside Command Center plates is part of the authored plates.
- The NERV-style ports come from [bizarro/evangelion](https://github.com/bizarro/evangelion) and [mexicat/pdoom-video](https://github.com/mexicat/pdoom-video) and keep their attribution. Fonts carry their OFL notices.
- Third-party AVS presets keep their authors' own terms and need their own attribution; the repository MIT licence does not cover them. See `THIRD-PARTY-NOTICES.md` and `docs/PRESET-CREDITS.md`.
- Private media, game rips, overlays, ratings, credentials and user collections never enter the repository or a package. Never inspect or change account, licensing or authentication data.

## Development and verification

Use `npm ci` to set up a clean clone. Do not re-record AVS golden hashes.

Run focused checks while editing, then `npm run check` when practical. Run long checks in a bounded background process with a saved log, and report an interrupted check as incomplete. Builds, software stills, GPU measurements, runtime review and acceptance are separate states.

The checks that need the development corpus of third-party presets are skipped in this repository and logged as `SKIPPED public export`. Native source checks skip when the port sources are absent (set `AAAVS_NATIVE_SRC` to run them).
