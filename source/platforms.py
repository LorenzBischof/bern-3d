"""The railway platforms of tiles/platforms.json (swissplatforms.py) as swissground.py raises them out of the ground: with an upright
edge, and their surface at the height the laser scan has further in, where it isn't blurred with the track's."""
import json

import numpy as np
import shapely
from scipy.spatial import cKDTree

from swissdata import TILES

FILE = TILES / 'platforms.json'
CORE = 1.0        # m from the edge: from here on the scan's cells are the platform's alone
ROUND = 4.0       # m round a place whose middle height is taken, past stairs and benches
SMOOTH = 1.5      # m, the Gaussian's
CELLS = 24        # that it is taken over


def read(path=FILE):
    """The platforms' outlines and the paint on them, two lists of shapely areas."""
    rows = json.loads(path.read_text())
    area = lambda rings: shapely.make_valid(shapely.Polygon(rings[0], rings[1:]))
    return [area(row['outline']) for row in rows], [area(rings) for row in rows for rings in row['lines']]


def cells_in(area):
    """The middles of the scan's cells in an area."""
    west, south, east, north = np.floor(area.bounds)
    x, y = np.meshgrid(np.arange(west, east + 1) + 0.5, np.arange(south, north + 1) + 0.5)
    cells = np.column_stack([x.ravel(), y.ravel()])
    return cells[shapely.contains_xy(area, *cells.T)]


class Heights:
    """The height of a platform's surface at points on it."""

    def __init__(self, cells, heights):
        """`cells`: places in its core (LV95), and the ground's `heights` there."""
        # the middle one of those round each, a few thousand cells
        near = cKDTree(cells).query_ball_point(cells, ROUND)
        self.cells, self.heights = cells, np.array([np.median(heights[k]) for k in near])
        self.tree = cKDTree(cells)

    @classmethod
    def of(cls, area, ground):
        """From an area and the heights (`ground`, points -> m, NaN where unknown) on it, or None where there are none."""
        cells = cells_in(area)
        if not len(cells):
            return None
        deep = shapely.distance(shapely.boundary(area), shapely.points(cells))
        # a narrow platform's or a narrow end's deepest cells, where none is as deep as CORE
        around = cKDTree(cells).query_ball_point(cells, ROUND)
        core = deep >= np.minimum(CORE, 0.8 * np.array([deep[k].max() for k in around]))
        cells = cells[core]
        heights = ground(cells)
        known = np.isfinite(heights)
        return cls(cells[known], heights[known]) if known.sum() >= 3 else None

    def __call__(self, points):
        d, k = self.tree.query(points, min(CELLS, len(self.cells)))
        weight = np.exp(-(d ** 2 - d[:, :1] ** 2) / (2 * SMOOTH ** 2))   # from the nearest on, so that none is left without
        return (weight * self.heights[k]).sum(1) / weight.sum(1)


class Raised:
    """The platforms in a square and its margin, for ground_tin.Tin: their `area` and their surface's height."""

    def __init__(self, areas, ground):
        self.parts = [(area, heights) for area in areas if (heights := Heights.of(area, ground))]
        self.area = shapely.union_all([area for area, _ in self.parts])

    @property
    def made_from(self):
        return [self.area, *(v for _, h in self.parts for v in (h.cells, h.heights))]

    def heights(self, points):
        """The surface's height at the points on a platform or its edge, NaN at others."""
        out = np.full(len(points), np.nan)
        for area, heights in self.parts:
            on = shapely.contains_xy(shapely.buffer(area, 0.03), points[:, 0], points[:, 1])
            if on.any():
                out[on] = heights(points[on])
        return out
