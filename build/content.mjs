// What a tile of the city or the land round it holds, from what is in its square (build.mjs), as glb() packs it, or null for
// nothing. reuse.mjs makes the tiles again when this module or one it imports changes, and not for the build's other
// modules: whatever else these functions are given has to be in the key build.mjs gives the tile.
import { cleanBarrier, fromAfar, simplified, simplifiedBarrier } from './buildings.mjs';
import { groundPart } from './ground.mjs';
import { OVERVIEW, OVERVIEW_ERROR, OVERVIEW_SHOWN, PREVIEW, PREVIEW_ERROR, PREVIEW_SHOWN, landPart, partBox, previewPart } from './land.mjs';
import { waterParts } from './water.mjs';
import { GRID, ORIGIN } from './grid.mjs';
import { buildingsMesh, glb, groundMesh, waterMesh } from './glb.mjs';
import { sculptureMesh, sculpturePart } from './sculptures.mjs';

export const LEAF = 250, COARSEST = 1000;
// m the leaves' ground may be off the survey's: where it is flat, a quarter fewer triangles. 2 or 3 pixels of a phone from
// the closest the viewer goes (20 m); the lines of paint, some 10 cm wide, must stay
const LEAF_GROUND = 0.03;
// m the corners are rounded to (glb.mjs): the same for all the squares of 250 to 1000 m, as they meet without a skirt
// (groundPart); the preview and the land have one
const CITY_STEP = 1 / 256, LAND_STEP = 1 / 16;
// the error of a square's content in m, by its size: twice the size, twice the error; above
// OVERVIEW, where there is only the stand-in, as large as the square, so that it is always refined
export const errorOf = (size) => (size === LEAF ? 0 : size === PREVIEW ? PREVIEW_SHOWN : size === OVERVIEW ? OVERVIEW_SHOWN : size > COARSEST ? size : 0.25 * size / (2 * LEAF));
// how far a building may be off its shape in a square of each size, in m, so that its roofs look the same as
// the finer squares come in (simplified in buildings.mjs); up to COARSEST a bridge too, or it loses its struts
export const SHAPE = { [2 * LEAF]: 0.05, [COARSEST]: 0.05, [PREVIEW]: 0.25, [OVERVIEW]: 2 };
// The houses, most of what a preview draws, are simplified further (fromAfar): how far they may be off their shape, and the size
// of the parts left out, in m from their middle: a pixel across where the square takes over (PREVIEW_SHOWN, half of one at OVERVIEW_SHOWN).
// Compared with all their detail from there, 0.1% of the houses' pixels differ by more than 15 levels of 255.
const HOUSE = { [PREVIEW]: { shape: 0.5, part: 2 }, [OVERVIEW]: { shape: 1, part: 4 } };

const packed = (meshes, step, box = null) => (meshes.length ? { ...glb(meshes, step), layer: meshes.map((m) => m.name).join(' and '), box } : null);
const landMesh = (land) => ({ name: 'land', ...land.part, extras: { layer: 'ground' } });
// a square's structures: the decks, which are ground, and the rest (structurePieces in buildings.mjs)
const apart = (pieces) => [pieces.filter((p) => p.normal), pieces.filter((p) => !p.normal)];
const outside = (inCity) => (e, n) => !inCity(e, n);

// a square of the city, of LEAF to COARSEST m; `paint`: what is painted on its decks (deck_paint.mjs)
export function cityTile({ size, buildings, ground, water, pieces, paint, sculptures }) {
  const meshes = [], error = errorOf(size), [decks, others] = apart(pieces);
  const draw = (b) => (!b.barrier ? simplified(b, error, SHAPE[size])
    : size === LEAF ? cleanBarrier(b, LEAF) : simplifiedBarrier(b, error, SHAPE[size], LEAF));
  const drawn = [...buildings.map(draw).filter(Boolean), ...others];
  if (drawn.length) meshes.push(buildingsMesh(drawn));
  const wet = [...water].map(([g, list]) => waterParts(g, list, error));
  const carved = size === LEAF ? [] : sculptures.map((sc) => sculpturePart(sc, error)).filter(Boolean);
  if (ground.size || wet.length || carved.length || decks.length || paint.length) {
    meshes.push(groundMesh([...[...ground].map(([g, list]) => groundPart(g, list, error || LEAF_GROUND)), ...wet.map((w) => w.bed), ...carved, ...decks, ...paint]));
  }
  if (wet.length) meshes.push(waterMesh(wet.map((w) => w.surface)));
  if (size === LEAF) meshes.push(...sculptures.map(sculptureMesh));
  return packed(meshes, CITY_STEP);
}

// the city's look on a coarse grid, for the squares of PREVIEW and OVERVIEW m; `layer` is the ground's in the index
export function previewTile({ size, i, j, buildings, water, pieces, region, cover, layer, inCity }) {
  const meshes = [], err = size === OVERVIEW ? OVERVIEW_ERROR : PREVIEW_ERROR, [decks, others] = apart(pieces);
  let box = null;
  // the water's own surface, as the finer squares draw it
  const wet = [...water].map(([g, list]) => waterParts(g, list, err).surface);
  const preview = previewPart(region, cover, layer, GRID[0] - ORIGIN[0] + i * size, GRID[1] - ORIGIN[1] + j * size, size, outside(inCity), wet);
  if (preview || decks.length) meshes.push({ ...groundMesh([...(preview ? [preview.part] : []), ...decks]), name: 'land' });
  if (preview) box = partBox(preview.part);
  // the houses without their windows (`plain`, facades.mjs), which are less than a pixel where the preview is drawn
  const far = (b) => (b.house ? fromAfar({ ...b, ...b.plain }, err, HOUSE[size].shape, HOUSE[size].part) : simplified(b, err, SHAPE[size]));
  const drawn = [...buildings.map(far).filter(Boolean), ...others];
  if (drawn.length) meshes.push(buildingsMesh(drawn));
  if (wet.length) meshes.push(waterMesh(wet));
  return packed(meshes, LAND_STEP, box);
}

// the bare ground from the land's heights, for the squares of the city larger than those
export function standInTile({ size, i, j, region, inCity }) {
  const land = landPart(region, GRID[0] - ORIGIN[0] + i * size, GRID[1] - ORIGIN[1] + j * size, size, outside(inCity));
  return land && packed([landMesh(land)], LAND_STEP, partBox(land.part));
}

// a square of the land round the city, with its south-west corner at (e, n) from ORIGIN
export function landTile({ size, e, n, region, inCity }) {
  const land = landPart(region, e, n, size, inCity);
  if (!land) return null;
  const [[, , low], [, , high]] = partBox(land.part);
  return { ...glb([landMesh(land)], LAND_STEP), layer: 'land', error: land.error, low, high };
}
