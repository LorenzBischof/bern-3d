"""Tests for source/streetfurniture.py: what a bench's and a bike parking's tags say, and how they are drawn from it."""
import math
import unittest

import numpy as np
import shapely

import attractions
from streetfurniture import (BENCH_LENGTH, GREEN, METAL, WOOD, Things, bearing, bench, colour, kind_of, number, rows_in,
                             thing)


class Flat:
    def heights(self, points):
        return np.full(len(points), 500.0)


def drawn(kind, tags, shape=None, a=0.0):
    T = Things(Flat())
    T.middle = 500.0
    thing(T, kind, 0.0, 0.0, a, tags, shape)
    return [np.array([p for _, ring in surfaces for p in ring]) for surfaces, _ in T.parts]


class TagsTest(unittest.TestCase):
    def test_bearing(self):
        for text, degrees in (('0', 0), ('177', 177), ('360', 0), ('NW', 315), ('nne', 22.5), (None, None),
                              ('both', None), ('67-292', None), ('north', None)):
            self.assertEqual(bearing(text), degrees, text)

    def test_number(self):
        for text, value in (('4', 4), ('2.5', 2.5), ('2 m', 2), ('0', None), ('many', None), ('-1', None), (None, None)):
            self.assertEqual(number(text), value, text)

    def test_colour(self):
        for tags, value in (({}, GREEN), ({'colour': 'Green'}, GREEN), ({'colour': '#99BBAA'}, (0x99, 0xbb, 0xaa)), ({'colour': '#abc'}, (0xaa, 0xbb, 0xcc)),
                            ({'colour': 'dark_green', 'material': 'metal'}, (62, 90, 80)),
                            ({'colour': 'rainbow', 'material': 'metal'}, METAL), ({'material': 'plastic'}, GREEN),
                            ({'material': 'concrete;wood'}, attractions.CONCRETE),
                            ({'material': 'concrete', 'surface': 'wood'}, WOOD)):
            self.assertEqual(colour(tags), value, tags)

    def test_bench(self):
        self.assertEqual(bench({}), (BENCH_LENGTH, True, None, GREEN))
        self.assertEqual(bench({}, line=True)[3], attractions.CONCRETE)
        self.assertEqual(bench({'backrest': 'no', 'seats': '2'})[:2], (0.9, False))
        self.assertEqual(bench({'backrest': 'wall', 'seats': '2', 'length': '3 m'})[:2], (3, False))
        self.assertAlmostEqual(bench({'seats': '4'})[0], BENCH_LENGTH)

    def test_kind(self):
        self.assertEqual(kind_of({'amenity': 'bench', 'level': '2'}), 'bench')
        self.assertIsNone(kind_of({'amenity': 'bench', 'layer': '-2'}))
        for kind in ('wall_loops', 'shed', 'building', 'lockers', 'floor', 'floor;handlebar_holder'):
            self.assertIsNone(kind_of({'amenity': 'bicycle_parking', 'bicycle_parking': kind}))
        self.assertEqual(kind_of({'amenity': 'bicycle_parking', 'bicycle_parking': 'wide_stands'}, outline=True), 'bicycle_parking')
        self.assertEqual(kind_of({'amenity': 'bicycle_parking'}), 'bicycle_parking')
        self.assertIsNone(kind_of({'amenity': 'bicycle_parking'}, outline=True))
        self.assertEqual(kind_of({'amenity': 'waste_basket', 'layer': '-1'}), 'waste_basket')


class DrawingTest(unittest.TestCase):
    def test_sitter_faces_the_direction(self):
        for text, way in (('N', (0, 1)), ('90', (1, 0)), ('SW', (-math.sqrt(0.5), -math.sqrt(0.5)))):
            _, back = drawn('bench', {'direction': text}, a=1.0)
            np.testing.assert_allclose(back[:, :2].mean(0), np.array(way) * -0.22, atol=1e-6)

    def test_no_backrest(self):
        self.assertEqual(len(drawn('bench', {'backrest': 'no'})), 1)

    def test_line(self):
        line = shapely.LineString([(0, 0), (4, 0), (4, 3)])
        seat = drawn('bench', {'backrest': 'no'}, line)
        flat = shapely.union_all([shapely.MultiPoint(p[:, :2]).convex_hull for p in seat])
        self.assertAlmostEqual(flat.area, 7 * 0.45, places=5)   # the pieces meet without a gap or an overlap
        # the back on the right of the road's direction, whichever way the bench is drawn
        for ends in ([(0, 0), (2, 0)], [(2, 0), (0, 0)]):
            _, back = drawn('bench', {}, shapely.LineString(ends), a=0.6)
            self.assertAlmostEqual(back[:, 1].mean(), -0.22)

    def test_ring_has_its_back_inside(self):
        ring = shapely.Point(0, 0).buffer(1).exterior
        for line in (ring, ring.reverse()):
            parts = drawn('bench', {}, shapely.LineString(line.coords))
            back = np.vstack(parts[len(parts) // 2:])
            self.assertLess(np.hypot(back[:, 0], back[:, 1]).max(), 0.85)

    def test_stands_in_an_outline(self):
        strip = shapely.box(0, 0, 10, 2)
        places, a = rows_in(strip, 5)
        np.testing.assert_allclose(sorted(e for e, _ in places), (1, 3, 5, 7, 9))
        self.assertAlmostEqual(math.sin(a), 0)
        self.assertEqual(len(rows_in(strip, None)[0]), 12)
        self.assertEqual(len(rows_in(strip, 20)[0]), 20)   # closer, as a second row has no room
        double = rows_in(shapely.box(0, 0, 10, 4), 20)[0]
        self.assertEqual({round(n, 6) for _, n in double}, {1, 3})
        corner = shapely.Polygon([(0, 0), (10, 0), (10, 10), (8, 10), (8, 2), (0, 2)])
        places = rows_in(corner, 6)[0]
        self.assertEqual(len(places), 6)
        self.assertTrue(all(corner.distance(shapely.Point(p)) < 1e-6 for p in places))

    def test_stands_at_a_point(self):
        middles = [part[:, 0].mean() for part in drawn('bicycle_parking', {})]
        np.testing.assert_allclose(middles, (-1.6, -0.8, 0, 0.8, 1.6), atol=1e-6)
        self.assertEqual(len(drawn('bicycle_parking', {'capacity': '11'})), 6)
        self.assertEqual(len(drawn('bicycle_parking', {'capacity': '200'})), 25)


if __name__ == '__main__':
    unittest.main()
