import type { MetroSaveData, SaveStats } from '../types.js';

/** The figures the game's load screen shows, counted from the save itself. */
export function computeStats(data: any): SaveStats {
  const count = (list: unknown) => (Array.isArray(list) ? list.length : 0);
  const number = (value: unknown) => (typeof value === 'number' ? value : 0);
  return {
    stations: count(data?.stations),
    routes: count(data?.routes),
    trains: count(data?.trains),
    money: number(data?.money),
    elapsedSeconds: number(data?.elapsedSeconds),
  };
}

/**
 * Bring every copy of the summary up to date after an edit. Current saves keep
 * a second copy in `mainSave.metadata`, which the load screen reads.
 */
export function syncStats(save: MetroSaveData): void {
  const stats = computeStats(save.data);
  const metadata = save._bundle?.mainSave?.metadata;
  if (metadata && typeof metadata === 'object') Object.assign(metadata, stats);
  save.stats = { ...save.stats, ...stats };
}

/** The save stores the clock in more than one place; set all of them. */
export function setElapsedTime(save: MetroSaveData, seconds: number): void {
  save.data.elapsedSeconds = seconds;
  const { timeConfig } = save.data;
  if (timeConfig && typeof timeConfig === 'object') timeConfig.elapsedSeconds = seconds;
  syncStats(save);
}
