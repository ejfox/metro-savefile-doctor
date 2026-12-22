/**
 * Make built track lighter without changing how it runs:
 *   1. drop points a line doesn't need, staying within `tolerance` of where it was
 *   2. join consecutive track pieces where nothing sits between them
 *
 * Routes, signals and running trains refer to positions along each piece, so
 * they are all moved onto the new pieces. Station and crossover track is left
 * alone. Run `checkTracks` on the result before keeping it.
 */

import { EARTH_RADIUS, RADIANS, lineLength, type LngLat } from '../geo.js';

export interface SimplifyOptions {
  /** Furthest a line may move, in metres */
  tolerance?: number;
  simplifyPoints?: boolean;
  combinePieces?: boolean;
  /** Longest joined piece in metres; the game allows 1000 */
  maxLength?: number;
}

export interface SimplifyResult {
  ok: boolean;
  error?: string;
  tracksBefore: number;
  tracksAfter: number;
  groupsBefore: number;
  groupsAfter: number;
  pointsBefore: number;
  pointsAfter: number;
  tracksSimplified: number;
  groupsCombined: number;
  chains: number;
  maxPointShift: number;
  /** Why joins were kept, and how often */
  skipped: Record<string, number>;
  messages: string[];
}

/** A stretch along a track: everything, or from `start` to `end` in metres */
type Area = 'all' | { start: number; end: number };
type Range = { start: number; end: number };
/** Where an old piece ended up: on track `id`, from `offset`, stretched by `scale` */
type Placement = { id: string; offset: number; scale: number; length: number };
type Lane = { trackId: string; direction: string };
/** A track group looked at in the direction of travel along a chain */
type Oriented = { group: any; reversed: boolean; centerLine: LngLat[]; lanes: Lane[] };

const last = <T>(list: T[]): T => list[list.length - 1];
const pointKey = (p: LngLat) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
const samePoint = (a: LngLat, b: LngLat) => pointKey(a) === pointKey(b);
const flip = (direction: string) =>
  direction === 'forward' ? 'backward' : direction === 'backward' ? 'forward' : direction;

/** Pieces of a split track are called `<id>@@1`; this gives `<id>` and the rest */
const splitId = (id: any): [string, string | undefined] => {
  const [base, part] = String(id).split('@@');
  return [base, part];
};
const isSplit = (id: any) => String(id).includes('@@');

/** Douglas-Peucker, measured in metres. Ends never move. */
function simplifyLine(line: LngLat[], tolerance: number): { line: LngLat[]; maxShift: number } {
  if (line.length < 3 || !(tolerance > 0)) return { line, maxShift: 0 };
  const metresPerLat = EARTH_RADIUS * RADIANS;
  const metresPerLng = metresPerLat * Math.cos(line[0][1] * RADIANS);
  const points = line.map((p) => [p[0] * metresPerLng, p[1] * metresPerLat]);

  const distanceTo = (p: number[], a: number[], b: number[]) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lengthSquared = dx * dx + dy * dy;
    let t = lengthSquared > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };

  const keep = new Set([0, points.length - 1]);
  const todo: [number, number][] = [[0, points.length - 1]];
  while (todo.length) {
    const [from, to] = todo.pop()!;
    let furthest = -1;
    let shift = -1;
    for (let i = from + 1; i < to; i++) {
      const d = distanceTo(points[i], points[from], points[to]);
      if (d > shift) {
        shift = d;
        furthest = i;
      }
    }
    if (furthest >= 0 && shift > tolerance) {
      keep.add(furthest);
      todo.push([from, furthest], [furthest, to]);
    }
  }

  const kept = [...keep].sort((a, b) => a - b);
  let maxShift = 0;
  for (let k = 1; k < kept.length; k++) {
    for (let i = kept[k - 1] + 1; i < kept[k]; i++) {
      maxShift = Math.max(maxShift, distanceTo(points[i], points[kept[k - 1]], points[kept[k]]));
    }
  }
  return { line: kept.map((i) => line[i]), maxShift };
}

/** Curve data for a joined piece: the pieces' profiles, laid end to end */
function joinCurves(tracks: any[]): any {
  const curves = tracks.map(({ curveGeometry: curve }) =>
    !curve || Array.isArray(curve.profile)
      ? curve
      : {
          ...curve,
          profile: [
            { position: 0, curvature: curve.startCurvature ?? 0 },
            { position: 1, curvature: curve.endCurvature ?? 0 },
          ],
        }
  );
  if (curves.some((curve) => !curve)) return undefined;
  // Positions are along the curve's own length, which can differ from the track's
  const lengths = curves.map((curve) => Number(curve.length) || 0);
  const total =
    lengths.reduce((a, b) => a + b, 0) ||
    tracks.reduce((sum, track) => sum + (Number(track.length) || 0), 0);
  const profile: { position: number; curvature: number }[] = [];
  let done = 0;
  curves.forEach((curve, i) => {
    for (const knot of curve.profile) {
      const position = (done + Number(knot.position) * lengths[i]) / total;
      if (profile.length && Math.abs(last(profile).position - position) < 1e-9) continue;
      profile.push({ position, curvature: knot.curvature });
    }
    done += lengths[i];
  });
  return {
    ...curves[0],
    startCurvature: curves[0].startCurvature,
    endCurvature: last(curves).endCurvature,
    length: total,
    profile,
  };
}

function orient(group: any, reversed: boolean): Oriented {
  const lanes: Lane[] = group.trackIds.map((trackId: string, i: number) => ({
    trackId,
    direction: group.lanes[i],
  }));
  if (!reversed) return { group, reversed, centerLine: group.centerLine, lanes };
  return {
    group,
    reversed,
    centerLine: [...group.centerLine].reverse(),
    lanes: lanes.reverse().map((l) => ({ trackId: l.trackId, direction: flip(l.direction) })),
  };
}

/** Finds runs of track groups that can become one */
function findChains(
  data: any,
  tracks: Map<string, any>,
  candidates: any[],
  maxLength: number,
  skip: (reason: string) => void
): Oriented[][] {
  const trackEnds = new Map<string, number>();
  for (const track of data.tracks) {
    if (!Array.isArray(track.coords) || track.coords.length < 2) continue;
    for (const end of [track.coords[0], last<LngLat>(track.coords)]) {
      trackEnds.set(pointKey(end), (trackEnds.get(pointKey(end)) ?? 0) + 1);
    }
  }
  const groupEnds = new Map<string, { group: any; atStart: boolean }[]>();
  for (const group of data.trackGroups) {
    if (!Array.isArray(group.centerLine) || group.centerLine.length < 2) continue;
    for (const atStart of [true, false]) {
      const key = pointKey(atStart ? group.centerLine[0] : last<LngLat>(group.centerLine));
      if (!groupEnds.has(key)) groupEnds.set(key, []);
      groupEnds.get(key)!.push({ group, atStart });
    }
  }
  // Signals that cover a whole piece mark out a block; its boundaries have to stay
  const blocks = new Map<string, Set<string>>();
  for (const signal of data.signals ?? []) {
    for (const part of signal.signalTracks ?? []) {
      if (part.areaCovered !== 'all') continue;
      if (!blocks.has(part.trackId)) blocks.set(part.trackId, new Set());
      blocks.get(part.trackId)!.add(signal.id);
    }
  }
  const sameBlock = (a: string, b: string) => {
    const one = blocks.get(a) ?? new Set();
    const two = blocks.get(b) ?? new Set();
    return one.size === two.size && [...one].every((id) => two.has(id));
  };
  const slope = (t: any) =>
    (Number(t.endElevation) - Number(t.startElevation)) / Math.max(Number(t.length) || 1, 1e-9);
  const settings = (t: any) =>
    [t.trackType, t.cantEnabled, t.reversable, t.interactable, t.displayType].map(String).join('|');

  /** Why two groups can't be joined, or null if they can */
  const reasonToKeep = (a: Oriented, b: Oriented): string | null => {
    if (a.group.trackType !== b.group.trackType) return 'different track type';
    if (a.group.trackLanesType !== b.group.trackLanesType || a.lanes.length !== b.lanes.length) {
      return 'different lane layout';
    }
    for (let i = 0; i < a.lanes.length; i++) {
      const one = tracks.get(a.lanes[i].trackId);
      const two = tracks.get(b.lanes[i].trackId);
      if (a.lanes[i].direction !== b.lanes[i].direction) return 'different lane layout';
      if (settings(one) !== settings(two)) return 'different track settings';
      if (!one.curveGeometry || !two.curveGeometry) return 'no curve data';

      let join: LngLat;
      let step: number;
      if (samePoint(last<LngLat>(one.coords), two.coords[0])) {
        join = last<LngLat>(one.coords);
        step = one.endElevation - two.startElevation;
      } else if (samePoint(last<LngLat>(two.coords), one.coords[0])) {
        join = one.coords[0];
        step = one.startElevation - two.endElevation;
      } else {
        return 'lanes do not line up';
      }
      if (trackEnds.get(pointKey(join)) !== 2) return 'junction or other track at the join';
      if (Math.abs(step) > 0.001) return 'height step at the join';
      if (Math.abs(slope(one) - slope(two)) > 1e-4) return 'slope changes at the join';
      if (!sameBlock(one.id, two.id)) return 'signal block boundary';
    }
    return null;
  };

  const allowed = new Set(candidates);
  const used = new Set<any>();
  /** What follows a group, if there is exactly one other group at that end */
  const neighbour = (from: Oriented) => {
    const meeting = groupEnds.get(pointKey(last(from.centerLine))) ?? [];
    const other = meeting.length === 2 && meeting.find((end) => end.group !== from.group);
    const next = other && allowed.has(other.group) ? orient(other.group, !other.atStart) : null;
    return { meeting: meeting.length, next };
  };
  const nextInChain = (from: Oriented): Oriented | null => {
    const { meeting, next } = neighbour(from);
    if (meeting > 2) skip('junction or other track at the join');
    if (!next || used.has(next.group)) return null;
    const reason = reasonToKeep(from, next);
    if (reason) skip(reason);
    return reason ? null : next;
  };
  const hasPredecessor = (group: any) => {
    const from = orient(group, true);
    const { next } = neighbour(from);
    return !!next && reasonToKeep(from, next) === null;
  };

  const chains: Oriented[][] = [];
  const keepChain = (chain: Oriented[]) => {
    if (chain.length > 1) chains.push(chain);
  };
  const lengthsOf = (o: Oriented) =>
    o.lanes.map((lane) => Number(tracks.get(lane.trackId).length) || 0);
  const follow = (start: Oriented) => {
    let chain = [start];
    let lengths = lengthsOf(start);
    used.add(start.group);
    for (;;) {
      const next = nextInChain(last(chain));
      if (!next) break;
      const more = lengthsOf(next);
      used.add(next.group);
      if (lengths.some((length, i) => length + more[i] > maxLength)) {
        skip('combined length over the limit');
        keepChain(chain);
        chain = [next];
        lengths = more;
      } else {
        chain.push(next);
        lengths = lengths.map((length, i) => length + more[i]);
      }
    }
    keepChain(chain);
  };

  // Start at the ends of runs first; whatever is left is a loop
  for (const group of candidates) {
    if (!used.has(group) && !hasPredecessor(group)) follow(orient(group, false));
  }
  for (const group of candidates) if (!used.has(group)) follow(orient(group, false));
  return chains;
}

/** Joins one chain into its first group, and records where each piece went */
function joinChain(
  chain: Oriented[],
  tracks: Map<string, any>,
  placements: Map<string, Placement>,
  removedTracks: Set<string>
): void {
  const { group, reversed, lanes } = chain[0];

  const joinedIds = lanes.map((_, lane) => {
    const along = chain.map((part) => tracks.get(part.lanes[lane].trackId));
    const forwards = samePoint(last<LngLat>(along[0].coords), along[1].coords[0]);
    const pieces = forwards ? along : [...along].reverse();
    const kept = pieces[0];

    const oldLengths = pieces.map((piece) => Number(piece.length) || 0);
    const oldTotal = oldLengths.reduce((a, b) => a + b, 0);
    const coords: LngLat[] = [...kept.coords];
    for (const piece of pieces.slice(1)) coords.push(...piece.coords.slice(1));
    const curve = joinCurves(pieces);
    const curved = pieces.find((piece) => piece.curveType && piece.curveType !== 'straight');

    kept.coords = coords;
    kept.length = lineLength(coords);
    kept.endElevation = last(pieces).endElevation;
    if (curve) kept.curveGeometry = curve;
    if (curved) kept.curveType = curved.curveType;

    const stretch = oldTotal > 0 ? kept.length / oldTotal : 1;
    let offset = 0;
    pieces.forEach((piece, i) => {
      placements.set(piece.id, {
        id: kept.id,
        offset: offset * stretch,
        scale: (placements.get(piece.id)?.scale ?? 1) * stretch,
        length: oldLengths[i] * stretch,
      });
      offset += oldLengths[i];
      if (piece !== kept) removedTracks.add(piece.id);
    });
    return kept.id;
  });

  const centerLine: LngLat[] = [...chain[0].centerLine];
  for (const part of chain.slice(1)) centerLine.push(...part.centerLine.slice(1));

  const nodes: any[] = [];
  for (const part of chain) {
    const own = Array.isArray(part.group.nodes) ? [...part.group.nodes] : [];
    if (part.reversed) own.reverse();
    for (const node of own) {
      const previous = last(nodes);
      const repeated =
        previous &&
        Array.isArray(node.coords) &&
        Array.isArray(previous.coords) &&
        samePoint(node.coords, previous.coords);
      if (repeated) continue;
      const turn = part.reversed && typeof node.bearing === 'number';
      nodes.push(turn ? { ...node, bearing: ((node.bearing + 360) % 360) - 180 } : node);
    }
  }

  const directions = lanes.map((lane) => lane.direction);
  group.trackIds = reversed ? [...joinedIds].reverse() : joinedIds;
  group.lanes = reversed ? directions.reverse().map(flip) : directions;
  group.centerLine = reversed ? centerLine.reverse() : centerLine;
  if (Array.isArray(group.nodes)) group.nodes = reversed ? nodes.reverse() : nodes;
}

/** Moves everything that refers to a track onto the new pieces */
function moveReferences(data: any, placements: Map<string, Placement>): void {
  const lengths = new Map<string, number>(
    data.tracks.map((track: any) => [track.id, Number(track.length) || 0])
  );

  const moveArea = (area: Area, to: Placement): Range =>
    area === 'all'
      ? { start: to.offset, end: to.offset + to.length }
      : {
          start: to.offset + Number(area.start) * to.scale,
          end: to.offset + Number(area.end) * to.scale,
        };
  const asArea = (range: Range, trackId: string): Area => {
    const length = lengths.get(trackId) ?? 0;
    if (range.start <= 0.01 && range.end >= length - 0.01) return 'all';
    return { start: Math.max(0, range.start), end: Math.min(length, range.end) };
  };
  /** Joins up what each id covers, now that several stretches lie on one track */
  const mergeAreas = (
    parts: { id: string; range: Range; rest: any }[],
    trackId: string,
    idKey: 'signalId' | 'trackId'
  ): any[] => {
    const byId = new Map<string, { ranges: Range[]; rest: any }>();
    for (const { id, range, rest } of parts) {
      if (!byId.has(id)) byId.set(id, { ranges: [], rest });
      byId.get(id)!.ranges.push(range);
    }
    const out: any[] = [];
    for (const [id, { ranges, rest }] of byId) {
      ranges.sort((a, b) => a.start - b.start);
      const merged: Range[] = [];
      for (const range of ranges) {
        const previous = last(merged);
        if (previous && range.start <= previous.end + 0.01) {
          previous.end = Math.max(previous.end, range.end);
        } else merged.push({ ...range });
      }
      for (const range of merged) {
        out.push({ ...rest, [idKey]: id, areaCovered: asArea(range, trackId) });
      }
    }
    return out;
  };
  const placementOf = (id: any) => (isSplit(id) ? undefined : placements.get(String(id)));

  const movePath = (path: any): any => {
    if (!Array.isArray(path)) return path;
    const out: any[] = [];
    for (let i = 0; i < path.length;) {
      const step = path[i];
      const to = placementOf(step.trackId);
      if (!to) {
        out.push(step);
        i++;
        continue;
      }
      // Consecutive steps that now lie on one track become one step
      const signals: { id: string; range: Range; rest: any }[] = [];
      for (; i < path.length; i++) {
        const other = path[i];
        const place = placementOf(other.trackId);
        if (place?.id !== to.id || !!other.reversed !== !!step.reversed) break;
        for (const { signalId, areaCovered, ...rest } of other.signals ?? []) {
          signals.push({ id: signalId, range: moveArea(areaCovered, place!), rest });
        }
      }
      out.push({
        ...step,
        trackId: to.id,
        length: lengths.get(to.id) ?? 0,
        signals: mergeAreas(signals, to.id, 'signalId'),
      });
    }
    return out;
  };

  for (const route of data.routes ?? []) {
    for (const combo of route.stCombos ?? []) combo.path = movePath(combo.path);
    for (const alternate of route.terminusPlatformAlternates ?? []) {
      for (const platform of alternate.platforms ?? []) {
        for (const leg of [platform.arrival, platform.departure]) {
          if (leg) leg.path = movePath(leg.path);
        }
      }
    }
    for (const waypoint of route.waypoints ?? []) {
      const to = placementOf(waypoint.trackId ?? '');
      if (to) waypoint.trackId = to.id;
    }
  }

  for (const signal of data.signals ?? []) {
    if (!Array.isArray(signal.signalTracks)) continue;
    const kept: any[] = [];
    const moved = new Map<string, { id: string; range: Range; rest: any }[]>();
    for (const part of signal.signalTracks) {
      const { trackId, areaCovered, ...rest } = part;
      const to = placementOf(trackId);
      if (!to) {
        kept.push(part);
        continue;
      }
      if (!moved.has(to.id)) moved.set(to.id, []);
      moved.get(to.id)!.push({ id: to.id, range: moveArea(areaCovered, to), rest });
    }
    for (const [id, parts] of moved) kept.push(...mergeAreas(parts, id, 'trackId'));
    signal.signalTracks = kept;
  }

  const moveWindow = (window: any) => {
    if (!Array.isArray(window?.tracks)) return;
    const out: any[] = [];
    for (const part of window.tracks) {
      const to = placementOf(part.trackId);
      if (!to) {
        out.push(part);
        continue;
      }
      const headProgress = to.offset + Number(part.headProgress) * to.scale;
      const tailProgress = to.offset + Number(part.tailProgress) * to.scale;
      const previous = last(out);
      if (previous?.trackId === to.id) {
        previous.headProgress = Math.max(previous.headProgress, headProgress);
        previous.tailProgress = Math.min(previous.tailProgress, tailProgress);
        previous.triggeredSignalIds = [
          ...new Set([...(previous.triggeredSignalIds ?? []), ...(part.triggeredSignalIds ?? [])]),
        ];
      } else out.push({ ...part, trackId: to.id, headProgress, tailProgress });
    }
    window.tracks = out;
  };
  for (const train of data.trains ?? []) {
    for (const window of Object.values(train.windows ?? {})) moveWindow(window);
    const overrides = train.stComboOverrides;
    if (!overrides || typeof overrides !== 'object') continue;
    for (const override of Object.values<any>(overrides)) {
      if (Array.isArray(override?.path)) override.path = movePath(override.path);
    }
  }
}

/** Simplify track in place. On failure `ok` is false and nothing has changed. */
export function simplifyTracks(save: { data: any }, options: SimplifyOptions = {}): SimplifyResult {
  const { tolerance = 0.5, simplifyPoints = true, combinePieces = true, maxLength = 995 } = options;
  const { data } = save;
  const countPoints = () =>
    data.tracks.reduce((sum: number, track: any) => sum + (track.coords?.length ?? 0), 0);
  const result: SimplifyResult = {
    ok: false,
    tracksBefore: data.tracks?.length ?? 0,
    tracksAfter: data.tracks?.length ?? 0,
    groupsBefore: data.trackGroups?.length ?? 0,
    groupsAfter: data.trackGroups?.length ?? 0,
    pointsBefore: 0,
    pointsAfter: 0,
    tracksSimplified: 0,
    groupsCombined: 0,
    chains: 0,
    maxPointShift: 0,
    skipped: {},
    messages: [],
  };
  if (!Array.isArray(data.tracks) || !Array.isArray(data.trackGroups)) {
    result.error = 'This save has no track data.';
    return result;
  }
  if (data.trackEditSession) {
    result.error =
      'This save is in the middle of a track edit (the "Track edit mode" popup). Resume service, undo the changes or clear the popup first.';
    return result;
  }
  result.pointsBefore = countPoints();

  const tracks = new Map<string, any>(data.tracks.map((track: any) => [track.id, track]));
  const isRunningTrack = (track: any) =>
    !!track &&
    (track.type === null || track.type === undefined) &&
    !isSplit(track.id) &&
    track.buildType === 'constructed' &&
    Array.isArray(track.coords) &&
    track.coords.length >= 2;
  const isRunningGroup = (group: any) =>
    (group.type === null || group.type === undefined) &&
    Array.isArray(group.trackIds) &&
    group.trackIds.length > 0 &&
    Array.isArray(group.centerLine) &&
    group.centerLine.length >= 2 &&
    Array.isArray(group.lanes) &&
    group.lanes.length === group.trackIds.length &&
    group.trackIds.every((id: string) => isRunningTrack(tracks.get(id)));

  const stationTracks = new Set<string>();
  for (const owner of [...(data.stations ?? []), ...(data.stNodes ?? [])]) {
    for (const id of owner.trackIds ?? []) stationTracks.add(splitId(id)[0]);
  }

  const placements = new Map<string, Placement>();
  if (simplifyPoints) {
    for (const track of data.tracks) {
      if (!isRunningTrack(track) || stationTracks.has(track.id)) continue;
      const { line, maxShift } = simplifyLine(track.coords, tolerance);
      if (line.length === track.coords.length) continue;
      const before = Number(track.length) || lineLength(track.coords);
      const length = lineLength(line);
      track.coords = line;
      track.length = length;
      placements.set(track.id, {
        id: track.id,
        offset: 0,
        scale: before > 0 ? length / before : 1,
        length,
      });
      result.maxPointShift = Math.max(result.maxPointShift, maxShift);
      result.tracksSimplified++;
    }
    for (const group of data.trackGroups) {
      if (isRunningGroup(group)) group.centerLine = simplifyLine(group.centerLine, tolerance).line;
    }
  }

  if (combinePieces) {
    const candidates = data.trackGroups.filter(
      (group: any) =>
        isRunningGroup(group) && !group.trackIds.some((id: string) => stationTracks.has(id))
    );
    const chains = findChains(data, tracks, candidates, maxLength, (reason) => {
      result.skipped[reason] = (result.skipped[reason] ?? 0) + 1;
    });
    const removedTracks = new Set<string>();
    const removedGroups = new Set<any>();
    for (const chain of chains) {
      joinChain(chain, tracks, placements, removedTracks);
      for (const part of chain.slice(1)) removedGroups.add(part.group);
      result.groupsCombined += chain.length - 1;
      result.chains++;
    }
    data.tracks = data.tracks.filter((track: any) => !removedTracks.has(track.id));
    data.trackGroups = data.trackGroups.filter((group: any) => !removedGroups.has(group));
  }

  moveReferences(data, placements);

  const lengths = new Map<string, number>(
    data.tracks.map((track: any) => [track.id, Number(track.length) || 0])
  );
  const steps: any[] = (data.routes ?? []).flatMap((route: any) =>
    (route.stCombos ?? []).flatMap((combo: any) => combo.path ?? [])
  );
  const wrong = steps.filter((step) => {
    const length = lengths.get(step.trackId);
    return length !== undefined && !isSplit(step.trackId) && Math.abs(step.length - length) > 0.05;
  }).length;
  if (wrong) {
    result.messages.push(
      `${wrong} of ${steps.length} route path steps don't match their track's length.`
    );
  }

  result.tracksAfter = data.tracks.length;
  result.groupsAfter = data.trackGroups.length;
  result.pointsAfter = countPoints();
  result.ok = true;
  return result;
}

/** Look for anything that points at missing track or past its end. Empty means fine. */
export function checkTracks(save: { data: any }): string[] {
  const { data } = save;
  const problems: string[] = [];
  const lengths = new Map<string, number>(
    (data.tracks ?? []).map((track: any) => [track.id, Number(track.length) || 0])
  );
  const exists = (id: any) => lengths.has(String(id)) || lengths.has(splitId(id)[0]);
  const fits = (id: any, area: Area) => {
    const length = lengths.get(String(id));
    if (area === 'all' || length === undefined) return true;
    return area.start >= -0.05 && area.end <= length + 0.05 && area.start <= area.end + 1e-6;
  };

  const groupsPerTrack = new Map<string, number>();
  for (const group of data.trackGroups ?? []) {
    for (const id of group.trackIds ?? []) {
      if (!exists(id)) problems.push(`group ${group.id} names missing track ${id}`);
      groupsPerTrack.set(id, (groupsPerTrack.get(id) ?? 0) + 1);
    }
  }
  for (const [id, n] of groupsPerTrack) if (n > 1) problems.push(`track ${id} is in ${n} groups`);
  for (const track of data.tracks ?? []) {
    if (!groupsPerTrack.has(track.id)) problems.push(`track ${track.id} is in no group`);
  }

  const checkPath = (label: string, path: any) => {
    for (const step of path ?? []) {
      if (!exists(step.trackId)) problems.push(`${label}: missing track ${step.trackId}`);
      for (const signal of step.signals ?? []) {
        if (!fits(step.trackId, signal.areaCovered)) {
          problems.push(`${label}: signal area outside track ${step.trackId}`);
        }
      }
    }
  };
  for (const route of data.routes ?? []) {
    const label = `route ${route.bullet}`;
    (route.stCombos ?? []).forEach((combo: any, i: number) =>
      checkPath(`${label} step ${i}`, combo.path)
    );
    for (const alternate of route.terminusPlatformAlternates ?? []) {
      for (const platform of alternate.platforms ?? []) {
        checkPath(`${label} terminus`, platform.arrival?.path);
        checkPath(`${label} terminus`, platform.departure?.path);
      }
    }
    for (const waypoint of route.waypoints ?? []) {
      if (waypoint.trackId && !exists(waypoint.trackId)) {
        problems.push(`${label}: waypoint on missing track`);
      }
    }
  }
  for (const signal of data.signals ?? []) {
    for (const part of signal.signalTracks ?? []) {
      if (!exists(part.trackId)) {
        problems.push(`signal ${signal.id}: missing track ${part.trackId}`);
      } else if (!fits(part.trackId, part.areaCovered)) {
        problems.push(`signal ${signal.id}: area outside track`);
      }
    }
  }
  for (const train of data.trains ?? []) {
    for (const window of Object.values<any>(train.windows ?? {})) {
      for (const part of window?.tracks ?? []) {
        if (!exists(part.trackId)) {
          problems.push(`train ${train.id}: missing track ${part.trackId}`);
        }
      }
    }
  }
  return problems;
}
