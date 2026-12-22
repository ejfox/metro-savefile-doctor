/**
 * Save Data Store - Svelte 4 version
 */

import { writable, derived, get } from 'svelte/store';
import { readFile, writeFile, copyFile } from '@tauri-apps/plugin-fs';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import {
  checkIntegrity,
  checkTracks,
  convertTo3DWorld,
  exportSave,
  makeGround,
  readEditableCSV,
  removeRoutes,
  resetRunningState,
  restoreRoutes,
  serializeJsonSave,
  serializeMetroSave,
  setElapsedTime,
  simplifyTracks,
  syncStats,
  tilesNeeded,
} from '@metro-savefile-doctor/core';
import type {
  ConversionReport,
  CsvImport,
  ExportFormat,
  IntegrityReport,
  MetroSaveData,
  ResetOptions,
  ResetResult,
  RestoreResult,
  RouteSidecar,
  SimplifyResult,
} from '@metro-savefile-doctor/core';
import { downloadTiles } from '../terrain';

export const filePath = writable<string | null>(null);
export const fileName = writable<string | null>(null);
export const fileFormat = writable<'metro' | 'json' | null>(null);

export const saveData = writable<MetroSaveData | null>(null);

/** Goes up every time a file is loaded, so panels know to clear old results */
export const loadCount = writable(0);

// Counting edits instead of comparing whole saves: big saves are over 100 MB of JSON
const revision = writable(0);
const savedRevision = writable(0);
export const isModified = derived(
  [revision, savedRevision],
  ([$revision, $savedRevision]) => $revision !== $savedRevision
);

/** Make a change to the loaded save, and tell everything that shows it. */
function edit<T>(change: (save: MetroSaveData) => T): T | null {
  const save = get(saveData);
  if (!save) return null;
  const result = change(save);
  syncStats(save);
  saveData.set(save);
  revision.update((n) => n + 1);
  return result;
}

const nameOf = (path: string) => path.split(/[\\/]/).pop() || path;
const baseName = () =>
  (get(fileName) || get(saveData)?.name || 'save').replace(/\.(metro|json)$/i, '');

// Action functions
export function loadSave(data: MetroSaveData, path: string, format: 'metro' | 'json') {
  saveData.set(data);
  filePath.set(path);
  fileName.set(nameOf(path));
  fileFormat.set(format);
  revision.set(0);
  savedRevision.set(0);
  sidecarWithProblems.set(null);
  loadCount.update((n) => n + 1);
}

export function updateMoney(value: number) {
  edit((save) => (save.data.money = value));
}

export function updateElapsedTime(value: number) {
  edit((save) => setElapsedTime(save, value));
}

export function updateTrainCount(value: number) {
  edit((save) => (save.data.ownedTrainCount = value));
}

/** The name shown in the game */
export function updateSaveName(value: string) {
  edit((save) => {
    save.name = value;
    if (save._bundle?.mainSave) save._bundle.mainSave.name = value;
  });
}

export function markSaved() {
  savedRevision.set(get(revision));
}

export function integrity(): IntegrityReport | null {
  const save = get(saveData);
  return save && checkIntegrity(save);
}

export function resetSaveState(options: ResetOptions): ResetResult | null {
  return edit((save) => resetRunningState(save, options));
}

/** Works on a copy, so a result that fails its own check changes nothing */
export function simplifyTrack(): (SimplifyResult & { problems: string[] }) | null {
  const save = get(saveData);
  if (!save) return null;
  const copy = { data: structuredClone(save.data) };
  const result = simplifyTracks(copy);
  if (!result.ok) return { ...result, problems: [] };
  const problems = checkTracks(copy);
  if (problems.length) {
    const error = 'The result failed its own check; nothing was changed.';
    return { ...result, ok: false, error, problems };
  }
  edit((s) => (s.data = copy.data));
  return { ...result, problems };
}

const SIDECAR_FILTER = { name: 'Route sidecar', extensions: ['json'] };

/** Take the routes out of the save and keep them in a file of their own */
export async function removeRoutesToFile(): Promise<{ routes: number; path: string } | null> {
  const save = get(saveData);
  if (!save) return null;
  const routes = save.data.routes?.length ?? 0;
  if (!routes) throw new Error('This save has no routes to remove');
  const path = await saveDialog({
    defaultPath: `${baseName()}.routes.json`,
    filters: [SIDECAR_FILTER],
  });
  if (!path) return null;
  // Write the file first: if that fails, the save still has its routes
  const copy = { ...save, data: structuredClone(save.data), _bundle: undefined };
  const sidecar = removeRoutes(copy);
  sidecar.routeThumbnail = save._bundle?.mainSave?.routeThumbnail;
  await writeFile(path, new TextEncoder().encode(JSON.stringify(sidecar)));
  edit((s) => (s.data = copy.data));
  return { routes, path };
}

/** A sidecar that could not be restored cleanly, kept for RESTORE ANYWAY */
export const sidecarWithProblems = writable<RouteSidecar | null>(null);

async function pickFile(filter: { name: string; extensions: string[] }) {
  const path = await openDialog({ multiple: false, filters: [filter] });
  if (!path) return null;
  return { name: nameOf(path), text: new TextDecoder().decode(await readFile(path)) };
}

export async function restoreRoutesFromFile(): Promise<RestoreResult | null> {
  if (!get(saveData)) return null;
  const file = await pickFile(SIDECAR_FILTER);
  const save = get(saveData);
  if (!file || !save) return null;
  const sidecar: RouteSidecar = JSON.parse(file.text);
  const result = restoreRoutes(save, sidecar);
  if (result.applied) edit(() => {});
  sidecarWithProblems.set(result.applied ? null : sidecar);
  return result;
}

export function restoreRoutesAnyway(): RestoreResult | null {
  const sidecar = get(sidecarWithProblems);
  if (!sidecar) return null;
  sidecarWithProblems.set(null);
  return edit((save) => restoreRoutes(save, sidecar, { force: true }));
}

/** Read an edited CSV; nothing changes until `applyCSV` */
export async function openEditedCSV(): Promise<{ file: string; result: CsvImport } | null> {
  const file = await pickFile({ name: 'CSV', extensions: ['csv', 'txt'] });
  const save = get(saveData);
  return file && save && { file: file.name, result: readEditableCSV(save, file.text) };
}

export function applyCSV(csv: CsvImport): number {
  return edit(() => csv.apply()) ?? 0;
}

/**
 * Convert the loaded 2D save to a 3D World save on one of the game's built-in
 * cities. Saving afterwards asks for a new file, so the 2D save stays as it is.
 */
export async function convertSaveTo3D(
  city: string,
  onProgress: (message: string) => void
): Promise<(ConversionReport & { trainsRemoved: number }) | null> {
  const save = get(saveData);
  if (!save) return null;
  const startRevision = get(revision);

  const copy: MetroSaveData = { ...save, data: structuredClone(save.data), _bundle: undefined };
  const { trainsRemoved } = resetRunningState(copy, { resetTime: false });
  const keys = tilesNeeded(copy.data);
  const tiles = await downloadTiles(keys, (done, bytes) =>
    onProgress(`Downloading terrain: ${done} of ${keys.length} (${(bytes / 1e6).toFixed(0)} MB)`)
  );
  const report = await convertTo3DWorld(
    copy.data,
    makeGround((key) => tiles.get(key)),
    (step, fraction) => onProgress(step + (fraction ? `: ${Math.round(fraction * 100)}%` : '...'))
  );
  if (get(saveData) !== save || get(revision) !== startRevision) {
    throw new Error('the save was changed in the meantime');
  }

  edit((s) => {
    s.data = copy.data;
    s.name = `${s.name.slice(0, 61)}_3d`;
    s.cityCode = city;
    // The autosaves are still 2D
    s._autosaveIndex = [];
    if (s._bundle) s._bundle.autosaves = [];
    const mainSave = s._bundle?.mainSave;
    if (mainSave) {
      mainSave.name = s.name;
      mainSave.cityUid = city;
      mainSave.id = crypto.randomUUID();
    }
  });
  const newName = `${baseName()}_3d.metro`;
  fileName.set(newName);
  filePath.set(newName); // a bare name: saving asks where to put it
  fileFormat.set('metro');
  return { ...report, trainsRemoved };
}

// Export the loaded save to a GIS / spreadsheet format
const EXPORT_EXT: Record<ExportFormat, string> = {
  geojson: 'geojson',
  kml: 'kml',
  kmz: 'kmz',
  'csv-stations': 'stations.csv',
  'csv-routes': 'routes.csv',
  'csv-tracks': 'tracks.csv',
  'csv-edit': 'editable.csv',
  'csv-all': 'all-data.csv',
};

export async function exportTo(format: ExportFormat): Promise<boolean> {
  const data = get(saveData);
  if (!data) return false;

  const outPath = await saveDialog({
    defaultPath: `${baseName()}.${EXPORT_EXT[format]}`,
    filters: [
      { name: format.toUpperCase(), extensions: [EXPORT_EXT[format].split('.').pop() as string] },
    ],
  });
  if (!outPath) return false; // cancelled

  const result = exportSave(data, format);
  const bytes = typeof result === 'string' ? new TextEncoder().encode(result) : result;
  await writeFile(outPath, bytes);
  return true;
}

export function resetSave() {
  saveData.set(null);
  filePath.set(null);
  fileName.set(null);
  fileFormat.set(null);
  sidecarWithProblems.set(null);
  revision.set(0);
  savedRevision.set(0);
}

// Getter functions for QuickEditPanel
let currentSaveData: MetroSaveData | null = null;
saveData.subscribe((v) => (currentSaveData = v));

export function getMoney(): number {
  return currentSaveData?.data.money ?? 0;
}

export function getElapsedTime(): number {
  return currentSaveData?.data.elapsedSeconds ?? 0;
}

export function getTrainCount(): number {
  return currentSaveData?.data.ownedTrainCount ?? 0;
}

export function getSaveName(): string {
  return currentSaveData?.name ?? '';
}

// Save to file function
export const isSaving = writable(false);

/** Files dropped onto the window only come with a name, not a place to save to */
const isFullPath = (path: string) => /^(\/|\\\\|[A-Za-z]:[\\/])/.test(path);

export async function saveToFile(): Promise<boolean> {
  const path = get(filePath);
  if (!path || !isFullPath(path)) return saveFileAs();
  try {
    await copyFile(path, path + '.backup');
  } catch {
    // Backup may fail if file doesn't exist yet, that's ok
  }
  return writeSave(path);
}

export async function saveFileAs(): Promise<boolean> {
  if (!get(saveData)) return false;
  const path = await saveDialog({
    defaultPath: `${baseName()}.${get(fileFormat) || 'metro'}`,
    filters: [
      { name: 'Metro Save', extensions: ['metro'] },
      { name: 'JSON Save', extensions: ['json'] },
    ],
  });
  return path ? writeSave(path) : false; // no path: user cancelled
}

async function writeSave(path: string): Promise<boolean> {
  const data = get(saveData);
  if (!data) return false;
  isSaving.set(true);
  try {
    // Determine format from path extension
    const fileData = /\.json$/i.test(path)
      ? new TextEncoder().encode(serializeJsonSave(data))
      : new Uint8Array(serializeMetroSave(data));
    await writeFile(path, fileData);
    filePath.set(path);
    fileName.set(nameOf(path));
    markSaved();
    return true;
  } catch (err) {
    console.error('Failed to save:', err);
    throw err;
  } finally {
    isSaving.set(false);
  }
}
