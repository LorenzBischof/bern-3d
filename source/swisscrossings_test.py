import math
import unittest
from pathlib import Path
import sys

import numpy as np
import shapely

sys.path.insert(0, str(Path(__file__).resolve().parent))
import swisscrossings as sc


class FakePhoto:
    def __init__(self, patches, bare=False):
        self._patches = patches
        self._bare = bare

    def stripes(self, line):
        return self._patches

    def is_bare(self, stripe):
        return self._bare


def crossing_skew_deg(polygons):
    mids = np.array([[p.centroid.x, p.centroid.y] for p in polygons])
    c0 = mids.mean(0)
    _, vec = np.linalg.eigh(np.cov((mids - c0).T))
    w = vec[:, 1]
    pts = np.array(polygons[len(polygons) // 2].exterior.coords[:-1])
    edges = np.diff(np.vstack([pts, pts[0]]), axis=0)
    v = edges[np.argmax(np.hypot(edges[:, 0], edges[:, 1]))]
    v = v / np.linalg.norm(v)
    return math.degrees(math.asin(min(abs(float(v @ w)), 1.0)))


class CrossingPlacementTest(unittest.TestCase):
    def test_car_clipped_stripes_do_not_tilt_course(self):
        # Road runs east-west (direction 0 deg); crossing goes straight north-south.
        # Two full 4 m stripes plus two car-clipped stubs shifted on opposite sides would
        # falsely fit a ~25 deg diagonal line if clipped stripes were used for the course.
        room = shapely.box(-10, -4, 10, 4)
        line = [(0.0, -4.5), (0.0, 4.5)]
        roads = [((0.0, 0.0), 0.0)]
        patches = [
            (np.array([-0.8, -1.5]), 0.0, 1.8),  # clipped on east side
            (np.array([0.0, -0.5]), 0.0, 4.0),   # full
            (np.array([0.0, 0.5]), 0.0, 4.0),    # full
            (np.array([0.8, 1.5]), 0.0, 1.6),    # clipped on west side
        ]
        stripes, from_photo = sc.place(line, roads, room, FakePhoto(patches), None)
        self.assertTrue(from_photo)
        self.assertLess(crossing_skew_deg(stripes), 2.0)
        # Centered on the two full stripes around x = 0
        self.assertLess(abs(np.mean([s.centroid.x for s in stripes])), 0.2)

    def test_clipped_stripes_ignored_when_four_full_stripes_exist(self):
        room = shapely.box(-10, -5, 10, 5)
        line = [(0.0, -5.5), (0.0, 5.5)]
        roads = [((0.0, 0.0), 0.0)]
        patches = [
            (np.array([-0.9, -2.5]), 0.0, 2.0),  # clipped
            (np.array([0.0, -1.5]), 0.0, 4.0),
            (np.array([0.0, -0.5]), 0.0, 4.0),
            (np.array([0.0, 0.5]), 0.0, 4.0),
            (np.array([0.0, 1.5]), 0.0, 4.0),
            (np.array([0.9, 2.5]), 0.0, 2.0),    # clipped
        ]
        stripes, _ = sc.place(line, roads, room, FakePhoto(patches), None)
        self.assertLess(crossing_skew_deg(stripes), 1.0)

    def test_collinear_refuge_island_sections_still_share_band(self):
        # Single road running east-west, split by a 2 m refuge island at y in [-1, 1].
        room = shapely.union(shapely.box(-10, -6, 10, -1), shapely.box(-10, 1, 10, 6))
        line = [(-2.6, -6.5), (2.6, 6.5)]
        roads = [((-1.4, -3.5), 0.0), ((1.4, 3.5), 0.0)]
        # South half has 5 skewed stripes (skew ~22 deg); north half is in shadow (no photo).
        patches = [(np.array([0.4 * y, y]), 0.0, 4.0) for y in (-5.0, -4.0, -3.0, -2.0, -1.5)]
        stripes, _ = sc.place(line, roads, room, FakePhoto(patches), None)
        north = [s for s in stripes if s.centroid.y > 1.0]
        self.assertGreaterEqual(len(north), 3)
        # North half inherits the south half's shared band skew
        self.assertGreater(crossing_skew_deg(north), 15.0)

    def test_v_junction_sections_keep_independent_bands(self):
        # Two differently angled roads separated by an island: south arm runs at 145 deg,
        # north arm runs east-west (0 deg) — 35 deg apart.
        south = shapely.box(-10, -7, 10, -1)
        north = shapely.box(-10, 1, 10, 7)
        room = shapely.union(south, north)
        line = [(-1.0, -7.5), (0.0, 0.0), (0.0, 7.5)]
        roads = [((-0.5, -4.0), 145.0), ((0.0, 4.0), 0.0)]
        # South arm has 5 stripes at 145 deg; north arm has 4 straight stripes at 0 deg.
        s_patches = [(np.array([-0.5 + 0.5 * (y + 4.0), y]), 145.0, 4.0) for y in (-6.0, -5.0, -4.0, -3.0, -2.0)]
        n_patches = [(np.array([0.0, y]), 0.0, 4.0) for y in (2.0, 3.0, 4.0, 5.0)]
        stripes, _ = sc.place(line, roads, room, FakePhoto(s_patches + n_patches), None)
        north_stripes = [s for s in stripes if s.centroid.y > 1.0]
        self.assertGreaterEqual(len(north_stripes), 4)
        # North arm stays straight across the east-west road instead of being dragged by south arm
        self.assertLess(crossing_skew_deg(north_stripes), 2.0)

    def test_staggered_island_sections_keep_independent_bands(self):
        # Same east-west road direction, but north crossing is staggered 3.5 m east of south.
        room = shapely.union(shapely.box(-10, -6, 10, -1), shapely.box(-10, 1, 10, 6))
        line = [(0.0, -6.5), (0.0, -1.0), (3.5, 1.0), (3.5, 6.5)]
        roads = [((0.0, -3.5), 0.0), ((3.5, 3.5), 0.0)]
        s_patches = [(np.array([0.0, y]), 0.0, 4.0) for y in (-5.0, -4.0, -3.0, -2.0)]
        n_patches = [(np.array([3.5, y]), 0.0, 4.0) for y in (2.0, 3.0, 4.0, 5.0)]
        stripes, _ = sc.place(line, roads, room, FakePhoto(s_patches + n_patches), None)
        south_x = np.mean([s.centroid.x for s in stripes if s.centroid.y < -1.0])
        north_x = np.mean([s.centroid.x for s in stripes if s.centroid.y > 1.0])
        self.assertLess(abs(south_x - 0.0), 0.3)
        self.assertLess(abs(north_x - 3.5), 0.3)


if __name__ == '__main__':
    unittest.main()
