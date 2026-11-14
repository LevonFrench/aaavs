# Development

This guide is for contributors working from a source checkout. It describes the shared visualizer repository and its CPU/build checks; it does not authorize changes to another application’s preset collection.

## Requirements and setup

Use Node.js 24 (the current validation runtime is 24.19.0). Check scripts support Node.js 22.18 or newer. Install the locked dependencies in a clean clone, then start the development server:

```powershell
npm ci
npm run dev
```

The dev command builds the app and serves it locally at <http://127.0.0.1:4300/>. `npm run serve` starts the server without building. The Player is `/`; Legacy Studio is `/studio`; Node Studio is `/studio-next`. Use the local server rather than `file://`.

## Build and checks

```powershell
npm run build
npm run build:player
npm run build:mpc
npm run check
```

`npm run check` chains `check:static`, `check:fast`, `check:corpus`, and `check:mpc`. The corpus checks are the byte-exact compatibility gate for the AVS implementation. Never update their expected hashes to hide a code change. `check:mpc` includes TypeScript, host, show, song-map, pack, sprite and performance checks; native-source checks can report `SKIPPED` when the sibling native checkout is absent.

For a normal development change, run the narrow relevant check first, then the required full check chain when practical. Long checks should run in one bounded background process with a saved log and recorded exit status; report interruptions as incomplete. A CPU check does not establish visual quality or GPU performance.

Node Studio documentation is in [the node-editor guide](node-editor/README.md). `node tools/check-release-meta.mjs` checks version and licence metadata and the relative links in `README.md` and `CHANGELOG.md`; `node tools/check-public-names.mjs --source` checks that public labels stay neutral.

## Local configuration

| Setting | Purpose |
|---|---|
| `AAAVS_NATIVE_SRC` | Path to the native MPC-HC source tree when a check needs it. Without it, checks look for the sibling checkout. |
| `AAAVS_REQUIRE_NATIVE=1` | Turn a skipped native conformance check into an error. |
| `AAAVS_SHOW_PACKS` | Add a per-machine show-pack directory to the Player server. `--show-packs <dir>` takes precedence. |
| `AAAVS_CHECK_TIMEOUT_S` | Set a check-runner timeout in seconds where the runner supports it. |
| `AAAVS_PRIVATE_COLLECTION=1` | Run the checks that need a local development corpus of AVS presets. Without it they are skipped. |
| `AAAVS_NAME_OVERLAY` | Path to a local name-overlay file that sets display names for presets and folders in the Player. |

Private artwork, ratings, collections, and credentials do not belong in source control. Configure private packs through the local server option or environment setting; do not copy them into the repository.

## Repository boundaries

Shared runtime and visualizer behavior lives in `src/`; host-specific code stays in its adapter. Keep scenes deterministic from media time, seed, and audio. Do not put timers or wall-clock state in show render code. Build public features against procedural or original content and preserve third-party notices.

A personal AVS preset collection, if you keep one, lives outside the repository. Development and release tasks must not write, rename, rate, or install files into it. Keep the tracked AVS corpus unchanged unless a specifically authorized source correction is being made, and never re-record its golden hashes.

## Release verification

`npm run release:verify` (`tools/release-verify.mjs`) is the release gate: it starts from a clean source tree, runs the checks and builds, scans a clean source clone and builds the allowlisted Windows package. A release candidate is not done until it passes once without interruption, with its log kept. Record CPU checks, builds, software stills, hardware measurements and package contents as separate evidence.

## Remastered presets and the public export

The REMASTERED release presets live in `assets/remastered/` with a manifest (file, SHA-256, the original preset's name and SHA-256, author, notice class). `node tools/generate-remastered-manifest.mjs` rebuilds the manifest, `docs/REMASTER-CREDITS.md`, the Player credits data and the REMASTERED section of `THIRD-PARTY-NOTICES.md` from a local preset collection (read only); `--check`, part of `npm run check:static`, needs only tracked files. A remaster whose author asks to be contacted before use is withheld: it is not copied, and the manifest lists it under `withheld`. The release collection installs the rest under `presets/unique/REMASTERED`, the folder the Player starts on.

The wider development corpus of third-party presets is not part of this repository. Here `npm run check` skips the commands listed in `tools/release/public-export-skips.json`, because they need that corpus, and says so for each one.
