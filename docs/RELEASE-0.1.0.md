# AAAVS v0.1.0

**Release status: candidate in preparation.** This page is the proposed release text; it is not a claim that the release gate, package scan, builds, or visual review have completed.

## Highlights

- A shared Player for local tracks, live input, song-aware shows, classic AVS presets, transitions, Multiview, lyrics, and title cards. It starts on the REMASTERED preset set: classic presets, byte for byte, with a marker that selects the resident WebGPU renderer.
- Six show sets: the Command Center set (a NERV-style set), Cinema, VJ Lines, Long Haul, Type Wall and Night Desk.
- Legacy Studio and graph-based Node Studio, including the VJ Bank and a dedicated [Node Studio guide](node-editor/README.md).
- Seven third-party AVS presets included with attribution, on the basis of the author's embedded notice, and the REMASTERED presets, each credited to its original author in [Remastered preset credits](REMASTER-CREDITS.md), alongside original AAAVS content.
- ANGLE D3D11 as the single release backend and a framerate-first Auto quality policy.

## Contents and attribution

AAAVS code is MIT-licensed. Third-party libraries, fonts, ports, and presets retain their own licence terms. The seven UnConeD presets are redistributed byte-exact with their notices; they are not covered by the AAAVS MIT licence. See [third-party notices](../THIRD-PARTY-NOTICES.md) and [preset credits](PRESET-CREDITS.md).

Command Center menu and folder labels are neutral. Its internal show and plate IDs remain stable. In-frame franchise text is intentionally retained and expanded; logos and wordmarks are not drawn as graphics. The generated public-name scan is expected to allow this artwork text only in the Command Center plate source and its bundled worker output.

## Not included

- The third-party AVS bank beyond the seven attributed presets and the REMASTERED set. A remaster whose author asks to be contacted before use is withheld.
- The Castle and Survival Horror show sets, the HUD packs and the HUD engine of earlier builds. They are not part of this repository or the package.
- An MPC-HC zip distribution. The MPC-HC port is a separate, parked project.
- Spotifast. It is a separate project and does not ship with AAAVS.
- The hosted web version, which is built in its own project.

## Verification and acceptance

The release candidate is not ready to tag until `npm run release:verify`, the builds, software still review, and package inspection complete with saved logs. Final D3D11 per-plate measurements are pending a quiet benchmark window. Visual review of the Type FX shaders and the Command Center plates is still pending. Hardware GPU evidence and visual review are recorded separately from CPU checks and builds.
