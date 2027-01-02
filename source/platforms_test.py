"""Tests of the railway platforms' heights (platforms.py) and of their edge in the ground (ground_tin.py); no data is needed:

    python3 -m unittest discover -s source -p '*_test.py'"""
import unittest
from unittest import mock

import numpy as np
import shapely

import ground_cache
from ground_tin import Tin
from platforms import Heights, Platform, Raised, Way
from swissdata import Grid

PLATFORM = shapely.box(20, 10, 80, 16)
HIGH = 0.5


def blurred(points):
    """The ground as the scan has it: the platform's edge a bank of 2 m, and a pit where stairs go down."""
    d = np.where(shapely.contains_xy(PLATFORM, *points.T), 1, -1) * shapely.distance(shapely.boundary(PLATFORM), shapely.points(points))
    z = 500 + HIGH * np.clip((d + 1) / 2, 0, 1)
    return np.where(shapely.contains_xy(shapely.box(48, 12, 53, 14), *points.T), 497, z)


# its edge along the track
EDGE = np.array([(20, 10, 500 + HIGH), (80, 10, 500 + HIGH)], float)


class Platforms(unittest.TestCase):
    def test_level_across_and_past_its_edges_ends(self):
        heights = Heights([np.array([(20, 10, 500.0), (80, 10, 500.6)])])
        np.testing.assert_allclose(heights(np.array([(20, 10), (50, 10), (50, 16), (80, 13), (90, 13)], float)), [500, 500.3, 500.3, 500.6, 500.6])

    def test_between_two_edges(self):
        heights = Heights([EDGE, EDGE + (0, 6, 0.1)])
        low, middle, high = heights(np.array([(50, 10), (50, 13), (50, 16)], float)) - 500 - HIGH
        self.assertAlmostEqual(low, 0, delta=1e-4)
        self.assertAlmostEqual(middle, 0.05, delta=1e-4)
        self.assertAlmostEqual(high, 0.1, delta=1e-4)

    def test_the_terrain_without_stairwells_and_roofs(self):
        raised = Raised([Platform(PLATFORM, [EDGE], step=HIGH)])
        at = np.array([[(50, 12), (51, 12), (52, 12), (50, 5)]], float)
        heights = np.array([[497, np.nan, 500.45, 497]])
        np.testing.assert_allclose(raised.over(heights, at), [[500, 500, 500.45, 497]])

    def test_stairs_go_down(self):
        stairs = Way(shapely.box(40, 12, 50, 14), np.array([40.0, 13]), np.array([50.0, 13]), 3)
        raised = Raised([Platform(PLATFORM, [EDGE], [stairs])])
        at = np.array([(39, 13), (41, 13), (45, 13), (49, 13)], float)
        np.testing.assert_allclose(raised.down(raised.stairs, at, raised.heights(at)), 500 + HIGH - np.array([0, 0.3, 1.5, 2.7]))

    def test_an_upright_edge_without_any_street(self):
        self.upright({})

    def test_an_upright_edge_beside_a_sidewalk(self):
        self.upright({'sidewalk': [[[(15, 2), (85, 2), (85, 20), (15, 20), (15, 2)]]]})

    def test_a_ramp_between_upright_sides(self):
        self.ramp({})

    def test_a_ramp_where_the_survey_has_a_sidewalk_at_a_street(self):
        ring = lambda *box: [shapely.get_coordinates(shapely.box(*box)).tolist()]
        self.ramp({'street': [ring(10, 16, 90, 24)], 'sidewalk': [ring(15, 8, 85, 16)]})

    def ramp(self, areas):
        ramp = Way(shapely.box(30, 12, 60, 14), np.array([30.0, 13]), np.array([60.0, 13]), 3)
        tin = self.tin(areas, Platform(PLATFORM, [EDGE], ramps=[ramp]))
        corners, triangles, tops = tin.mesh()
        middles = corners[triangles[:tops]].mean(1)
        on = shapely.contains_xy(shapely.box(31, 12, 59, 14), *middles[:, :2].T)
        beside = shapely.contains_xy(shapely.box(31, 10.2, 59, 11.9), *middles[:, :2].T)
        covered = shapely.area(shapely.polygons(corners[triangles[:tops], :2]))
        self.assertAlmostEqual(covered[on].sum(), 28 * 2, delta=4)
        self.assertTrue(beside.any())
        np.testing.assert_allclose(middles[on, 2], 500 + HIGH - (middles[on, 0] - 30) / 10, atol=0.05)
        np.testing.assert_allclose(middles[beside, 2], 500 + HIGH, atol=0.05)

    def tin(self, areas, platform):
        e, n = np.meshgrid(np.arange(-20, 121) + 0.5, np.arange(-20, 61) + 0.5)
        ground = Grid.of(-19.5, -19.5, 1, blurred(np.column_stack([e.ravel(), n.ravel()])).reshape(e.shape))
        class Street:
            z = mask = np.zeros((ground.h, ground.w), bool)
            def at(self, points):
                return np.full(len(points), np.nan)
        with mock.patch.object(ground_cache, 'kept', lambda script, name, made_from, make: make()):
            return Tin(ground, areas, (0, 0, 100, 40), Street(), (-20, -20, 120, 60), [], platforms=Raised([platform]))

    def upright(self, areas):
        corners, triangles, tops = self.tin(areas, Platform(PLATFORM, [EDGE])).mesh()
        edge = corners[(abs(corners[:, 1] - 10) < 0.02) & (corners[:, 0] > 25) & (corners[:, 0] < 75)]
        self.assertAlmostEqual(edge[:, 2].max(), 500 + HIGH, delta=0.06)
        self.assertLess(np.sort(edge[:, 2])[len(edge) // 4], 500.05)   # the bed goes up to its foot
        self.assertGreater(len(triangles), tops)


if __name__ == '__main__':
    unittest.main()
