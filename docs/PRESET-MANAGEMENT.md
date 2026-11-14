# Preset management: ratings, folders and setups

The Player keeps your preset collection in the `avs presets/` folder in the repository root. `npm run setup` installs the release collection there when the folder is missing, and the local server reads and writes it. The collection and your ratings stay on your machine; `avs presets/` is not tracked by git.

Open **Preset Manager** with **Ctrl+F6** or its button in the transport row, and **Setup Builder** with **Ctrl+F7**. **Escape** closes either view. Typing in their fields does not trigger playback shortcuts. The manager's footer lists the shortcuts.

| Key | Action |
|---|---|
| Ctrl+F6 / Ctrl+F7 | Open Preset Manager / Setup Builder |
| Ctrl+F8 | Play the last folder again |
| F6 / F7 | Lower / raise the rating of the preset on screen |
| F8 | Mark the preset on screen as not working |
| Shift+F10 | Open Options |

Inside the Preset Manager's list: `/` or Ctrl+F searches; the arrow keys, Page Up/Down, Home and End move; Enter loads the focused preset; Shift+Enter plays the folder from it; Ctrl+Enter plays the folder or its filtered results; Space toggles selection (Shift+arrows extends it, Ctrl+A selects all shown); `1`–`5` rate the focused preset; `M` toggles not working; `.` shows the playing preset. In the folder tree, Right and Left open and close folders, F2 renames and Delete removes a folder you made.

## Ratings

F7 raises the rating of the displayed preset by one star and F6 lowers it. Ratings are 1 to 5 stars. The manager's star buttons rate the selected row, which can differ from the playing preset.

A rated preset's file gets a suffix, for example `Original name [3 stars].avs`. The content hash prefix, the preset bytes and bitmap identity do not change. The server updates the file's modified time, and records the new path and rating in `avs presets/catalog/presets.json`. If saving the catalog fails, the rename and timestamp are rolled back. An existing file is never overwritten, links that point outside the collection are rejected, and errors appear in the interface.

The manager can search, filter, sort and page the list, and load a preset directly. **Show N+ stars** changes only which rows are listed; it is separate from the shuffle filter below. A status filter separates **Not marked broken** from **Marked not working**.

## Mark a preset as not working

Press **F8** to mark the displayed preset. Pressing it again leaves the mark in place. The manager's **Mark not working** button applies to its selected row, which can differ from the displayed preset. Marked entries show as not working in the list and are left out of automatic and random selection, including setups and song-clock selection.

The mark is saved as a `notWorking` flag in `avs presets/catalog/presets.json`. It does not rename or delete the preset, change its rating or touch its bytes.

To retest a marked preset, select it and choose **Load preset**. The mark alone does not block an explicit load; a preset known to be unparseable stays unavailable. When it works, choose **Clear not-working mark** to return it to automatic selection.

## Limit shuffle by rating

**Shuffle minimum rating** is in Preset Manager and in Options. The choices are all ratings (unrated presets included), 1+, 2+, 3+, 4+ and 5 stars only. The threshold applies when shuffle is on, to random Next, adaptive Auto, shuffled setups and song-clock selection. Sequential browsing and an explicit **Load preset** ignore it, and not-working marks always exclude a preset from automatic selection. The threshold is saved with the Player's settings and with each setup.

If no preset qualifies, the Player says so and keeps the current display instead of picking a lower-rated or marked one. Lower the threshold, rate another preset, clear a mark or turn shuffle off.

## Folders

Preset Manager shows a folder tree: AVS, Command Center, one root for each other show set, **Smart folders** (Favorites, Rated, Unrated, Marked not working, Unavailable, Recently played, Most played) and **My folders**. Select a folder and choose **Play folder**; Ctrl+F8 plays the last folder again. In My folders you can create folders and subfolders, add presets to them, rename and delete them (presets are kept), and save a search as a folder.

A folder can carry its own play order and playback options (**Save current settings**, **Clear saved options**). Playing a folder replaces the active setup, and browsing a folder does not change what is playing. **Save folder as setup** turns a folder into a setup; a setup holds at most 500 presets, and the Player reports any members left out. Folder definitions, last folder and play counts are saved in your collection's private folder (see below).

## Setups

A setup is a saved, ordered preset list plus shuffle, minimum shuffle rating, Auto phrase length, transition style and duration, and manual and automatic transition preferences. A song-clock setup also saves BPM, offset, bars per scene and a shuffle seed. A setup does not edit the effects inside a preset. At most 100 setups can be saved.

1. Open Setup Builder and choose **New setup**.
2. Select presets on the left and use **Add to setup**.
3. Reorder with the arrow buttons, remove entries, and set playback and transition options.
4. **Save setup** stores it; **Activate setup** applies it to this session. An unsaved draft can be activated without overwriting a saved setup.
5. **Use entire library** removes the preset-list restriction. Saved setups are available again on the next launch.

Setups store content hashes rather than file names, so ratings and renames do not break them. A missing preset blocks activation, with an explanation. Deleting a setup does not delete preset files. Automatic preset changes wait while Preset Manager or Setup Builder is open.

## Where things are stored

- `avs presets/presets/unique/` and `avs presets/catalog/presets.json`: the presets and their catalog, including ratings (in file names and the catalog) and not-working marks.
- `avs presets/.aaavs-private/`: your setups (`setups.json`), Player settings (`settings.json`), folders (`folders.json`) and play counts (`stats.json`). The server never serves this folder as a web asset.

`npm run setup` installs the collection only when `avs presets/` is missing, so an existing collection, with its ratings, marks and setups, is not overwritten.

## Checks

CPU fixtures run by `npm run check` cover the library service (`tools/check-standalone-library.mjs`: rating renames, timestamps, rollback, rejected paths, not-working flags), the manager and setup views (`tools/check-mpc-management.mjs`) and the folder tree, queries, store and play order (`tools/check-mpc-folders.mjs`, `tools/check-mpc-folder-query.mjs`, `tools/check-mpc-folder-store.mjs`, `tools/check-mpc-folder-play.mjs`). They do not establish how the views look or behave with real shortcuts in a browser.
