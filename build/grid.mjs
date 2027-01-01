// Where the city's squares are, for the build's modules.

// the tileset's origin (LV95, east and north in m): the grid's own, in Bern
export const ORIGIN = [2600000, 1200000];
// the quadtree's squares are counted from here, south-west of all of Switzerland, on whole km
export const GRID = [2400000, 1000000];

// The south-west corner of a square of 1 km (E-N, as its files are named) in m from ORIGIN.
export const cornerOf = (name) => name.split('-').map((km, i) => km * 1000 - ORIGIN[i]);

// the square of 1 km (E-N) a point is in, in m from ORIGIN, and whether it is one of `names` (a Set)
export const squareOf = ([x, y]) => `${Math.floor((x + ORIGIN[0]) / 1000)}-${Math.floor((y + ORIGIN[1]) / 1000)}`;
export const inSquares = (names) => (e, n) => names.has(squareOf([e, n]));
