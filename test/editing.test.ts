/** Editing tools: reset, routes, editable CSV, simplify. Run: bun test */

import { expect, test } from 'bun:test';

import {
  checkIntegrity,
  checkTracks,
  parseMetroBuffer,
  readEditableCSV,
  removeRoutes,
  resetRunningState,
  restoreRoutes,
  serializeMetroSave,
  simplifyTracks,
  toEditableCSV,
  type MetroSaveData,
} from '../core/src/index.ts';

const STEP = 0.001; // about 100 m

function track(id: string, from: number, to: number) {
  const coords = [];
  for (let i = 0; i <= 10; i++) coords.push([from + ((to - from) * i) / 10, 0]);
  return {
    id,
    coords,
    length: Math.abs(to - from) * 111195.08,
    startElevation: 0,
    endElevation: 0,
    trackType: 'heavy-metro',
    buildType: 'constructed',
    displayType: 'constructed',
    curveGeometry: { startCurvature: 0, endCurvature: 0, length: Math.abs(to - from) * 111195.08 },
  };
}

function group(id: string, trackId: string, from: number, to: number) {
  return {
    id,
    trackIds: [trackId],
    lanes: ['forward'],
    trackType: 'heavy-metro',
    trackLanesType: 'single',
    centerLine: [
      [from, 0],
      [to, 0],
    ],
  };
}

/** Platform A, three pieces of running track, platform B, and one line with one train */
function makeSave(): MetroSaveData {
  const names = ['platformA', 't1', 't2', 't3', 'platformB'];
  const tracks = names.map((id, i) => track(id, i * STEP, (i + 1) * STEP));
  const data: any = {
    money: 681812345678,
    elapsedSeconds: 5000,
    playTimeSeconds: 900,
    ownedTrainCount: 5,
    timeConfig: { elapsedSeconds: 5000, paused: true },
    trackEditSession: { previousPauseState: true },
    tracks,
    trackGroups: names.map((id, i) => group(`g-${id}`, id, i * STEP, (i + 1) * STEP)),
    stations: [
      { id: 'a', name: '東京', routeIds: ['r'], trackIds: ['platformA'], coords: [0, 0] },
      { id: 'b', name: 'B, "east"', routeIds: ['r'], trackIds: ['platformB'], coords: [0.005, 0] },
    ],
    stNodes: [
      { id: 'na', trackIds: ['platformA'] },
      { id: 'nb', trackIds: ['platformB'] },
    ],
    routes: [
      {
        id: 'r',
        bullet: 'R',
        fullName: 'Red Line',
        color: '#ff0000',
        trainType: 'heavy-metro',
        carsPerTrain: 6,
        trainSchedule: { highDemand: 4 },
        stNodes: [
          { id: 'na', trackIds: ['platformA'] },
          { id: 'nb', trackIds: ['platformB'] },
        ],
        stCombos: [
          {
            path: names.map((id, i) => ({
              trackId: id,
              length: tracks[i].length,
              reversed: false,
              signals: id === 't2' ? [{ signalId: 's', areaCovered: 'all' }] : [],
            })),
          },
        ],
      },
    ],
    signals: [
      {
        id: 's',
        signalTracks: ['t1', 't2', 't3'].map((trackId) => ({ trackId, areaCovered: 'all' })),
        status: { occupations: [{ trainId: 'train' }], reservedBy: { trainId: 'train' } },
      },
    ],
    trains: [{ id: 'train', routeId: 'r' }],
    fareGroups: [
      {
        id: 'f',
        name: 'Metro',
        fareSystem: 'flat',
        flatFare: 2.5,
        routeIds: ['r'],
        routeFares: { r: 1 },
      },
    ],
    ownedCarsByType: { 'heavy-metro': 30 },
  };
  const mainSave = {
    id: 'x',
    name: 'Test',
    cityCode: 'NYC',
    metadata: { stations: 2, routes: 1, trains: 1, money: 1, elapsedSeconds: 5000 },
    data,
  };
  return {
    name: 'Test',
    cityCode: 'NYC',
    timestamp: 1,
    gameSessionId: 'g',
    stats: { stations: 2, routes: 1, trains: 1, money: 1, elapsedSeconds: 5000 },
    data,
    _bundle: { mainSave, autosaves: [] },
    _isBundle: true,
  };
}

test('reset removes trains and sets every copy of the clock', () => {
  const save = makeSave();
  const result = resetRunningState(save);
  expect(result).toMatchObject({ trainsRemoved: 1, occupationsCleared: 1, reservationsCleared: 1 });
  expect(save.data.trains).toEqual([]);
  expect(save.data.timeConfig).toEqual({ elapsedSeconds: 0, paused: true });
  expect(save.data.playTimeSeconds).toBe(0);
  expect(save.data.trackEditSession).toBeNull();
  expect(save._bundle.mainSave.metadata).toMatchObject({ trains: 0, elapsedSeconds: 0, routes: 1 });
  expect(checkIntegrity(save).signalsHeldByMissingTrains).toBe(0);
});

test('written saves carry the new summary where the load screen reads it', () => {
  const save = makeSave();
  save.data.money = 42;
  const again = parseMetroBuffer(serializeMetroSave(save));
  expect(again.stats.money).toBe(42);
  expect(again._bundle.mainSave.metadata.money).toBe(42);
});

test('routes can be removed and put back', () => {
  const save = makeSave();
  const before = structuredClone(save.data);
  const sidecar = JSON.parse(JSON.stringify(removeRoutes(save)));
  expect(save.data.routes).toEqual([]);
  expect(save.data.stations![0].routeIds).toEqual([]);
  const result = restoreRoutes(save, sidecar);
  expect(result).toMatchObject({ applied: true, problems: [], repaired: [] });
  expect(save.data.routes).toEqual(before.routes);
  expect(save.data.stations).toEqual(before.stations);
  expect(save.data.fareGroups).toEqual(before.fareGroups);
});

test('restore follows split track, and changes nothing when track is missing', () => {
  const save = makeSave();
  const sidecar = removeRoutes(save);
  const middle = 1.5 * STEP;
  const tracks = save.data.tracks as any[];
  tracks.splice(1, 1, track('t1@@1', STEP, middle), track('t1@@2', middle, 2 * STEP));
  const missing = structuredClone(save);
  missing.data.tracks = missing.data.tracks!.filter((t) => t.id !== 't3');

  expect(restoreRoutes(save, sidecar).applied).toBe(true);
  expect(save.data.routes![0].stCombos![0].path!.map((step) => step.trackId)).toEqual([
    'platformA',
    't1@@1',
    't1@@2',
    't2',
    't3',
    'platformB',
  ]);
  expect(checkIntegrity(save)).toMatchObject({ missingTracks: 0, pathGaps: 0 });

  const failed = restoreRoutes(missing, sidecar);
  expect(failed.applied).toBe(false);
  expect(failed.problems[0].messages).toEqual(['missing track t3']);
  expect(missing.data.routes).toEqual([]);
});

test('an untouched editable CSV has no changes, even after a spreadsheet has been at it', () => {
  const save = makeSave();
  const csv = toEditableCSV(save);
  expect(readEditableCSV(save, csv)).toMatchObject({ changes: [], errors: [], warnings: [] });
  const mangled = csv.replace('681812345678', '6.81812E+11').replace(/\r\n/g, ',,,\n');
  expect(readEditableCSV(save, mangled)).toMatchObject({ changes: [], errors: [] });
});

test('editable CSV applies good values and refuses bad ones', () => {
  const save = makeSave();
  const csv = toEditableCSV(save);
  const good = readEditableCSV(save, csv.replace('Red Line', 'Rouge').replace(',2.5,', ',3.75,'));
  expect(good.changes.map((c) => [c.column, c.from, c.to])).toEqual([
    ['fullName', 'Red Line', 'Rouge'],
    ['flatFare', 2.5, 3.75],
  ]);
  expect(good.apply()).toBe(2);
  expect(save.data.routes![0].fullName).toBe('Rouge');
  expect(save.data.fareGroups[0].flatFare).toBe(3.75);

  const bad = readEditableCSV(save, csv.replace('#ff0000', 'red'));
  expect(bad.errors[0]).toContain('must be a colour');
  expect(() => bad.apply()).toThrow();
});

test('simplify joins running track, and moves paths and signals onto it', () => {
  const save = makeSave();
  save.data.trackEditSession = null;
  const total = save.data.tracks!.slice(1, 4).reduce((sum, t) => sum + t.length, 0);
  const result = simplifyTracks(save);
  expect(result).toMatchObject({ ok: true, tracksBefore: 5, tracksAfter: 3, groupsCombined: 2 });
  expect(checkTracks(save)).toEqual([]);

  const path = save.data.routes![0].stCombos![0].path as any[];
  expect(path.map((step) => step.trackId)).toEqual(['platformA', 't1', 'platformB']);
  expect(path[1].length).toBeCloseTo(total, 1);
  expect(path[1].signals[0].areaCovered.start).toBeCloseTo(total / 3, 1);
  expect(save.data.signals[0].signalTracks).toEqual([{ trackId: 't1', areaCovered: 'all' }]);
  // Platforms keep every point
  expect(save.data.tracks!.find((t) => t.id === 'platformA')!.coords).toHaveLength(11);
});

test('simplify leaves a save alone while a track edit is open', () => {
  const save = makeSave();
  expect(simplifyTracks(save).ok).toBe(false);
  expect(save.data.tracks).toHaveLength(5);
});
