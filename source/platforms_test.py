"""Tests of the railway platforms' heights (platforms.py) and of their edge in the ground (ground_tin.py); no data is needed:

    python3 -m unittest discover -s source -p '*_test.py'"""
import unittest
from unittest import mock

import numpy as np
import shapely

import ground_cache
from ground_tin import Tin
from platforms import Heights, Raised
from swissdata import Grid

PLATFORM = shapely.box(20, 10, 80, 16)
HIGH = 0.5


def blurred(points):
    """The ground as the scan has it: the platform's edge a bank of 2 m, and a pit where stairs go down."""
    d = np.where(shapely.contains_xy(PLATFORM, *points.T), 1, -1) * shapely.distance(shapely.boundary(PLATFORM), shapely.points(points))
    z = 500 + HIGH * np.clip((d + 1) / 2, 0, 1)
    return np.where(shapely.contains_xy(shapely.box(48, 12, 53, 14), *points.T), 497, z)


class Platforms(unittest.TestCase):
    def test_level_to_its_edge_and_over_stairs(self):
        heights = Heights.of(PLATFORM, blurred)
        for at in ((20, 13), (50, 10), (50, 13), (80, 16)):
            self.assertAlmostEqual(heights(np.array([at], float))[0], 500 + HIGH, delta=0.06, msg=str(at))

    def test_a_narrow_one(self):
        self.assertIsNotNone(Heights.of(shapely.box(0, 0, 30, 1.2), lambda p: np.full(len(p), 500.0)))

    def test_no_height_without_ground(self):
        self.assertIsNone(Heights.of(PLATFORM, lambda p: np.full(len(p), np.nan)))

    def test_an_upright_edge_without_any_street(self):
        self.upright({})

    def test_an_upright_edge_beside_a_sidewalk(self):
        self.upright({'sidewalk': [[[(15, 2), (85, 2), (85, 20), (15, 20), (15, 2)]]]})

    def upright(self, areas):
        e, n = np.meshgrid(np.arange(-20, 121) + 0.5, np.arange(-20, 61) + 0.5)
        ground = Grid.of(-19.5, -19.5, 1, blurred(np.column_stack([e.ravel(), n.ravel()])).reshape(e.shape))
        class Street:
            z = mask = np.zeros((ground.h, ground.w), bool)
            def at(self, points):
                return np.full(len(points), np.nan)
        with mock.patch.object(ground_cache, 'kept', lambda script, name, made_from, make: make()):
            tin = Tin(ground, areas, (0, 0, 100, 40), Street(), (-20, -20, 120, 60), [], platforms=Raised([PLATFORM], ground.at_many))
        corners, triangles, tops = tin.mesh()
        edge = corners[(abs(corners[:, 1] - 10) < 0.02) & (corners[:, 0] > 25) & (corners[:, 0] < 75)]
        self.assertAlmostEqual(edge[:, 2].max(), 500 + HIGH, delta=0.06)
        self.assertLess(np.sort(edge[:, 2])[len(edge) // 4], 500.05)   # the bed goes up to its foot
        self.assertGreater(len(triangles), tops)


if __name__ == '__main__':
    unittest.main()
