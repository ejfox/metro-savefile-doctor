import type { MetroSaveData } from '../types.js';
import { setElapsedTime, syncStats } from './stats.js';

export interface RemoveTrainsResult {
  trainsRemoved: number;
  occupationsCleared: number;
  reservationsCleared: number;
}

export interface ResetOptions {
  removeTrains?: boolean;
  resetTime?: boolean;
  clearTrackEditSession?: boolean;
}

export interface ResetResult extends RemoveTrainsResult {
  gameTimeBefore: number;
  playTimeBefore: number;
  timeReset: boolean;
  trackEditSessionCleared: boolean;
}

/**
 * Remove every running train and release the signals they held. The owned
 * fleet and the route schedules are kept, so the game puts trains back out.
 */
export function removeTrains(save: MetroSaveData): RemoveTrainsResult {
  const { data } = save;
  const trains = Array.isArray(data.trains) ? data.trains : [];
  const ids = new Set(trains.map((train) => train.id));

  const heldByRemovedTrain = (holder: any): boolean => {
    if (!holder) return false;
    if (typeof holder === 'string') return ids.has(holder);
    if (typeof holder !== 'object') return false;
    if (typeof holder.trainId === 'string') return ids.has(holder.trainId);
    if (typeof holder.id === 'string' && ids.has(holder.id)) return true;
    const text = JSON.stringify(holder);
    for (const id of ids) if (text.includes(id)) return true;
    return false;
  };

  let occupationsCleared = 0;
  let reservationsCleared = 0;
  if (ids.size && Array.isArray(data.signals)) {
    for (const signal of data.signals) {
      const status = signal?.status;
      if (!status) continue;
      if (Array.isArray(status.occupations)) {
        const before = status.occupations.length;
        status.occupations = status.occupations.filter((o: any) => !heldByRemovedTrain(o));
        occupationsCleared += before - status.occupations.length;
      }
      if (heldByRemovedTrain(status.reservedBy)) {
        status.reservedBy = null;
        reservationsCleared++;
      }
    }
  }

  data.trains = [];
  syncStats(save);
  return { trainsRemoved: trains.length, occupationsCleared, reservationsCleared };
}

/** Take a save back to a clean start without touching what was built. */
export function resetRunningState(save: MetroSaveData, options: ResetOptions = {}): ResetResult {
  const { removeTrains: trains = true, resetTime = true, clearTrackEditSession = true } = options;
  const { data } = save;
  const result: ResetResult = {
    trainsRemoved: 0,
    occupationsCleared: 0,
    reservationsCleared: 0,
    gameTimeBefore: typeof data.elapsedSeconds === 'number' ? data.elapsedSeconds : 0,
    playTimeBefore: typeof data.playTimeSeconds === 'number' ? data.playTimeSeconds : 0,
    timeReset: false,
    trackEditSessionCleared: false,
  };

  if (trains) Object.assign(result, removeTrains(save));

  if (resetTime) {
    setElapsedTime(save, 0);
    if ('playTimeSeconds' in data) data.playTimeSeconds = 0;
    for (const key of ['financialHistory', 'routeFinancials', 'reliabilityHistory']) {
      const history = data[key];
      if (history && typeof history === 'object' && 'lastHourTimestamp' in history) {
        history.lastHourTimestamp = 0;
      }
    }
    result.timeReset = true;
  }

  // The "Track edit mode: service paused" popup
  if (clearTrackEditSession && data.trackEditSession) {
    const { previousPauseState } = data.trackEditSession;
    if (data.timeConfig && typeof previousPauseState === 'boolean') {
      data.timeConfig.paused = previousPauseState;
    }
    data.trackEditSession = null;
    result.trackEditSessionCleared = true;
  }

  syncStats(save);
  return result;
}
