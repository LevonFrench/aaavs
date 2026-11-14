# Third-party notices

AAAVS source code is licensed under the MIT License in `LICENSE`. This file records separate terms for code, preset data, and fonts included in the repository or release build. Third-party material keeps its own license; it is not relicensed under AAAVS's MIT license.

## Runtime libraries

### three.js 0.186.1 — MIT

Source: https://github.com/mrdoob/three.js. The license below is copied from `node_modules/three/LICENSE`.

The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.


## opentype.js 2.0.0 — MIT

Source: https://github.com/opentypejs/opentype.js. The license below is copied from `node_modules/opentype.js/LICENSE`.

The MIT License (MIT)

Copyright (c) 2020 Frederik De Bleser

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.


### tiny-inflate 1.0.3 — MIT

opentype.js includes tiny-inflate for WOFF decompression. Source: https://github.com/foliojs/tiny-inflate. Its upstream license is reproduced here (copyright Devon Govett):

MIT License

Copyright (c) 2015-present Devon Govett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
## Visualizer and show-engine ports

### P(doom) video engine — MIT

Source: https://github.com/mexicat/pdoom-video. The upstream `LICENSE` text is reproduced below. The NERV adaptation and its separate copyright lines are documented in [`THIRD-PARTY-NERV.txt`](THIRD-PARTY-NERV.txt).

MIT License

Copyright (c) 2026 Giacomo Magnanini

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.


### NERV show port — MIT

Upstream projects: https://github.com/bizarro/evangelion and https://github.com/mexicat/pdoom-video. The source attribution and verbatim upstream MIT terms are in [`THIRD-PARTY-NERV.txt`](THIRD-PARTY-NERV.txt). The port adapts the P(doom) engine and scene structure; AAAVS carries its own further scene changes. No endorsement is implied.

### Nullsoft vis_avs — BSD 3-Clause

The ported AVS compatibility code in `src/avs/**`, `src/mpc-transition.ts`, and the Texer II default sprite data in `src/avs/effects/texer.ts` derives from Nullsoft's `vis_avs` implementation and APE behavior. This notice applies to those portions only; `src/mpc-transition-fx.ts` is original AAAVS code. Reference source: https://github.com/grandchild/vis_avs and https://github.com/visbot/vis_avs. Courtesy credit to the APE authors whose behavior informed compatibility work.
Copyright 2005 Nullsoft, Inc.
All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

  * Redistributions of source code must retain the above copyright notice,
    this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above copyright notice,
    this list of conditions and the following disclaimer in the documentation
    and/or other materials provided with the distribution.

  * Neither the name of Nullsoft nor the names of its contributors may be used to
    endorse or promote products derived from this software without specific prior
    written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL
THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT
OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Procedural noise — MIT

The simplex noise functions in src/show/glsl/common.ts derive from webgl-noise by Ashima Arts and Stefan Gustavson. Source: https://github.com/ashima/webgl-noise. The upstream license is reproduced below.

Copyright (C) 2011 by Ashima Arts (Simplex noise)

Copyright (C) 2011-2016 by Stefan Gustavson (Classic noise and others)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
### Hash without sine

The show code contains a hash function that its source comments credit to David Hoskins (“Hash without Sine”, Shadertoy `4djSRW`). The original licence header of that code has not been confirmed, and no licence is claimed or implied for it here.

### Inigo Quilez snippets

Selected mathematical snippets in the show code are credited to Inigo Quilez (https://iquilezles.org/). The original licence header of those snippets has not been confirmed, and no licence is claimed or implied for them here.

## Fonts

| Bundled files | Contents | Terms and detail |
| --- | --- | --- |
| `show-assets/fonts/src/` and font files at the directory root | Static Archivo and Cormorant instances; IBM Plex Mono | SIL Open Font License 1.1; see `show-assets/fonts/LICENSES.txt` |
| `show-assets/fonts/jp/` | Subsets of Noto Sans JP and Noto Serif JP | SIL Open Font License 1.1; copyright and any reserved names are listed in `show-assets/fonts/LICENSES.txt` |
| `show-assets/fonts/stroke/` | EMS derivatives and three Hershey fonts | EMS fonts use OFL 1.1 and identify parent copyrights/reserved names in `show-assets/fonts/LICENSES.txt`; Hershey terms are reproduced there |
| `show-assets/fonts/library/<family>/` | 64 Google Fonts families | Each family includes its own upstream `OFL.txt` and `METADATA.pb` |

All font files retain their individual terms. The common OFL 1.1 text and Hershey terms are reproduced in `show-assets/fonts/LICENSES.txt`.

## Redistributable AVS presets

The following seven AVS presets are byte-exact third-party works by Steven Wittens (UnConeD). They are **not** covered by AAAVS's MIT license. Their exact embedded notice is reproduced for each included file. The release catalog and full SHA-256 allowlist are `tools/release/avs-allowlist.json`.

### `UnConeD - Daedalus.avs`

Author: Steven Wittens (UnConeD) · https://www.acko.net

```text
(c) Steven Wittens / UnConeD
steven @ acko dot net - www.acko.net

If you wish to use any part (or the whole) of this preset in your own presets, packs or in another medium, you must include my name as a clear credit reference. Including my contact information/website address is not required, but appreciated.
Exception to the above: you may display these presets as a projection at parties, raves or clubs without credit reference on-screen.
```

### `UnConeD - Butterfly Caught.avs`

Author: Steven Wittens (UnConeD) · https://www.acko.net

```text
(c) Steven Wittens / UnConeD
steven @ acko dot net - www.acko.net

If you wish to use any part (or the whole) of this preset in your own presets, packs or in another medium, you must include my name as a clear credit reference. Including my contact information/website address is not required, but appreciated.
Exception to the above: you may display these presets as a projection at parties, raves or clubs without credit reference on-screen.
```

### `UnConeD - Don't Trip and Drive.avs`

Author: Steven Wittens (UnConeD) · https://www.acko.net

```text
(c) Steven Wittens / UnConeD
steven @ acko dot net - www.acko.net

If you wish to use any part (or the whole) of this preset in your own presets, packs or in another medium, you must include my name as a clear credit reference. Including my contact information/website address is not required, but appreciated.
Exception to the above: you may display these presets as a projection at parties, raves or clubs without credit reference on-screen.
```

### `UnConeD - Goldie.avs`

Author: Steven Wittens (UnConeD) · https://www.acko.net

```text
(c) Steven Wittens / UnConeD
steven @ acko dot net - www.acko.net

If you wish to use any part (or the whole) of this preset in your own presets, packs or in another medium, you must include my name as a clear credit reference. Including my contact information/website address is not required, but appreciated.
Exception to the above: you may display these presets as a projection at parties, raves or clubs without credit reference on-screen.
```

### `UnConeD - Seismogrid.avs`

Author: Steven Wittens (UnConeD) · https://www.acko.net

```text
(c) Steven Wittens / UnConeD
steven @ acko dot net - www.acko.net

If you wish to use any part (or the whole) of this preset in your own presets, packs or in another medium, you must include my name as a clear credit reference. Including my contact information/website address is not required, but appreciated.
Exception to the above: you may display these presets as a projection at parties, raves or clubs without credit reference on-screen.
```

### `UnConeD - Silk Strings.avs`

Author: Steven Wittens (UnConeD) · https://www.acko.net

```text
(c) Steven Wittens / UnConeD
steven @ acko dot net - www.acko.net

If you wish to use any part (or the whole) of this preset in your own presets, packs or in another medium, you must include my name as a clear credit reference. Including my contact information/website address is not required, but appreciated.
Exception to the above: you may display these presets as a projection at parties, raves or clubs without credit reference on-screen.
```

### `UnConeD - Tokyo Bullet.avs`

Author: Steven Wittens (UnConeD) · https://www.acko.net

```text
(c) Steven Wittens / UnConeD
steven @ acko dot net - www.acko.net

If you wish to use any part (or the whole) of this preset in your own presets, packs or in another medium, you must include my name as a clear credit reference. Including my contact information/website address is not required, but appreciated.
Exception to the above: you may display these presets as a projection at parties, raves or clubs without credit reference on-screen.
```
Recorded videos and other reproductions must include a clear credit to Steven Wittens (UnConeD). Contact information is appreciated but not required. The notice's no-credit exception applies to projection at parties, raves, or clubs; it does not extend to recordings.

<!-- remastered-credits:begin (generated by tools/generate-remastered-manifest.mjs) -->

## REMASTERED presets

The Player starts on the REMASTERED set: 84 classic AVS presets by 30 named authors. Each file is the author's original preset byte for byte with one marker Comment appended; the author's own embedded notice is inside the file. These works are **not** covered by AAAVS's MIT license, and no formal licence is on record for them. They are published with credit to their authors, who may ask for a preset to be taken down. 3 forbid copying the whole preset and claiming it; they are marked below. A preset whose notice asks to be contacted before it is used is not included. The same list with licensing status is in `docs/REMASTER-CREDITS.md`, and the hashes of every file and its original are in `assets/remastered/manifest.json`.

- ZZZ-Nic01 - Fiery Aftermath — Nic01
- Event Horizon (Ice Vs Fire Remix) — unknown author
- [l0tus vs. unconed] neon nightmare — l0tus (with UnConeD)
- 04-Something Like Silas — Amphirion
- 01 mykaL  pattern i — mykaL
- VisKey-9-Fire-flight — VisKey
- Nic01 - Randomly Walking — Nic01
- -BONUS- Galaxy — avs-ike (Ike Delongchamp)
- 000 . intro — framesofreality
- Justin - groove — justin
- lone - Oh my god, it's full of stars (justinmod) — lone (modified by justin)
- 002 . distracter zera — framesofreality
- 01-Userkaft - Deep Bass — Userkaft
- Net2 — vflorelo
- -BONUS- Hallucination — avs-ike (Ike Delongchamp)
- justin - new interferences rule — justin
- 02-Userkaft - MARION — Userkaft
- 02 blast — Shock Value
- 02-Gatherer of Light — Amphirion
- Tuggummi - sphere — Tuggummi
- Digital Delta (remix) — avs-ike (Ike Delongchamp)
- mixing candy — unripeLemon
- 002 . lightering theatrum — framesofreality
- +p-k - pure flame (light me up rmx) — p-k (remix by Degnic)
- +Stardust - The Eggs Show (breakfast rmx) — Stardust (remix by Degnic)
- +Nic01 - Pillars of thought (cow rmx) — Nic01 (remix by Degnic)
- justin - quite nice — justin
- 2 - morphing water (slow) — fragmer
- STRIPE 1 — micro.D
- -+dAsN00b+- - screenmate (rMxD bY -+dAsN00b+-) — dAsN00b (remix; original author not recorded)
- justin - superscope love — justin
- Nic01 - Swirling Mass — Nic01
- Tribute to Catminddo — unknown author
- 10____________skupers______________angelicorifice__backtotheeightbit__rmx — skupers
- 01-Userkaft -  Laser lights — Userkaft
- 02 - 143 = I Love You — JjcL237
- 00___________________mazzy______________intro__connectingdotzerofour — mazzy
- Space Creation — unknown author
- 001 . heart throbs water — framesofreality
- 18-Userkaft - Electric interferences — Userkaft
- 3 in 1 — unripeLemon
- 01-Picasso — Amphirion
- Tag - Lightspeed — Tag
- 01- Underwater — Amphirion
- lone - Gold shower 3D (justinmod) — lone (modified by justin)
- el-vis - golden — el-vis
- 022 . prewritten humor — framesofreality
- Tuggummi - Falling Heavens — Tuggummi
- 02____________________stardust______________roxon__twentynineisdisconnected__rmx — Stardust
- wheel — vflorelo
- Tuggummi - 48 - PREVIEW — Tuggummi [RESTRICTION]
- duo - warm freeform — duo
- lone - No way to go 3 — lone
- 001 . moments become us — framesofreality
- justin - joy — justin
- Universe of Lights (Green Version) — unknown author
- 01.____________over my head — Amphirion [RESTRICTION]
- 001 . earte zed naer777 v7 — framesofreality
- Imported Fire — unknown author
- 02 - Tuggummi - Sound Pyramid — Tuggummi [RESTRICTION]
- 000 . intro — framesofreality
- justin - spiro — justin
- 002 . dcgjgf v4 — framesofreality
- 01-Userkaft - Phsycotic — Userkaft
- ewrt — Catminddo
- Neverlong — unknown author
- 01-Picasso — Amphirion
- Tuggummi - 4-way — Tuggummi
- Nic01 - Interferenz — Nic01
- Trip sperimee243 — Catminddo
- 15_______zamuz______________Òleo__effulgenceaureole_rmx — zamuz
- 0 - exploration — fragmer
- Tuggummi - Nightmare Flower — Tuggummi
- 002 . dcgjgf v5 — framesofreality
- 02. Superscope 2k2 — avs-ike (Ike Delongchamp)
- yathosho__skogsklocka — yathosho
- 02-Userkaft - Dimensional Gate — Userkaft
- 02 - Montana - Countefeit — Montana
- acid glassex1 — Catminddo
- justin - bouncing colorfade — justin
- avstut00 — unknown author
- Still Motion — Horse-Fly
- Euclid (Sonix Mix) — Horse-Fly (Sonix Mix; optimized by Tuggummi)
- 002 . aeduqeta — framesofreality

<!-- remastered-credits:end -->

## External services

No service code is bundled. LRCLIB is an optional lyrics lookup service; artist and track title are sent only when the user enables online lyrics. Spotify's Web API is optional metadata integration and requires the user's own Client ID.

## Names and trademarks

Winamp and Advanced Visualization Studio (AVS) are names associated with their respective owners. Nullsoft is a trademark/name associated with its owner. Their use identifies compatibility and source lineage only. No endorsement or affiliation is implied.

Node.js runtime notice: when a release package is built with a pinned Node.js archive (`--node-zip`), `tools/build-release.mjs` copies `node.exe`, `LICENSE` and `README.md` from that archive into `runtime/` of the package; the `runtime/LICENSE` file is the Node.js license text for that bundled `node.exe`. A package built without the archive does not contain Node.js.