# Track info: what is playing, for every show

The shared Player and every show know the current track's title, artist, album, year, track number, cover art and
lyrics (synced when available), so title cards, credits and future lyric plates show the real song instead of
placeholders. This page is the contract. The code lives in:

| Part | File |
| --- | --- |
| Contract and pure helpers | `src/track-info.ts` |
| Tag reader (self-written, no dependencies) | `src/track-tags/` (+ `src/track-tags.worker.ts`) |
| Host store (one per page) | `src/show/track-host.ts` |
| Worker message | `src/show/protocol.ts` (`show-track`) |
| Worker registry | `src/show/track-registry.ts` |
| Title-card typography | `src/show/title-card.ts` |
| Command Center card text | `src/shows/nerv/show-text.ts`, `boot.ts`, `end.ts` |
| Sidecar lyrics on the Player's server | `tools/lyrics-sidecar-server.mjs` |

## Privacy

Metadata and cover art stay in memory. Lyrics stay in memory except for explicitly enabled online sidecar caching (docs/LYRICS-LAYER.md):

- They are never persisted with presets or setups, and no storage API (localStorage, IndexedDB, caches) is used.
- They are never logged in full. Diagnostics use `describeTrack`, which gives artist and title (cut to 80 characters)
  plus counts, and never lyrics or comments.
- They are never written into packages or build output.
- Hosts pass a file's basename only, never its path. The Player server's sidecar lookup takes a basename and refuses
  anything that could name a directory.

`tools/check-show-track.mjs` enforces the storage and logging rules on the store, the registry and the client.

## Sources and merge

`buildTrackInfo` merges up to three sources field by field, in this order of trust, and records each field's source
(`tags`, `host`, `filename` or `unknown`):

1. **`tags`**: what the file says about itself (the Player's tag reader). A sidecar `.lrc` overrides the embedded
   lyrics.
2. **`host`**: what the host player knows (MPC-HC's IAMMediaContent and cover art, through the native bridge).
3. **`filename`**: parsed from the basename. Supported forms are "Artist - Title", "01 Title", "01. Title",
   "01 - Artist - Title" and "Artist - 01 - Title"; underscores count as spaces, and video-site noise such as
   "(Official Video)" is removed.
   - A file-name artist is never paired with a title from another source.
   - A bare number before "Artist - Title" ("50 Cent - …") belongs to the artist, unless it is zero-padded.

Every value is sanitised against the limits in `TRACK_LIMITS`:

- Text is cleaned (control and bidi characters removed, NFC) and capped by code points.
- Numbers are range-checked.
- Covers are sniffed from their magic bytes (JPEG, PNG, GIF, WebP, BMP), capped at 4 MiB, and copied off any larger
  buffer.
- Timed lines are sorted and closed: a line ends at the next one, at most 30 s later, or 4 s after the last.

The **episode number** (01..99) is the track number when known (101 becomes 02). Otherwise it is an FNV-1a hash of
lower-case "artist\0title" (else the basename), so the same track always gets the same episode. When nothing is known
it is 01.

## Tag reader

`readTags(source)` reads with ranged reads, so the audio is never loaded: a 200 MB file costs a few KiB. Supported tags:

- **ID3v2.2/2.3/2.4:**
  - Text frames, TXXX, COMM, APIC/PIC with front cover preferred, USLT (LRC inside becomes synced lines), SYLT
    (millisecond stamps, words grouped into lines), TBPM, TKEY and TLEN.
  - Unsynchronisation, extended headers, footers, and the iTunes v2.4 plain-size bug.
  - Compressed or encrypted frames are skipped.
- **ID3v1/1.1**, with the 192-genre table.
- **FLAC**: STREAMINFO duration, Vorbis comments, PICTURE blocks.
- **Ogg** Vorbis, Opus and FLAC: comment packets across pages, METADATA_BLOCK_PICTURE, duration from the last granule.
- **MP4/M4A**:
  - `ilst` fields: ©nam ©ART ©alb aART ©gen/gnre ©wrt ©day trkn disk tmpo ©cmt ©lyr covr, and freeform `----`.
  - Duration from `mvhd`.
  - `moov` is found anywhere in the file, including in old QuickTime files without `ftyp`.
- **APEv1/v2**, including binary cover items.
- **WAV** LIST/INFO and `id3 ` chunks, RF64; **AIFF/AIFC** NAME/AUTH/ANNO and `ID3 ` chunks; duration from fmt/data or
  COMM.

When one file carries several tags they merge in this order: the container's own, then ID3v2, then APE, then ID3v1.
Every size is bounded (`TAG_LIMITS`): 16 MiB per tag, 32 MiB of `moov`, 1024 items, bounded walks and depth. A malformed
frame costs only itself. `readTags` never throws: failures become `issues`, which never contain tag text.

`parseLrc` handles several stamps per line, `[offset:±ms]`, `[ti:] [ar:] [al:]`, enhanced `<mm:ss.xx>` word timing
and bounded input.

## Hosts

**One store per page** (`createHostTrackStore`), published as `window.aaavsTracks` like `aaavsShowPacks`:

- `open(basename)` starts a new file and returns its token.
- `setTags(token, fields)`, `setSidecar(token, lyrics)` and `setBridge(message)` update the current file.
- Each change bumps the revision and posts a `show-track` message to every attached show worker.
- Workers are attached where packs are: new single-view show workers (a parked spare stays attached) and Multiview
  lanes on the show engine.

### Standalone Player

- **Tags:** on each opened file the Player reads its tags in `track-tags.worker.js`. The read times out after 10 s,
  and a stuck worker is restarted.
- **Sidecar lyrics:** an `.lrc` picked together with the audio is used: same stem, or the only `.lrc` picked.
  Otherwise the Player asks its library server, which serves `<stem>.lrc` from a flat lyrics directory:
  `createLibraryHandler(root, { lyrics })`, env `AAAVS_LYRICS=<dir>`, or default `lyrics/` beside the page.
  A missing directory/file is a local miss; only the explicit online option permits a lookup and save.
  - The server refuses names with directories, links, non-regular files and anything over 512 KiB.
  - It decodes UTF-8, falling back to Latin-1.
- **Header:** the Player's header shows "Artist — Title" once known.

### MPC-HC (native; this repository only documents the message)

The native host sends a JSON `track` message to the WebView when a file opens and whenever its metadata changes:

```json
{"type":"track","id":"<64 hex, optional>","title":"…","artist":"…","album":"…","albumArtist":"…","year":"1997",
 "track":"7/12","genre":"…","composer":"…","duration":245.3,"path-basename":"07 Song.flac",
 "cover":"data:image/jpeg;base64,…"}
```

Rules for the message:

- **Subsets:** any subset of the fields is valid.
- **`id`:** the song-map cache identity (docs/SONG-MAP.md). It is handled exactly as before.
- **Legacy message:** `{"type":"track","id":…}` alone changes no metadata.
- **`path-basename` (or `basename`):** the file name only. A full path is reduced to its last segment, but the native
  side should never send one.
  - A basename different from the current one starts a new file, and the previous host fields are forgotten.
  - The same basename, or none, replaces the host fields of the current file.
- **`track`:** `"7"` or `"7/12"`. `trackNumber` / `trackTotal` are also accepted.
- **`year`:** a year or a date string. `bpm` and `key` are optional.
- **`cover`:** an image data URL (JPEG, PNG, GIF, WebP, BMP), at most 4 MiB encoded. Anything else is ignored; virtual
  host URLs are not fetched yet.
- **Escaping and size:** the JSON must be escaped properly. Text fields are cut to 200 characters (lyrics and comment
  to 64 KiB).

Suggested native sources: IAMMediaContent (`m_pAMMC` in `MainFrm.cpp`) for title/author, IAMMediaContent2 or the
splitter's property bag where available, and `CoverArt.cpp` for the cover. The native change itself is not part of this repository
and is uncompiled here.

## Worker message: `show-track`

```ts
{ type: 'show-track', generation: <track revision>, params: { title?, artist?, album?, albumArtist?, year?, genre?,
  composer?, subtitle?, trackNumber?, trackTotal?, episode? }, lyrics?: TimedLine[] | null, cover?: { mime, bytes } | null }
```

- **Host-wide, like `show-pack`:** `generation` is the host's track revision, not a show generation, so the message is
  never dropped for belonging to an old show. It is handled before the generation gate.
- **Latest wins:** a revision at or below the held one is ignored.
- **Validation:** the worker validates the shape (keys, sizes, line counts, cover type and size) and normalises the
  lines again.
- **Next plate window, never mid-animation:**
  - Preset dialect (Command Center and other show presets in the Player): the worker takes the latest track when a plate window
    starts. A window's plates get the track params under their own (a pack id wins), and the engine gets that track's
    Lyrics.
  - Show dialect (song-map shows, stills): plates that are not on screen are rebuilt with the new params and lyrics.
    A plate on screen, or within a second of `t`, keeps its scene until it is off screen.
- **Lyrics:** each revision gets its own Lyrics object, and a scene keeps the one it was built with. Lines without
  word timing get words spread over the line, so karaoke queries (`wordAt`, `lineCharProgress`) work on every source.
- **`show-init` params:** they win over track params, which is how the stills renderer passes the reference song.

## Shows

**Command Center** (`nervText`):

- **Boot card:** "EPISODE:NN" from the track, the title in two balanced lines, and the artist under it when known.
- **End credits card:** album and year under "EPISODE:26'" (upstream's finale label, kept). Then MUSIC, the artist,
  and the quoted title. A track known only by its title shows the title in the artist's place and never a made-up
  artist.
- **Japanese subtitle line:** stays the fixed show line unless the track has a subtitle tag.
- **Placeholders:** "AUDIO SIGNAL" and "UNKNOWN ARTIST" appear only when nothing is known. That path is bit-identical
  to the cards before track info.

**Title-card typography** (`drawTitle` / `layoutTitle`):

- **Faces:** a bundled OFL face (Canvas2D, with horizontal squeeze and embolden) or a pack bitmap font (glyph grid,
  integer scales for pixel art).
- **Fitting:** from `size` down to `minSize`, with tracking in em.
- **Line breaking:** up to `maxLines` balanced lines, hard breaks for over-long words, and an ellipsis as the last
  resort.
- **Missing glyphs:** each one becomes its other case, its unaccented letter, an ASCII stand-in, '?', or a blank cell.

## Checks and stills

`check:mpc` runs:

| Check | Covers |
| --- | --- |
| `check-track-info` | Contract helpers, the file-name fallback, episode determinism and the bridge parser. |
| `check-track-tags-id3` / `-vorbis` / `-containers` | Every format, built in code: every version and encoding, truncation at every prefix, hostile and huge sizes, fixed-seed fuzz. |
| `check-track-tags` | LRC, merge order, the read budget, cross-format fuzz, the worker client, and sidecar serving over HTTP. |
| `check-show-track` | The protocol (including revision ordering), the store, the bridge, the next-plate-window rule, the hook lines, and privacy. |
| `check-title-card` | Layout, glyph fallback and the Command Center text rules. |

Stills (software GL):

```
node tools/render-show-stills.mjs --t 7.9,180.3 --track '{"title":"…","artist":"…","album":"…","year":"1997","episode":"07"}'
node tools/render-show-stills.mjs --t 7.9,180.3 --placeholder
```

On the reference fixture, the boot title card is at about 6.6–8.4 s and the end credits at about 179.4–181.2 s.

Opt-in online lyrics use `AAAVS_LYRICS`, else `lyrics/` beside the page. See [LYRICS-LAYER.md](LYRICS-LAYER.md) for the opt-in privacy and cache contract.


## Live service progress

The browser Live input adapter publishes optional service metadata through this same store. `HostTrackStore.playback` and `setPlayback` hold progress/duration/playing, the observed capture-time anchor, a track-change card anchor and sync offset in memory. `playbackAt(capturePosition)` extrapolates service progress while playing and clamps to the reported duration. This state does not bump metadata revisions or alter `show-track`; `open`/`clear` forget it. Song-map identity remains a decoded-content hash, independent of service track IDs. The shared host uses this clock for live lyric overlays and the track-change anchor for title cards. File and native metadata behavior retains its existing contract. Live LRCLIB lookups use metadata only and do not create/cache a synthetic filename; see `docs/LIVE-CAPTURE.md`.
