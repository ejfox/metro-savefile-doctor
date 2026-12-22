/**
 * Take the routes out of a save and put them back into a later version of it.
 *
 * The routes travel in a "sidecar" JSON file, together with everything that
 * hangs off them (fares, finances, reliability) and the shape of the track they
 * used. That shape is what lets a restore recognise track the game has split.
 */

import type { MetroSaveData } from '../types.js';
import { removeTrains } from './reset.js';
import { syncStats } from './stats.js';

type LngLat = [number, number];

export interface RouteSidecar {
  format: string;
  sourceSave: string;
  cityCode: string;
  gameSessionId: string;
  cutAt: string;
  routes: any[];
  stationRouteIds: Record<string, string[]>;
  fareGroups: { id: string; name: string; routeIds: string[]; routeFares: Record<string, any> }[];
  routeFinancials: { byRoute: Record<string, any>; currentHour: Record<string, any> };
  reliabilityHistory: { byRoute: Record<string, any>; currentHour: Record<string, any> };
  routeThumbnail?: any;
  trackGeometry: Record<string, { start: LngLat; end: LngLat; length: number }>;
}

export interface RouteMessages {
  route: string;
  messages: string[];
}

export interface RestoreResult {
  applied: boolean;
  routesTotal: number;
  /** Things that were put right automatically */
  repaired: RouteMessages[];
  /** Things that are missing; nothing is changed unless `force` is set */
  problems: RouteMessages[];
  missingStations: number;
  missingFareGroups: string[];
}

export interface IntegrityReport {
  routes: number;
  missingTracks: number;
  pathGaps: number;
  missingSignalRefs: number;
  signalsHeldByMissingTrains: number;
}

/** About 2 m: track ends closer than this are the same place. */
const SAME_PLACE_DEG = 2e-5;
const samePlace = (a?: LngLat, b?: LngLat) =>
  !!a && !!b && Math.abs(a[0] - b[0]) < SAME_PLACE_DEG && Math.abs(a[1] - b[1]) < SAME_PLACE_DEG;

const first = <T>(list: T[]): T => list[0];
const last = <T>(list: T[]): T => list[list.length - 1];

/** Every path a route stores: between its stops, and to its terminus platforms. */
function routePaths(route: any): any[][] {
  const paths: any[][] = [];
  for (const combo of route.stCombos ?? []) if (Array.isArray(combo.path)) paths.push(combo.path);
  for (const alternate of route.terminusPlatformAlternates ?? []) {
    for (const platform of alternate.platforms ?? []) {
      for (const leg of [platform.arrival, platform.departure]) {
        if (leg && Array.isArray(leg.path)) paths.push(leg.path);
      }
    }
  }
  return paths;
}

/** Remove every route from the save and return them as a sidecar. */
export function removeRoutes(save: MetroSaveData): RouteSidecar {
  const { data } = save;
  const routes = Array.isArray(data.routes) ? data.routes : [];
  const ids = new Set(routes.map((route) => route.id));
  const pick = (record: any, wanted: boolean) =>
    Object.fromEntries(Object.entries(record ?? {}).filter(([id]) => ids.has(id) === wanted));

  const usedTracks = new Set<string>();
  for (const route of routes as any[]) {
    for (const node of route.stNodes ?? [])
      for (const id of node.trackIds ?? []) usedTracks.add(id);
    for (const path of routePaths(route)) for (const step of path) usedTracks.add(step.trackId);
  }
  const tracks = new Map((data.tracks ?? []).map((track) => [track.id, track]));
  const trackGeometry: RouteSidecar['trackGeometry'] = {};
  for (const id of usedTracks) {
    const track = tracks.get(id);
    if (!track?.coords?.length) continue;
    trackGeometry[id] = {
      start: first(track.coords),
      end: last(track.coords),
      length: track.length,
    };
  }

  const sidecar: RouteSidecar = {
    format: 'route-sidecar/2',
    sourceSave: save.name,
    cityCode: save.cityCode,
    gameSessionId: save.gameSessionId,
    cutAt: new Date().toISOString(),
    routes,
    stationRouteIds: Object.fromEntries(
      (data.stations ?? [])
        .filter((station) => station.routeIds?.some((id) => ids.has(id)))
        .map((station) => [station.id, station.routeIds!.filter((id) => ids.has(id))])
    ),
    fareGroups: (data.fareGroups ?? []).map((group: any) => ({
      id: group.id,
      name: group.name,
      routeIds: (group.routeIds ?? []).filter((id: string) => ids.has(id)),
      routeFares: pick(group.routeFares, true),
    })),
    routeFinancials: {
      byRoute: pick(data.routeFinancials?.byRoute, true),
      currentHour: pick(data.routeFinancials?.currentHour, true),
    },
    reliabilityHistory: {
      byRoute: pick(data.reliabilityHistory?.byRoute, true),
      currentHour: pick(data.reliabilityHistory?.currentHour, true),
    },
    routeThumbnail: save._bundle?.mainSave?.routeThumbnail,
    trackGeometry,
  };

  if (Array.isArray(data.trains) && data.trains.length) removeTrains(save);
  data.routes = [];
  for (const holder of [...(data.stations ?? []), ...(data.fareGroups ?? [])]) {
    if (Array.isArray(holder.routeIds)) {
      holder.routeIds = holder.routeIds.filter((id: string) => !ids.has(id));
    }
    if (holder.routeFares) holder.routeFares = pick(holder.routeFares, false);
  }
  for (const history of [data.routeFinancials, data.reliabilityHistory]) {
    if (!history) continue;
    history.byRoute = pick(history.byRoute, false);
    history.currentHour = pick(history.currentHour, false);
  }
  syncStats(save);
  return sidecar;
}

/** Collects messages per route, without repeats. */
class Messages {
  private byRoute = new Map<string, Set<string>>();

  add(route: any, message: string): void {
    const label = `${route.bullet ?? ''} ${route.fullName ?? route.name ?? route.id}`.trim();
    if (!this.byRoute.has(label)) this.byRoute.set(label, new Set());
    this.byRoute.get(label)!.add(message);
  }

  list(): RouteMessages[] {
    return [...this.byRoute].map(([route, messages]) => ({ route, messages: [...messages] }));
  }
}

/**
 * Put routes from a sidecar back. Split track is followed, and signals the game
 * has since removed are dropped. If anything else is missing nothing changes,
 * unless `force` is set.
 */
export function restoreRoutes(
  save: MetroSaveData,
  sidecar: RouteSidecar,
  options: { dropStaleSignals?: boolean; force?: boolean } = {}
): RestoreResult {
  const { dropStaleSignals = true, force = false } = options;
  if (!sidecar || !Array.isArray(sidecar.routes)) throw new Error('Not a route sidecar file');

  const { data } = save;
  const idsOf = (list?: any[]) => new Set<string>((list ?? []).map((item) => item.id));
  const tracks = new Map<string, any>((data.tracks ?? []).map((track) => [track.id, track]));
  const platforms = idsOf(data.stNodes);
  const signals = idsOf(data.signals);
  const stations = idsOf(data.stations);
  const fareGroups = idsOf(data.fareGroups);
  const existingRoutes = idsOf(data.routes);
  const oldGeometry = sidecar.trackGeometry ?? {};

  // The game splits track X into X@@1 and X@@2, and may split those again
  const pieceCache = new Map<string, string[] | null>();
  const piecesOf = (id: string, depth = 0): string[] | null => {
    if (tracks.has(id)) return [id];
    if (depth > 6) return null;
    const cached = pieceCache.get(id);
    if (cached !== undefined) return cached;
    const head = piecesOf(`${id}@@1`, depth + 1);
    const tail = piecesOf(`${id}@@2`, depth + 1);
    let pieces = head && tail ? [...head, ...tail] : null;
    if (pieces && !piecesFit(pieces, oldGeometry[id])) pieces = null;
    pieceCache.set(id, pieces);
    return pieces;
  };
  const piecesFit = (pieces: string[], was?: RouteSidecar['trackGeometry'][string]): boolean => {
    for (let i = 0; i + 1 < pieces.length; i++) {
      const here = tracks.get(pieces[i]).coords;
      const next = tracks.get(pieces[i + 1]).coords;
      if (!samePlace(last(here), first(next))) return false;
    }
    if (!was) return true;
    const start = first<LngLat>(tracks.get(first(pieces)).coords);
    const end = last<LngLat>(tracks.get(last(pieces)).coords);
    const length = pieces.reduce((sum, id) => sum + (tracks.get(id).length ?? 0), 0);
    return (
      samePlace(start, was.start) &&
      samePlace(end, was.end) &&
      Math.abs(length - was.length) <= Math.max(1, was.length * 0.005)
    );
  };

  const problems = new Messages();
  const repaired = new Messages();

  const repairPath = (route: any, path: any[] | undefined): any[] => {
    const out: any[] = [];
    for (let step of path ?? []) {
      if (step.signals?.length) {
        const stale = step.signals.filter((s: any) => s.signalId && !signals.has(s.signalId));
        if (stale.length && dropStaleSignals && tracks.has(step.trackId)) {
          step = { ...step, signals: step.signals.filter((s: any) => !stale.includes(s)) };
          for (const s of stale) repaired.add(route, `dropped stale signal ${s.signalId}`);
        } else {
          for (const s of stale) problems.add(route, `missing signal ${s.signalId}`);
        }
      }
      if (tracks.has(step.trackId)) {
        out.push(step);
        continue;
      }
      const pieces = piecesOf(step.trackId);
      if (!pieces) {
        problems.add(route, `missing track ${step.trackId}`);
        out.push(step);
        continue;
      }
      if (step.signals?.length) {
        problems.add(route, `split track ${step.trackId} carried signals`);
      }
      const ordered = step.reversed ? [...pieces].reverse() : pieces;
      ordered.forEach((trackId, i) =>
        out.push({
          ...step,
          trackId,
          length: tracks.get(trackId).length,
          signals: i === 0 ? (step.signals ?? []) : [],
        })
      );
      repaired.add(route, `track ${step.trackId} split into ${pieces.length}`);
    }
    return out;
  };

  const routes: any[] = JSON.parse(JSON.stringify(sidecar.routes));
  for (const route of routes) {
    if (existingRoutes.has(route.id)) problems.add(route, 'route already exists in this save');
    for (const node of route.stNodes ?? []) {
      if (!platforms.has(node.id)) problems.add(route, `missing platform ${node.id}`);
      node.trackIds = (node.trackIds ?? []).flatMap((id: string) => {
        if (tracks.has(id)) return [id];
        const pieces = piecesOf(id);
        if (!pieces) {
          problems.add(route, `missing platform track ${id}`);
          return [id];
        }
        repaired.add(route, `platform track ${id} split into ${pieces.length}`);
        return pieces;
      });
    }
    for (const combo of route.stCombos ?? []) combo.path = repairPath(route, combo.path);
    for (const alternate of route.terminusPlatformAlternates ?? []) {
      if (alternate.stationId && !stations.has(alternate.stationId)) {
        problems.add(route, `missing station ${alternate.stationId}`);
      }
      for (const platform of alternate.platforms ?? []) {
        for (const leg of [platform.arrival, platform.departure]) {
          if (leg?.path) leg.path = repairPath(route, leg.path);
        }
      }
    }
  }

  const result: RestoreResult = {
    applied: false,
    routesTotal: routes.length,
    repaired: repaired.list(),
    problems: problems.list(),
    missingStations: Object.keys(sidecar.stationRouteIds ?? {}).filter((id) => !stations.has(id))
      .length,
    missingFareGroups: (sidecar.fareGroups ?? [])
      .filter((group) => group.routeIds.length && !fareGroups.has(group.id))
      .map((group) => group.name),
  };
  if ((result.problems.length || result.missingStations) && !force) return result;

  const union = (a: string[] | undefined, b: string[]) => [...new Set([...(a ?? []), ...b])];
  data.routes = [...(data.routes ?? []), ...routes];
  for (const station of data.stations ?? []) {
    const ids = sidecar.stationRouteIds?.[station.id];
    if (ids) station.routeIds = union(station.routeIds, ids);
  }
  for (const saved of sidecar.fareGroups ?? []) {
    const group = (data.fareGroups ?? []).find((g: any) => g.id === saved.id);
    if (!group) continue;
    group.routeIds = union(group.routeIds, saved.routeIds);
    group.routeFares = Object.assign(group.routeFares ?? {}, saved.routeFares);
  }
  data.routeFinancials ??= { byRoute: {}, lastHourTimestamp: 0, currentHour: {} };
  data.reliabilityHistory ??= {
    v: 1,
    lastHourTimestamp: data.routeFinancials.lastHourTimestamp ?? 0,
    currentHour: {},
    byRoute: {},
  };
  for (const key of ['routeFinancials', 'reliabilityHistory'] as const) {
    const history = data[key];
    history.byRoute = Object.assign(history.byRoute ?? {}, sidecar[key]?.byRoute);
    history.currentHour = Object.assign(history.currentHour ?? {}, sidecar[key]?.currentHour);
  }
  syncStats(save);
  result.applied = true;
  return result;
}

/** Count broken references; all zeros means routes, track and signals agree. */
export function checkIntegrity(save: MetroSaveData): IntegrityReport {
  const { data } = save;
  const tracks = new Map<string, any>((data.tracks ?? []).map((track) => [track.id, track]));
  const signals = new Set((data.signals ?? []).map((signal: any) => signal.id));
  const trains = new Set((data.trains ?? []).map((train) => train.id));
  const report: IntegrityReport = {
    routes: (data.routes ?? []).length,
    missingTracks: 0,
    pathGaps: 0,
    missingSignalRefs: 0,
    signalsHeldByMissingTrains: 0,
  };

  const endsOf = (step: any): [LngLat, LngLat] => {
    const { coords } = tracks.get(step.trackId);
    return step.reversed ? [last(coords), first(coords)] : [first(coords), last(coords)];
  };
  for (const route of data.routes ?? []) {
    for (const combo of route.stCombos ?? []) {
      const path: any[] = combo.path ?? [];
      path.forEach((step, i) => {
        if (!tracks.has(step.trackId)) report.missingTracks++;
        for (const s of step.signals ?? []) {
          if (s.signalId && !signals.has(s.signalId)) report.missingSignalRefs++;
        }
        const next = path[i + 1];
        if (!next || !tracks.has(step.trackId) || !tracks.has(next.trackId)) return;
        if (!samePlace(endsOf(step)[1], endsOf(next)[0])) report.pathGaps++;
      });
    }
  }

  const heldByMissing = (holder: any) =>
    typeof holder?.trainId === 'string' && !trains.has(holder.trainId);
  for (const signal of data.signals ?? []) {
    const status = signal?.status;
    if (!status) continue;
    if ((status.occupations ?? []).some(heldByMissing) || heldByMissing(status.reservedBy)) {
      report.signalsHeldByMissingTrains++;
    }
  }
  return report;
}
