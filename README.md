# 🏥 Subway Builder Savefile Doctor

A beautiful TUI (Text User Interface) tool for editing Subway Builder save files.

## Desktop App

**[Download the latest release](https://github.com/ejfox/metro-savefile-doctor/releases/latest)**

Cross-platform desktop app with a crackintro aesthetic:
- **macOS**: `.dmg` (Apple Silicon & Intel)
- **Windows**: `.msi` installer
- **Linux**: `.AppImage` / `.deb` / `.rpm`

Features drag & drop, quick editing, analysis reports, and auto-backup.

## Features

- 💰 **Edit Money** - Give yourself unlimited cash
- ⏱️ **Edit Game Time** - Change elapsed simulation time
- 🚆 **Edit Train Count** - Change owned train count
- 🎫 **Edit Transit Cost** - Change ticket price for riders
- 🗺️ **Export** - GeoJSON, KML, KMZ, and CSV (stations / routes / tracks)
- 🏔️ **3D World** - Convert a 2D save to a 3D World save on real terrain (desktop)
- 🧰 **Shortcuts** - Reset a save, move routes between saves, simplify track (desktop)
- 📝 **Spreadsheet Editing** - Edit names, fares and route settings as CSV (desktop)
- 💾 **Auto Backup** - Creates backups before modifying
- 📦 **Binary Format Support** - Handles both JSON and .metro binary saves
- ✨ **Beautiful TUI** - Interactive terminal interface with colors

### Lossless writes

The `.metro` writer preserves the **entire** save bundle — main save, all
autosaves (with full data), timelapse frames, viewport, version, and the
thumbnail — and only rewrites the fields you edit. It also recomputes the header
stats so the game's home menu shows your edited money/stations immediately.

## Export

Turn any save into a GIS or spreadsheet file. Stations become points, tracks and
routes become lines (routes are assembled from their track path and keep their
line color).

```bash
# tsx or bun
npm run export -- ~/saves/my-city.metro geojson
npm run export -- ~/saves/my-city.metro kml
npm run export -- ~/saves/my-city.metro kmz            # zipped KML for Google Earth
npm run export -- ~/saves/my-city.metro csv-stations
npm run export -- ~/saves/my-city.metro csv-routes ./routes.csv   # explicit output path
```

Formats: `geojson` · `kml` · `kmz` · `csv-stations` · `csv-routes` · `csv-tracks` ·
`csv-edit` · `csv-all`.
Open GeoJSON at [geojson.io](https://geojson.io) or in QGIS; open KML/KMZ in
Google Earth. In the desktop app, use the **EXPORT** panel.

### Editing in a spreadsheet

**EDITABLE CSV** (`csv-edit`) has the values worth changing by hand. Edit it, then
press **IMPORT CSV** in the desktop app with the same save open. Every change is
listed before anything happens, and values that would break the save are refused.
Keep the `id` column and the `##` rows as they are; rows can't be added or removed.

## Shortcuts (desktop)

- **Reset save** - removes running trains, sets the clock to 0 and clears the
  "Track edit mode" popup. Each part can be switched off.
- **Remove / restore routes** - keeps all routes in a `.routes.json` file and puts
  them back later. If track or a station has gone missing, the problems are listed
  and nothing changes.
- **Simplify track** - fewer points and pieces, with every line within 0.5 m of
  where it was. Stations, crossovers and junctions stay as they are.

## 3D World (desktop)

In a 2D save a track's height is measured from the street; in a 3D World save it is
metres above sea level. **CONVERT TO 3D WORLD** downloads the terrain and fits every
track to it, then lists the places worth checking.

- It only works for the game's built-in cities. Pick the city if the save comes
  from a custom map.
- Running trains and autosaves are removed. Routes, stations and money stay.
- Your 2D file isn't touched: saving asks for a new file. A 3D save can't be turned
  back into a 2D one, so keep the original.
- 3D World is a beta feature of the game, so a game update may change it.

Terrain: [Mapterhorn](https://mapterhorn.com/attribution), the source the game uses.

## Installation

```bash
cd tools/savefile-doctor
npm install
chmod +x cli.js
```

## Usage

### Basic Usage

```bash
# Edit a .metro binary save file (creates backup automatically)
./cli.js ~/Documents/SubwayBuilder/my-save.metro

# Or edit a JSON save file
./cli.js ~/path/to/your-save.json
```

### Advanced Options

```bash
# Save to a different file
./cli.js my-save.json --output modified-save.json

# Don't create backup
./cli.js my-save.json --no-backup

# Install globally
npm link
savefile-doctor ~/saves/my-save.json
```

## Controls

- **Arrow Keys** - Navigate menu
- **Enter** - Edit selected field
- **Escape** - Cancel editing
- **s** - Save changes
- **q** - Quit (without saving if you haven't pressed 's')

## Examples

### Give Yourself Money

1. Run the tool: `./cli.js my-save.metro`
2. Select "💰 Money"
3. Enter new amount (e.g., `999999999`)
4. Press Enter
5. Press 's' to save

### Fix Train Count

1. Run the tool: `./cli.js my-save.metro`
2. Select "🚆 Owned Trains"
3. Enter new count (e.g., `100`)
4. Press Enter
5. Press 's' to save

## Safety

- **Automatic Backups**: By default, creates `.backup` file before modifying
- **Validation**: Checks file format before editing
- **Non-Destructive**: Original file preserved unless you save changes

## Requirements

- Node.js 18+
- Subway Builder save file (.metro binary or JSON format)

## Supported Formats

- **📦 .metro files** - Binary format with 4KB header, compressed game data, and metadata
- **📄 JSON files** - Plain JSON save files

The tool automatically detects the format and handles both seamlessly.

## Troubleshooting

**"Invalid save file format"**

- Make sure you're using a Subway Builder save file
- File must be valid JSON with `data` and `version` fields

**"File not found"**

- Check the file path is correct
- Use absolute paths or relative to current directory

## Technical Details

Built with:

- [Ink](https://github.com/vadimdemedes/ink) - React for CLIs
- [Chalk](https://github.com/chalk/chalk) - Terminal colors
- [Meow](https://github.com/sindresorhus/meow) - CLI argument parsing

## Changelog

See [CHANGELOG.md](CHANGELOG.md). Latest: **1.2.0** — GeoJSON/KML/KMZ/CSV export
and lossless `.metro` writes.

## License

MIT
