/** Terrain tiles, read the same way the game reads them. */

import { distance, type LngLat } from '../geo.js';

export const TILE_SIZE = 512;
export const TILE_ZOOM = 12;
const WORLD = TILE_SIZE * 2 ** TILE_ZOOM;
const MAX_LATITUDE = 85.05112878;

/** What the save records about its terrain */
export const WORLD_TERRAIN = {
  source: 'mapterhorn',
  encoding: 'terrarium',
  tileSize: TILE_SIZE,
  zoom: TILE_ZOOM,
  sampling: 'maplibre-corner',
};

/** 512 x 512 heights in metres, or nothing where there is no tile */
export type Tile = Float32Array | null | undefined;

export interface Ground {
  heightAt(lng: number, lat: number): number;
  /** How many heights were asked for where there was no terrain */
  missing: number;
}

const pixelX = (lng: number) => ((lng + 180) / 360) * WORLD;
const pixelY = (lat: number) => {
  const r = (Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(Math.PI / 4 + r / 2)) / Math.PI) / 2) * WORLD;
};
const tileKey = (x: number, y: number) =>
  `${Math.floor(x / TILE_SIZE)}/${Math.floor(y / TILE_SIZE)}`;
const wrap = (n: number) => ((n % TILE_SIZE) + TILE_SIZE) % TILE_SIZE;

/** Every terrain tile ("x/y" at zoom 12) under the save's track */
export function tilesNeeded(data: any): string[] {
  const keys = new Set<string>();
  const add = (lng: number, lat: number) => {
    const x = Math.floor(pixelX(lng));
    const y = Math.floor(pixelY(lat));
    for (const i of [x, x + 1]) for (const j of [y, y + 1]) keys.add(tileKey(i, j));
  };
  for (const { coords } of (data.tracks ?? []) as { coords: LngLat[] }[]) {
    coords.forEach((point, i) => {
      add(point[0], point[1]);
      if (!i) return;
      const from = coords[i - 1];
      const steps = Math.ceil(distance(from, point) / 100);
      for (let k = 1; k < steps; k++) {
        add(
          from[0] + ((point[0] - from[0]) * k) / steps,
          from[1] + ((point[1] - from[1]) * k) / steps
        );
      }
    });
  }
  return [...keys];
}

export function makeGround(getTile: (key: string) => Tile): Ground {
  const pixel = (x: number, y: number) => {
    const tile = getTile(tileKey(x, y));
    return tile ? tile[wrap(y) * TILE_SIZE + wrap(x)] : NaN;
  };
  return {
    missing: 0,
    heightAt(lng, lat) {
      const x = pixelX(lng);
      const y = pixelY(lat);
      const i = Math.floor(x);
      const j = Math.floor(y);
      const u = x - i;
      const v = y - j;
      const height =
        (pixel(i, j) * (1 - u) + pixel(i + 1, j) * u) * (1 - v) +
        (pixel(i, j + 1) * (1 - u) + pixel(i + 1, j + 1) * u) * v;
      if (!Number.isNaN(height)) return height;
      this.missing++;
      return 0;
    },
  };
}
