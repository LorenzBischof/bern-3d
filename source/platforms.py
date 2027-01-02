"""The railway platforms of tiles/platforms.json (swissplatforms.py) as swissground.py raises them out of the ground: with an upright
edge, and a level surface that runs along the tracks beside them, whatever the laser scan sees there."""
import json
from typing import NamedTuple

import numpy as np
import shapely

from swissdata import TILES

FILE = TILES / 'platforms.json'
OFF = 0.3         # m from the platform's surface: a height of the terrain this far off it is something else's


class Heights:
    """The height of a platform's surface at points on it, from its edges along the tracks, `edges`: lines of (east, north, height),
    each about the same way along the platform. Straight across it, and level to the side with one edge only."""

    def __init__(self, edges):
        self.edges, self.lines = edges, np.array([shapely.linestrings(edge) for edge in edges])

    def __call__(self, points):
        lines, places = self.lines[:, None], shapely.points(points)
        weights = 1 / np.maximum(shapely.distance(lines, places), 0.01) ** 2
        heights = shapely.get_z(shapely.line_interpolate_point(lines, shapely.line_locate_point(lines, places)))
        return (weights * heights).sum(0) / weights.sum(0)


class Way(NamedTuple):
    """Stairs or a ramp in a platform or beside it, `down` m to an underpass from the middle of its `top` to that of its `foot`."""
    area: shapely.Geometry
    top: np.ndarray
    foot: np.ndarray
    down: float


class Platform(NamedTuple):
    area: shapely.Geometry
    edges: list    # as Heights takes them
    stairs: list = []
    ramps: list = []
    step: float = 0.0   # m over the track's bed


def read(path=FILE):
    """The platforms, and the areas of the paint on them."""
    def area(rings):
        return shapely.make_valid(shapely.Polygon(rings[0], rings[1:]))

    def ways(rows):
        return [Way(shapely.Polygon(way['outline']), np.array(way['top']), np.array(way['foot']), way['down']) for way in rows]
    rows = json.loads(path.read_text())
    platforms = [Platform(area(row['outline']), [np.array(edge) for edge in row['edges']], ways(row['stairs']), ways(row['ramps']), row['step']) for row in rows]
    return platforms, [area(rings) for row in rows for rings in row['lines']]


def cells_in(area):
    """The middles of the scan's cells in an area."""
    west, south, east, north = np.floor(area.bounds)
    x, y = np.meshgrid(np.arange(west, east + 1) + 0.5, np.arange(south, north + 1) + 0.5)
    cells = np.column_stack([x.ravel(), y.ravel()])
    return cells[shapely.contains_xy(area, *cells.T)]


class Raised:
    """The platforms in a square and its margin, for ground_tin.Tin: their `area` without the `ramps`, which are the ground's, and their
    surface's height."""

    def __init__(self, platforms):
        self.parts, self.steps = [(p.area, Heights(p.edges)) for p in platforms], [p.step for p in platforms]
        self.stairs, self.ramps = ([(way, heights) for p, (_, heights) in zip(platforms, self.parts) for way in getattr(p, kind)] for kind in ('stairs', 'ramps'))
        self.ramp_area = shapely.union_all([way.area for way, _ in self.ramps])
        self.area = shapely.difference(shapely.union_all([p.area for p in platforms]), self.ramp_area)

    @property
    def made_from(self):
        return [self.area, np.array(self.steps), *(edge for _, heights in self.parts for edge in heights.edges), *(np.array([*way.top, *way.foot, way.down]) for way, _ in self.ramps)]

    def heights(self, points):
        """The surface's height at the points on a platform or its edge, NaN at others."""
        out = np.full(len(points), np.nan)
        for area, heights in self.parts:
            on = shapely.contains_xy(shapely.buffer(area, 0.03), points[:, 0], points[:, 1])
            if on.any():
                out[on] = heights(points[on])
        return out

    @staticmethod
    def down(ways, points, heights):
        """The `heights` at the points, and on the `ways` (self.stairs or self.ramps) those of their slope down from the platform."""
        heights = heights.copy()
        for way, platform in ways:
            on = np.flatnonzero(shapely.dwithin(way.area, shapely.points(points), 0.03))
            if len(on):
                along = way.foot - way.top
                heights[on] = platform(points[on]) - way.down * np.clip((points[on] - way.top) @ along / (along @ along), 0, 1)
        return heights

    def over(self, heights, centres):
        """The terrain's `heights` at its cells' `centres` with those of the tracks' bed on platforms where it has a pit or a roof,
        or nothing: what is beside them is filled from there, and that is mostly the tracks."""
        at = centres.reshape(-1, 2)
        mine, bed = self.heights(at), np.full(len(at), np.nan)
        for (area, _), step in zip(self.parts, self.steps):
            on = shapely.contains_xy(shapely.buffer(area, 0.03), at[:, 0], at[:, 1])
            bed[on] = mine[on] - step
        mine, bed = mine.reshape(heights.shape), bed.reshape(heights.shape)
        return np.where(np.isfinite(mine) & ~(np.abs(heights - mine) < OFF), bed, heights)
