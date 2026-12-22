/** 2D to 3D World conversion, on made-up hills. Run: bun test */

import { expect, test } from 'bun:test';

import { convertTo3DWorld, tilesNeeded, type Ground } from '../core/src/index.ts';

const LAT = 40.7;
const LNG = -74;
const PER_LNG = Math.cos((LAT * Math.PI) / 180) * 111195;

/** Straight track going east (or north), between two distances in metres */
function track(id: string, from: number, to: number, height: number, end = height, north = false) {
  const point = (m: number) =>
    north ? [LNG + 1000 / PER_LNG, LAT + (m - 500) / 111195] : [LNG + m / PER_LNG, LAT];
  return {
    id,
    coords: [point(from), point(to)],
    length: to - from,
    startElevation: height,
    endElevation: end,
    trackType: 'heavy-metro',
  };
}

/** 100 m above sea level, with a hill of the given height in the middle */
const hill = (height: number): Ground => ({
  missing: 0,
  heightAt: (lng) => 100 + height * Math.exp(-((((lng - LNG) * PER_LNG - 1000) / 300) ** 2)),
});

test('on flat ground everything keeps its height above the street', async () => {
  const data: any = {
    tracks: [track('viaduct', 0, 1000, 10), track('tunnel', 2000, 3000, -15)],
    lastElevation: 10,
  };
  const report = await convertTo3DWorld(data, hill(0));
  expect(data.tracks[0].startElevation).toBeCloseTo(110, 1);
  expect(data.tracks[1].endElevation).toBeCloseTo(85, 1);
  expect(data.tracks[0].elevationProfile).toBeUndefined();
  expect(data).toMatchObject({ worldMode: '3d', worldTerrain: { source: 'mapterhorn', zoom: 12 } });
  expect(report).toMatchObject({ steep: [], tunnelOut: [], viaductDown: [], closeCrossings: [] });
  await expect(convertTo3DWorld(data, hill(0))).rejects.toThrow('already');
});

test('hills: joints hold, grades stay legal and platforms stay level', async () => {
  const data: any = {
    tracks: [track('a', 0, 800, 0), track('platform', 800, 1000, 0), track('b', 1000, 2000, 0)],
    stations: [{ id: 's', trackIds: ['platform'] }],
  };
  await convertTo3DWorld(data, hill(60));
  const [a, platform, b] = data.tracks;
  expect(a.endElevation).toBe(platform.startElevation);
  expect(platform.endElevation).toBe(b.startElevation);
  expect(platform.startElevation).toBe(platform.endElevation);
  for (const t of [a, b]) {
    const profile = t.elevationProfile;
    for (let i = 1; i < profile.length; i++) {
      const run = (profile[i].position - profile[i - 1].position) * t.length;
      expect((Math.abs(profile[i].height - profile[i - 1].height) / run) * 100).toBeLessThan(5.6);
    }
  }
});

test('tracks that cross keep their order and clearance', async () => {
  const data: any = { tracks: [track('low', 0, 2000, 0), track('high', 0, 1000, 5, 5, true)] };
  const report = await convertTo3DWorld(data, hill(80));
  expect(report.crossings).toBe(1);
  expect(report.closeCrossings).toEqual([]);
});

test('terrain tiles cover the track', () => {
  const keys = tilesNeeded({ tracks: [track('a', 0, 20000, 0)] });
  expect(keys).toContain('1206/1540');
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys.length).toBeGreaterThan(2);
});
