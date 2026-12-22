# Changelog

All notable changes to Metro Savefile Doctor are documented here.

## [Unreleased]

### Added
- **Convert to 3D World**: turns a 2D save into a 3D World (beta) save, fitting
  every track to real terrain. Tunnels stay underground, viaducts stay above the
  street, platforms stay level, and crossing lines keep their clearance.
- **Save reset**: remove running trains and the signals they hold, set the game
  and play time to 0, and clear the "Track edit mode" popup.
- **Remove / restore routes**: keep every route in a separate file and put them
  back into a later version of the save, following track that has been split.
- **Simplify track**: drops points a line doesn't need (within 0.5 m) and joins
  running track pieces where nothing sits between them.
- **Editable CSV**: export names, fares, route settings and owned trains, edit
  them in a spreadsheet, and import them with a preview of every change.
- **All data CSV**: everything in the save, one column per category.
- Save name field and **SAVE AS**.

### Changed
- Route names in exports and analysis now come from `fullName`, where current
  saves keep them; they were blank before.
- CSV files are marked as UTF-8 and use Windows line endings, so Excel shows
  non-Latin names correctly. The tracks CSV has start and end elevations.
- Unsaved changes are tracked with a counter instead of comparing the whole save
  after every edit, which was slow on large saves.

### Fixed
- Saving right after an edit could do nothing: the message covered the button.
- Edits now reach the summary on the game's load screen (`mainSave.metadata`),
  and time edits reach every place the save stores the clock.
- Backups could fail silently because the app wasn't allowed to write next to
  the save.
- The analysis panel didn't refresh after an edit.
- Applying one quick edit wiped what was typed in the other fields.

### Removed
- **FIX ORPHANS** and **FIX EMPTY**: they looked for `route.path`, which current
  saves don't have, so they would have deleted every track or every route.

## [1.2.0]

### Added
- **Export** saves to GIS and spreadsheet formats: GeoJSON, KML, KMZ, and CSV
  (stations, routes, tracks). Stations become points; tracks and routes become
  lines, with routes assembled from their track path and styled by line color.
- Node CLI: `npm run export -- <save> <format> [output]`.
- Desktop **EXPORT** panel in the sidebar.

### Fixed
- **Lossless `.metro` writes.** The writer now preserves the entire save bundle —
  main save, all autosaves (with their full data), timelapse frames, viewport,
  and version — instead of rebuilding a lossy subset. Previous versions destroyed
  autosaves and timelapse data when saving an edited file.
- **Thumbnail preserved.** The save thumbnail is kept and its header offsets are
  written correctly; earlier versions left a stale offset that corrupted the
  thumbnail shown in the game's menu.
- **Accurate header stats.** Money, station/route/train counts, and elapsed time
  are recomputed into the header on save, so the game's home menu reflects your
  edits without having to load the save.

## [1.1.0]

- Desktop app (macOS / Windows / Linux) with drag & drop, quick editing,
  analysis reports, and auto-backup.
