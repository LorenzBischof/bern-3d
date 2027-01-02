"""Tests of the ground at walls (ground_walls.py) and of its step there (ground_tin.py); no data is needed:

    python3 -m unittest discover -s source -p '*_test.py'"""
import unittest
from unittest import mock

import numpy as np
import shapely
from scipy.ndimage import median_filter

import ground_cache
from ground_tin import Tin
from ground_walls import Walled
from swissdata import Grid
from wall_tops import Tops

FOOT, WIDTH, HIGH = 20.4, 0.3, 5.0
WALL = shapely.box(10, FOOT, 90, FOOT + WIDTH)   # a street south of it at 500 m, a garden north of it


class Street:
    def __init__(self, grid):
        self.z = self.mask = np.zeros((grid.h, grid.w), bool)

    def at(self, points):
        return np.full(len(points), np.nan)


def terrain(walls, buildings=(), tops=None):
    """A step of HIGH as the terrain's cells have it: the row that the wall cuts is between."""
    n = np.arange(-20, 61)
    z = np.repeat(np.select([n < 20, n == 20], [500, 500 + HIGH / 2], 500 + HIGH)[:, None], 141, 1)
    z[:, (np.arange(-20, 121) < 10) | (np.arange(-20, 121) >= 90)] = 500
    return Walled(Grid.of(-19.5, -19.5, 1, median_filter(z, 3)), z, np.ones(z.shape, bool), walls, buildings, tops)


class Walls(unittest.TestCase):
    def test_each_side_keeps_its_height(self):
        ground = terrain([WALL])
        self.assertAlmostEqual(ground.at_many([(50, FOOT - 0.3)])[0], 500, delta=0.05)
        self.assertAlmostEqual(ground.at_many([(50, FOOT + WIDTH + 0.3)])[0], 500 + HIGH, delta=0.05)

    def test_not_over_the_walls_top(self):
        ground = terrain([WALL], tops=Tops([(WALL, [([0, WALL.length], [500 + HIGH - 0.4] * 2)])]))
        edge, behind, foot = ground.at_many([(50, FOOT + WIDTH), (50, FOOT + WIDTH + 3), (50, FOOT - 0.3)])
        self.assertAlmostEqual(edge, 500 + HIGH - 0.4, delta=0.01)
        self.assertAlmostEqual(behind, 500 + HIGH, delta=0.05)
        self.assertAlmostEqual(foot, 500, delta=0.05)

    def test_no_trench_where_the_top_is_measured_under_the_foot(self):
        ground = terrain([WALL], tops=Tops([(WALL, [([0, WALL.length], [498, 498])])]))
        np.testing.assert_allclose(ground.at_many([(50, FOOT), (50, FOOT + WIDTH)]), 500, atol=0.05)

    def test_not_over_the_top_of_a_wall_with_a_house_at_its_foot(self):
        ground = terrain([WALL], [shapely.box(0, FOOT - 8, 100, FOOT)], Tops([(WALL, [([0, WALL.length], [502, 502])])]))
        self.assertAlmostEqual(ground.at_many([(50, FOOT + WIDTH)])[0], 502, delta=0.01)

    def test_only_a_wall_between_two_heights_rises(self):
        ground = terrain([WALL, shapely.box(10, 0, 90, 0.3)])
        foot, = ground.rises()
        self.assertLess(foot.distance(shapely.LineString([(12, FOOT + WIDTH), (88, FOOT + WIDTH)])), 0.01)
        self.assertGreater(foot.bounds[1], FOOT - 0.01)

    def test_a_house_is_not_seen_through(self):
        ground = terrain([], [shapely.box(0, FOOT - 2, 100, FOOT + 2)])
        self.assertAlmostEqual(ground.at_many([(50, FOOT - 2)])[0], 500, delta=0.05)

    def test_between_a_wall_and_a_house_it_is_as_at_the_foot(self):
        # the platform's corner tower, behind its wall: no ground is beside the point
        ground = terrain([WALL], [shapely.box(40, FOOT + WIDTH, 60, FOOT + 8)])
        self.assertAlmostEqual(ground.at_many([(50, FOOT + WIDTH)])[0], 500, delta=0.05)

    def test_upright_and_straight(self):
        ground = terrain([WALL])
        with mock.patch.object(ground_cache, 'kept', lambda script, name, made_from, make: make()):
            tin = Tin(ground, {}, (0, 0, 100, 40), Street(ground), (-20, -20, 120, 60), [], walls=ground.rises())
        corners, triangles, tops = tin.mesh()
        self.assertGreater(len(triangles), tops)
        at = corners[(abs(corners[:, 1] - FOOT - WIDTH) < 0.02) & (corners[:, 0] > 20) & (corners[:, 0] < 80)]
        high = at[:, 2] > 500 + HIGH / 2
        self.assertLess(np.ptp(at[high, 2]), 0.05)
        self.assertLess(np.ptp(at[~high, 2]), 0.1)
        self.assertGreater(at[high, 2].min() - at[~high, 2].max(), HIGH - 0.1)
        # no hole: every side of a triangle within the square is one of another, in the other direction
        self.assertEqual(self.open_sides(corners, triangles, tops), 0)

    def test_a_line_with_the_bends_of_a_top_keeps_its_ends(self):
        tops = Tops([(WALL, [(np.array([0.3, 38.39, 38.41, 80.3]), np.array([505, 505, 503, 503]))])])
        line = shapely.LineString([(10, FOOT + WIDTH), (30, FOOT + WIDTH), (90 - 5e-4, FOOT + WIDTH), (90, FOOT + WIDTH)])
        bent = tops.with_bends(line)
        self.assertEqual((bent.coords[0], bent.coords[-1], len(bent.coords)), (line.coords[0], line.coords[-1], 5))
        self.assertTrue(tops.with_bends(WALL.exterior).is_closed)

    def test_not_over_a_gate_in_its_top(self):
        # along the north side from (10, FOOT + WIDTH): 4 m from east 48.1 on that are 1.5 m lower
        lines = [(np.array([0.3, 38.39, 38.41, 42.39, 42.41, 80.3]), 500 + HIGH - np.array([0, 0, 1.5, 1.5, 0, 0]))]
        ground = terrain([WALL], tops=Tops([(WALL, lines)]))
        with mock.patch.object(ground_cache, 'kept', lambda script, name, made_from, make: make()):
            corners, triangles, tops = Tin(ground, {}, (0, 0, 100, 40), Street(ground), (-20, -20, 120, 60), [], walls=ground.rises()).mesh()
        self.assertEqual(self.open_sides(corners, triangles, tops), 0)
        edge = corners[(abs(corners[:, 1] - FOOT - WIDTH) < 0.02) & (corners[:, 2] > 502)]
        edge = edge[np.argsort(edge[:, 0])]
        east = np.arange(30, 70, 0.05)
        east = east[(abs(east - 48.1) > 0.1) & (abs(east - 52.1) > 0.1)]
        over = np.interp(east, edge[:, 0], edge[:, 2]) - ground.tops.at(np.column_stack([east, np.full(len(east), FOOT + WIDTH)]))
        self.assertLess(over.max(), 0.05)

    def open_sides(self, corners, triangles, tops):
        """The sides of the top between two different heights that no upright face joins."""
        at = np.round(corners * 1000).astype(int)
        faces = {frozenset(map(tuple, at[[a, b]])) for t in triangles[tops:] for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))}
        sides = {}
        for t in triangles[:tops]:
            for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
                sides.setdefault(frozenset((tuple(at[a, :2]), tuple(at[b, :2]))), []).append((a, b))
        missing = 0
        for pair in sides.values():
            levels = {frozenset(map(tuple, at[[a, b]])) for a, b in pair}
            if len(levels) > 1:
                missing += not levels & faces
        return missing


if __name__ == '__main__':
    unittest.main()
