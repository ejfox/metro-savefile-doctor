/** Terrain for the 3D World conversion, from the same source the game uses. */

import { TILE_SIZE, TILE_ZOOM, type Tile } from '@metro-savefile-doctor/core';

const TILE_URL = `https://tiles.mapterhorn.com/${TILE_ZOOM}`;
const AT_ONCE = 8;
const ATTEMPTS = 4;

/** The colours carry the heights, so the browser must not adjust them */
async function decode(image: Blob): Promise<Float32Array> {
  const bitmap = await createImageBitmap(image, {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TILE_SIZE;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = context.getImageData(0, 0, TILE_SIZE, TILE_SIZE);
  const heights = new Float32Array(TILE_SIZE * TILE_SIZE);
  for (let i = 0; i < heights.length; i++) {
    heights[i] = data[4 * i] * 256 + data[4 * i + 1] + data[4 * i + 2] / 256 - 32768;
  }
  return heights;
}

async function downloadTile(key: string, onBytes: (bytes: number) => void): Promise<Tile> {
  let error: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 700 * attempt));
    try {
      const response = await fetch(`${TILE_URL}/${key}.webp`);
      if (response.status === 404 || response.status === 204) return null; // open sea
      if (!response.ok) throw new Error(`the terrain server answered ${response.status}`);
      const image = await response.blob();
      const heights = await decode(image);
      onBytes(image.size);
      return heights;
    } catch (err) {
      error = err;
    }
  }
  const reason = error instanceof Error ? error.message : String(error);
  throw new Error(
    `could not download the terrain (${reason}). Check your internet connection and try again.`
  );
}

export async function downloadTiles(
  keys: string[],
  onProgress: (done: number, bytes: number) => void
): Promise<Map<string, Tile>> {
  const tiles = new Map<string, Tile>();
  const queue = [...keys];
  let bytes = 0;
  const worker = async () => {
    for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
      tiles.set(key, await downloadTile(key, (n) => (bytes += n)));
      onProgress(tiles.size, bytes);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return tiles;
}
