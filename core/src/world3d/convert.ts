/**
 * 2D to 3D World conversion.
 *
 * In a 2D save a track's height is measured from the street. In a 3D World save
 * it is metres above sea level, so every track has to be fitted to the ground.
 *
 * Every track gets a knot about every 50 m, and all knots are solved together.
 * Each stays as close as it can to "ground + 2D height" while
 *   - no track is steeper than its type allows
 *   - platforms keep the slope they had (normally level)
 *   - tunnels stay below the street and viaducts above it
 *   - tracks that cross keep their order and clearance
 */

import { distance, type LngLat } from '../geo.js';
import { WORLD_TERRAIN, type Ground } from './ground.js';
import { HeightSolver, pause } from './solver.js';

/** 2D heights at which the game draws track as underground or on a viaduct */
const TUNNEL = -4;
const VIADUCT = 5;
const MARGIN = 0.5;
const KNOT_SPACING = 50;
const SAMPLE_SPACING = 10;

/** Steepest grade (%) of the game's own track types */
const MAX_GRADE: Record<string, number> = {
  'heavy-metro': 5.5,
  'light-metro': 5.5,
  'light-rail': 7,
  tram: 7,
  'commuter-rail': 3.5,
  'commuter-rail-diesel': 3.5,
};
/** Other types come from mods: use this, or what the save already has */
const DEFAULT_MAX_GRADE = 3.5;

/** How much a rule may give way, from firm to soft */
const GIVE = { grade: 1e-6, limit: 0.0004, crossing: 0.001 };

export interface ConversionReport {
  tracks: number;
  crossings: number;
  /** Heights that were needed where there is no terrain */
  missingGround: number;
  km: { tunnel: number; viaduct: number };
  /** Places to check, with how many metres of track are affected */
  tunnelOut: { at: LngLat; m: number }[];
  viaductDown: { at: LngLat; m: number }[];
  steep: { at: LngLat; grade: number; limit: number }[];
  closeCrossings: { at: LngLat; was: number; now: number }[];
  /** Track that had to leave its 2D height by over 20 m to get through hills */
  moved: { at: LngLat; m: number }[];
}

/** A track sampled every 10 m: distance along it, and the ground there */
interface Profile {
  s: number[];
  ground: Float64Array;
  length: number;
}
interface Knots {
  ids: number[];
  s: number[];
}
interface Crossing {
  a: number;
  sa: number;
  b: number;
  sb: number;
  /** 2D height of a minus b */
  difference: number;
}

const last = <T>(list: ArrayLike<T>): T => list[list.length - 1];
const round2 = (value: number) => Math.round(value * 100) / 100;
const sameHeight = (a: number, b: number) => Math.abs(a - b) < 0.5;

/** The segment of `s` that contains `at`: its index, and how far along it is */
function locate(s: number[], at: number): [number, number] {
  let k = 0;
  while (k < s.length - 2 && at > s[k + 1]) k++;
  return [k, (at - s[k]) / (s[k + 1] - s[k] || 1)];
}

/** Length of the game's own smoothing window at a given 2D height */
function smoothingWindow(height: number): number {
  if (height <= -10) return 300;
  if (height < -1) return 60;
  return height < 5 ? 0 : 250;
}

/** Moving average over `window` metres */
function smooth(values: Float64Array, s: number[], window: number): Float64Array {
  if (!window) return values;
  const half = window / 2;
  const out = new Float64Array(values.length);
  let from = 0;
  let to = 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    while (to < values.length && s[to] <= s[i] + half) sum += values[to++];
    while (s[from] < s[i] - half) sum -= values[from++];
    out[i] = sum / (to - from);
  }
  return out;
}

/** The highest a tunnel may rise, and the lowest a viaduct may sink, from the ground */
const tunnelLimit = (h: number) => Math.max(h, Math.min(h / 2, TUNNEL - MARGIN)) - 0.05;
const viaductLimit = (h: number) => Math.min(h, Math.max(h / 2, VIADUCT + MARGIN)) + 0.05;

function sampleGround(coords: LngLat[], ground: Ground): Profile {
  const points: LngLat[] = [coords[0]];
  const s = [0];
  for (let q = 1; q < coords.length; q++) {
    const from = coords[q - 1];
    const to = coords[q];
    const length = distance(from, to);
    const steps = Math.max(1, Math.ceil(length / SAMPLE_SPACING));
    const s0 = last(s);
    for (let k = 1; k <= steps; k++) {
      points.push([
        from[0] + ((to[0] - from[0]) * k) / steps,
        from[1] + ((to[1] - from[1]) * k) / steps,
      ]);
      s.push(s0 + (length * k) / steps);
    }
  }
  return {
    s,
    ground: Float64Array.from(points, (p) => ground.heightAt(p[0], p[1])),
    length: last(s) || 0.01,
  };
}

/** Every place where two tracks cross on the map */
function findCrossings(tracks: any[], profiles: Profile[]): Crossing[] {
  const CELL = 60;
  const KEY = 2097152;
  const out: Crossing[] = [];
  if (!tracks.length) return out;
  const perLng = Math.cos((tracks[0].coords[0][1] * Math.PI) / 180) * 111320;
  const perLat = 110574;

  type Segment = {
    track: number;
    x: number;
    y: number;
    dx: number;
    dy: number;
    s: number;
    length: number;
  };
  const cells = new Map<number, Segment[]>();
  tracks.forEach((track, index) => {
    let s = 0;
    for (let q = 1; q < track.coords.length; q++) {
      const a: LngLat = track.coords[q - 1];
      const b: LngLat = track.coords[q];
      const x = a[0] * perLng;
      const y = a[1] * perLat;
      const x1 = b[0] * perLng;
      const y1 = b[1] * perLat;
      const length = distance(a, b);
      const segment = { track: index, x, y, dx: x1 - x, dy: y1 - y, s, length };
      s += length;
      for (
        let i = Math.floor(Math.min(x, x1) / CELL);
        i <= Math.floor(Math.max(x, x1) / CELL);
        i++
      ) {
        for (
          let j = Math.floor(Math.min(y, y1) / CELL);
          j <= Math.floor(Math.max(y, y1) / CELL);
          j++
        ) {
          const cell = cells.get(i * KEY + j);
          if (cell) cell.push(segment);
          else cells.set(i * KEY + j, [segment]);
        }
      }
    }
  });

  const height2D = (index: number, s: number) => {
    const { startElevation, endElevation } = tracks[index];
    return startElevation + ((endElevation - startElevation) * s) / profiles[index].length;
  };
  const atEnd = (index: number, s: number) => Math.min(s, profiles[index].length - s) < 0.1;

  for (const [key, cell] of cells) {
    for (let i = 0; i < cell.length; i++) {
      for (let j = i + 1; j < cell.length; j++) {
        const a = cell[i];
        const b = cell[j];
        if (a.track === b.track) continue;
        const cross = a.dx * b.dy - a.dy * b.dx;
        if (Math.abs(cross) < 1e-9) continue;
        const wx = b.x - a.x;
        const wy = b.y - a.y;
        const t = (wx * b.dy - wy * b.dx) / cross;
        const u = (wx * a.dy - wy * a.dx) / cross;
        if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
        // Long segments share several cells; count the crossing only in its own
        const x = a.x + t * a.dx;
        const y = a.y + t * a.dy;
        if (Math.floor(x / CELL) * KEY + Math.floor(y / CELL) !== key) continue;
        const sa = a.s + t * a.length;
        const sb = b.s + u * b.length;
        if (atEnd(a.track, sa) && atEnd(b.track, sb)) continue; // a joint, not a crossing
        out.push({
          a: a.track,
          sa,
          b: b.track,
          sb,
          difference: height2D(a.track, sa) - height2D(b.track, sb),
        });
      }
    }
  }
  return out;
}

/** Indexes of the knots needed to stay within `tolerance` metres of all of them */
function simplifyKnots(s: number[], z: number[], tolerance: number): number[] {
  const keep = [0, s.length - 1];
  const todo: [number, number][] = [[0, s.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop()!;
    let furthest = -1;
    let most = tolerance;
    for (let i = a + 1; i < b; i++) {
      const straight = z[a] + ((z[b] - z[a]) * (s[i] - s[a])) / (s[b] - s[a] || 1);
      const d = Math.abs(z[i] - straight);
      if (d > most) {
        most = d;
        furthest = i;
      }
    }
    if (furthest > 0) {
      keep.push(furthest);
      todo.push([a, furthest], [furthest, b]);
    }
  }
  return keep.sort((a, b) => a - b);
}

/**
 * Convert a save's data in place. Running trains should be removed first: their
 * positions are not converted.
 */
export async function convertTo3DWorld(
  data: any,
  ground: Ground,
  onProgress: (step: string, fraction: number) => void = () => {}
): Promise<ConversionReport> {
  if (data.worldMode === '3d') throw new Error('This save is already a 3D World save.');
  const tracks: any[] = data.tracks ?? [];
  const solver = new HeightSolver();
  onProgress('Reading the ground', 0);

  // Steepest grade per track type
  const gradeLimits = new Map<string, number>();
  for (const track of tracks) {
    const type = track.trackType ?? '';
    const rise = Math.abs(track.endElevation - track.startElevation);
    const grade = track.length > 20 ? (rise / track.length) * 100 : 0;
    const known = gradeLimits.get(type) ?? MAX_GRADE[type] ?? DEFAULT_MAX_GRADE;
    gradeLimits.set(type, Math.max(known, Math.min(grade, 8)));
  }
  const gradeLimit = (track: any) => gradeLimits.get(track.trackType ?? '')!;

  // Track ends: the same place at the same 2D height is one joint
  const joints = new Map<string, { id: number; height: number }[]>();
  const jointAt = (point: LngLat, height: number): number => {
    const key = `${point[0].toFixed(6)},${point[1].toFixed(6)}`;
    if (!joints.has(key)) joints.set(key, []);
    const here = joints.get(key)!;
    const known = here.find((joint) => sameHeight(joint.height, height));
    if (known) return known.id;
    const id = solver.add();
    here.push({ id, height });
    return id;
  };
  const ends: [number, number][] = tracks.map((track) => [
    jointAt(track.coords[0], track.startElevation),
    jointAt(last<LngLat>(track.coords), track.endElevation),
  ]);

  // A station's platforms move as one piece
  const indexOf = new Map<string, number>(tracks.map((track, i) => [track.id, i]));
  const isPlatform = new Uint8Array(tracks.length);
  for (const station of data.stations ?? []) {
    let anchor: { id: number; height: number } | null = null;
    for (const trackId of station.trackIds ?? []) {
      const i = indexOf.get(trackId);
      if (i === undefined) continue;
      isPlatform[i] = 1;
      const heights = [tracks[i].startElevation, tracks[i].endElevation];
      ends[i].forEach((id, end) => {
        if (anchor) solver.tie(anchor.id, id, heights[end] - anchor.height);
        else anchor = { id, height: heights[end] };
      });
    }
  }

  // The lanes of one group stay side by side at one height
  for (const group of data.trackGroups ?? []) {
    const lanes: number[] = (group.trackIds ?? [])
      .map((id: string) => indexOf.get(id))
      .filter((i: number | undefined) => i !== undefined);
    if (lanes.length < 2 || lanes.length > 4) continue;
    const a = lanes[0];
    for (const b of lanes.slice(1)) {
      if (tracks[a].length < 30 || tracks[b].length < 30) continue;
      const pointsOf = (i: number): LngLat[] => [tracks[i].coords[0], last(tracks[i].coords)];
      const heightsOf = (i: number) => [tracks[i].startElevation, tracks[i].endElevation];
      const [a0, a1] = pointsOf(a);
      const [b0, b1] = pointsOf(b);
      const sameWay = distance(a0, b0) + distance(a1, b1) <= distance(a0, b1) + distance(a1, b0);
      for (const endA of [0, 1]) {
        const endB = sameWay ? endA : 1 - endA;
        const ha = heightsOf(a)[endA];
        const hb = heightsOf(b)[endB];
        if (distance(pointsOf(a)[endA], pointsOf(b)[endB]) < 15 && sameHeight(ha, hb)) {
          solver.tie(ends[a][endA], ends[b][endB], hb - ha);
        }
      }
    }
  }

  // Knots along every track, and where each wants to be
  const knots: Knots[] = [];
  const profiles: Profile[] = [];
  for (let i = 0; i < tracks.length; i++) {
    if (i % 2000 === 0) {
      onProgress('Reading the ground', i / tracks.length);
      await pause();
    }
    const track = tracks[i];
    const profile = sampleGround(track.coords, ground);
    const { s, ground: heights, length } = profile;
    const h0 = track.startElevation;
    const h1 = track.endElevation;
    const height2D = (at: number) => h0 + ((h1 - h0) * at) / length;
    profiles.push(profile);

    const parts = isPlatform[i] ? 1 : Math.max(1, Math.round(length / KNOT_SPACING));
    const ids = [ends[i][0]];
    const at = [0];
    for (let k = 1; k < parts; k++) {
      ids.push(solver.add());
      at.push((length * k) / parts);
    }
    ids.push(ends[i][1]);
    at.push(length);
    knots.push({ ids, s: at });

    if (isPlatform[i]) {
      const mean = heights.reduce((a, b) => a + b, 0) / heights.length;
      solver.want(ids[0], mean + h0, 5);
      solver.want(ids[1], mean + h1, 5);
      for (let p = 0; p < s.length; p++) {
        const h = h0 + (h1 - h0) * (s[p] / length);
        if (h <= TUNNEL) solver.keepBelow(ids[0], heights[p] + tunnelLimit(h) - (h - h0));
        else if (h >= VIADUCT) solver.keepAbove(ids[0], heights[p] + viaductLimit(h) - (h - h0));
      }
      continue;
    }

    const goal = smooth(heights, s, smoothingWindow((h0 + h1) / 2));
    const partWeight = Math.min(1, length / parts / KNOT_SPACING + 0.05);
    let q = 0;
    for (let k = 0; k <= parts; k++) {
      while (q < s.length - 1 && s[q + 1] <= at[k]) q++;
      const f = q < s.length - 1 ? (at[k] - s[q]) / (s[q + 1] - s[q] || 1) : 0;
      const street = goal[q] + f * (goal[Math.min(q + 1, s.length - 1)] - goal[q]);
      const inside = k > 0 && k < parts;
      solver.want(ids[k], street + height2D(at[k]), (inside ? 1 : 0.5) * partWeight);
    }

    // The ground between two knots counts too
    const isRamp = Math.abs(h1 - h0) > 1;
    for (let p = 0, k = 0; p < s.length; p++) {
      while (k < parts - 1 && s[p] > at[k + 1]) k++;
      const h = height2D(s[p]);
      if (h > TUNNEL && h < VIADUCT) continue;
      const below = h <= TUNNEL;
      const allowed = below
        ? isRamp
          ? TUNNEL - 0.05
          : tunnelLimit(h)
        : isRamp
          ? VIADUCT + 0.05
          : viaductLimit(h);
      const limit = (id: number) =>
        below
          ? solver.keepBelow(id, heights[p] + allowed)
          : solver.keepAbove(id, heights[p] + allowed);
      if (s[p] < at[k + 1]) limit(ids[k]);
      if (s[p] > at[k]) limit(ids[k + 1]);
    }
  }

  // Rules between knots
  tracks.forEach((track, i) => {
    if (isPlatform[i]) return;
    const slope = (gradeLimit(track) / 100) * 0.95;
    const { ids, s } = knots[i];
    for (let k = 1; k < ids.length; k++) {
      const rise = slope * Math.max(0.05, s[k] - s[k - 1]);
      solver.rule([ids[k], ids[k - 1]], [1, -1], -rise, GIVE.grade);
      solver.rule([ids[k], ids[k - 1]], [-1, 1], -rise, GIVE.grade);
    }
  });
  solver.addLimits(GIVE.limit);

  onProgress('Finding where lines cross', 0);
  await pause();
  const crossings = findCrossings(tracks, profiles);
  for (const { a, sa, b, sb, difference } of crossings) {
    const around = (i: number, at: number): [number, number, number] => {
      const [k, f] = locate(knots[i].s, at);
      return [knots[i].ids[k], knots[i].ids[k + 1], Math.max(0, Math.min(1, f))];
    };
    const [a0, a1, fa] = around(a, sa);
    const [b0, b1, fb] = around(b, sb);
    const ids = [a0, a1, b0, b1];
    const minus = [1 - fa, fa, fb - 1, -fb]; // height of a minus height of b
    if (Math.abs(difference) < 1) {
      const room = -Math.abs(difference) - 0.02;
      solver.rule(ids, minus, room, GIVE.crossing);
      solver.rule(
        ids,
        minus.map((c) => -c),
        room,
        GIVE.crossing
      );
    } else {
      const sign = Math.sign(difference);
      const clearance = Math.min(Math.abs(difference), 5);
      solver.rule(
        ids,
        minus.map((c) => c * sign),
        clearance,
        GIVE.crossing
      );
    }
  }

  await solver.solve((fraction) => onProgress('Fitting the track to the ground', fraction));

  // Compare the result with the ground, while the 2D heights are still there
  const report: ConversionReport = {
    tracks: tracks.length,
    crossings: crossings.length,
    missingGround: ground.missing,
    km: { tunnel: 0, viaduct: 0 },
    tunnelOut: [],
    viaductDown: [],
    steep: [],
    closeCrossings: [],
    moved: [],
  };
  const pointAt = (track: any, f: number): LngLat =>
    track.coords[Math.min(track.coords.length - 1, Math.round(f * (track.coords.length - 1)))];
  const solved = knots.map(({ ids }) => ids.map((id) => solver.height(id)));
  const solvedAt = (i: number, at: number) => {
    const z = solved[i];
    const [k, f] = locate(knots[i].s, at);
    return z[k] + (z[k + 1] - z[k]) * f;
  };

  tracks.forEach((track, i) => {
    const { s, ground: heights, length } = profiles[i];
    const { s: at } = knots[i];
    const z = solved[i];
    const limit = gradeLimit(track);
    if (!isPlatform[i] && length > 5) {
      for (let k = 1; k < z.length; k++) {
        const grade = (Math.abs(z[k] - z[k - 1]) / Math.max(1, at[k] - at[k - 1])) * 100;
        if (grade <= limit + 0.1) continue;
        report.steep.push({ at: pointAt(track, k / z.length), grade, limit });
        break;
      }
    }
    const { startElevation: h0, endElevation: h1 } = track;
    const each = length / s.length;
    let out = 0;
    let down = 0;
    let furthest = 0;
    for (let p = 0; p < s.length; p++) {
      const aboveGround = solvedAt(i, s[p]) - heights[p];
      const h = h0 + ((h1 - h0) * s[p]) / length;
      if (h <= TUNNEL) {
        report.km.tunnel += each / 1000;
        if (aboveGround > TUNNEL + 0.05) out += each;
      } else if (h >= VIADUCT) {
        report.km.viaduct += each / 1000;
        if (aboveGround < VIADUCT - 0.05) down += each;
      }
      furthest = Math.max(furthest, Math.abs(aboveGround - h));
    }
    const middle = pointAt(track, 0.5);
    if (out > 5) report.tunnelOut.push({ at: middle, m: out });
    if (down > 5) report.viaductDown.push({ at: middle, m: down });
    if (furthest > 20) report.moved.push({ at: middle, m: furthest });
  });
  for (const { a, sa, b, sb, difference: was } of crossings) {
    const now = solvedAt(a, sa) - solvedAt(b, sb);
    const changed =
      Math.abs(was) < 1
        ? Math.abs(now) > 1
        : now * Math.sign(was) < Math.min(Math.abs(was), 5) - 0.75;
    if (changed) {
      report.closeCrossings.push({ at: pointAt(tracks[a], sa / profiles[a].length), was, now });
    }
  }

  // Write the heights back
  tracks.forEach((track, i) => {
    const { s } = knots[i];
    const z = solved[i];
    const keep = simplifyKnots(s, z, 0.1);
    track.startElevation = round2(z[0]);
    track.endElevation = round2(last(z));
    delete track.elevationProfile;
    if (keep.length > 2) {
      track.elevationProfile = keep.map((k) => ({
        position: k === 0 ? 0 : k === s.length - 1 ? 1 : s[k] / profiles[i].length,
        height: round2(z[k]),
      }));
    }
  });
  data.worldMode = '3d';
  data.worldTerrain = { ...WORLD_TERRAIN };
  data.worldRoadStructures = { source: 'solver' };
  if (typeof data.lastElevation === 'number') data.lastElevation = Math.min(data.lastElevation, 0);
  return report;
}
