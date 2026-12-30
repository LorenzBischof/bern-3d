"""Tests for source/street_items.py, the small street items' shapes and what decides them, and for source/scanitems.py, what
the laser scan measures of them."""
import math
import unittest

import numpy as np
import shapely

import street_items
from scanitems import fits, table
from street_items import ANTHRACITE, GALVANISED, SIGN_RED, SIGN_YELLOW, STONE, WHITE, Item, hang, kind_of, single, walls_of
from streetfurniture import Things, placed


class Slope:
    """Ground that rises `by` m a metre to the east."""
    def __init__(self, by=0.0):
        self.by = by

    def heights(self, points):
        return 500.0 + self.by * np.asarray(points, float)[:, 0]


def drawn(kind, tags=None, shape=None, a=0.0, by=0.0, turned=None, on_lamp=False, **known):
    """The parts of an item at (0, 0), as (its faces, colour), heights over 500 m."""
    T = Things(Slope(by))
    item = Item(kind, 0.0, 0.0, a, tags or {}, shape, **known)
    item.turned, item.on_lamp = turned or item.turned, on_lamp
    if not placed(T, 0.0, 0.0, street_items.draw, item):
        raise AssertionError('not placed')
    return [([np.array(ring) - (0, 0, 500) for _, ring in surfaces], colour) for surfaces, colour in T.parts]


def corners(parts):
    return np.concatenate([ring for faces, _ in parts for ring in faces])


KINDS = ('bollard', 'lift_gate', 'guidepost', 'board', 'billboard', 'poster_box', 'column', 'flagpole', 'street_cabinet', 'bike_share',
         'table_tennis', 'swing', 'basketswing', 'slide', 'seesaw', 'springy', 'sandpit')


class KindTest(unittest.TestCase):
    def test_kinds(self):
        for tags, kind in (({'barrier': 'bollard'}, 'bollard'), ({'leisure': 'pitch', 'sport': 'table_tennis'}, 'table_tennis'),
                           ({'man_made': 'advertising', 'advertising': 'billboard'}, 'billboard'),
                           ({'playground': 'structure'}, None), ({'playground': 'climbingframe'}, None), ({'tourism': 'artwork'}, None),
                           ({'information': 'board', 'level': '-1'}, None), ({'information': 'board', 'level': '0'}, 'board'),
                           ({'sport': 'table_tennis', 'indoor': 'yes'}, None),
                           ({'amenity': 'bicycle_rental', 'operator': 'PubliBike AG'}, 'bike_share'),
                           ({'amenity': 'bicycle_rental', 'operator': 'carvelo2go'}, None),
                           ({'amenity': 'bicycle_rental', 'operator': 'PubliBike', 'opening_hours': 'closed'}, None)):
            self.assertEqual(kind_of(tags), kind, tags)

    def test_a_thing_mapped_twice_is_drawn_once(self):
        items = [('table_tennis', 0, 0, False), ('table_tennis', 1, 0, True), ('table_tennis', 3, 0, False),
                 ('bollard', 1, 0, False), ('bollard', 1.2, 0, False), ('bollard', 2.2, 0, False)]
        self.assertEqual(single(items), [1, 2, 3, 5])   # the table with an outline stays


class KnownTest(unittest.TestCase):
    """The order in which a thing's place, size and direction are taken: tag, outline, scan, the usual."""
    FOUND = {'at': [0.3, 0.1], 'along': 170, 'length': 2.0, 'top': 3.0}

    def test_scan(self):
        item = Item('street_cabinet', 0, 0, 0.0, {}, found=self.FOUND)
        self.assertEqual((item.e, item.n, item.length, item.height, item.sized, item.turned), (0.3, 0.1, 2.0, 3.0, 'scan', 'scan'))
        self.assertAlmostEqual(item.a, math.radians(350))   # the way round nearer to the road's

    def test_tag_before_scan(self):
        item = Item('billboard', 0, 0, 0.0, {'height': '4 m'}, found=self.FOUND, bearing=90)
        self.assertEqual((item.height, item.sized, item.turned), (4, 'tag', 'tag'))
        self.assertAlmostEqual(item.at(0, 1)[0], 1.3)   # it faces east

    def test_only_an_axis(self):
        item = Item('billboard', 0, 0, 0.0, {}, found={'along': 20})
        self.assertEqual((item.e, item.length, item.sized, item.turned), (0, None, 'usual', 'scan'))

    def test_outline(self):
        item = Item('street_cabinet', 0, 0, 0.1, {}, shapely.box(-0.3, -1, 0.3, 1))
        self.assertEqual((item.length, item.width, item.sized), (2, 0.6, 'outline'))
        self.assertAlmostEqual(abs(math.sin(item.a)), 1)

    def test_an_arm_is_square_to_the_road(self):
        for known in ({'found': {'along': 90, 'length': 5}}, {'shape': shapely.LineString([(0, 0), (0, 5)])}):
            self.assertAlmostEqual(math.sin(Item('lift_gate', 0, 0, 0.1, {}, **known).a), 0)

    def test_on_a_wall(self):
        walls = walls_of([shapely.box(0, 0, 10, 10)])
        near, far = Item('billboard', 5, -0.3, 1.0, {}), Item('billboard', 5, -2, 1.0, {})
        hang(near, walls)
        self.assertEqual(near.turned, 'wall')
        np.testing.assert_allclose((near.e, near.n), (5, -0.06))
        np.testing.assert_allclose(near.at(0, 1), (5, -1.06))   # away from the house
        hang(far, walls)
        self.assertEqual(far.turned, 'assumed')
        far.tags = {'support': 'wall_mounted'}
        hang(far, walls)
        self.assertEqual(far.turned, 'wall')


class ShapeTest(unittest.TestCase):
    def test_every_part_is_a_closed_body(self):
        for kind in KINDS:
            for turned, on_lamp in ((None, False), ('wall', True)):
                for faces, _ in drawn(kind, by=0.05, a=0.7, turned=turned, on_lamp=on_lamp):
                    middle = np.mean(np.concatenate(faces), 0)
                    volume = sum(np.dot(ring[0] - middle, np.cross(ring[i] - middle, ring[i + 1] - middle))
                                 for ring in faces for i in range(1, len(ring) - 1))
                    self.assertGreater(volume, 0, kind)   # its faces look outwards

    def test_stands_on_the_ground(self):
        for kind in KINDS:
            low = corners(drawn(kind, by=0.1, a=0.4))
            self.assertLess((low[:, 2] - 0.1 * low[:, 0]).min(), -0.1, kind)

    def test_bollards(self):
        for tags, top, reach, colour in (({}, 0.9, 0.09, GALVANISED), ({'bollard': 'rising'}, 0.8, 0.1375, GALVANISED),
                                         ({'bollard': 'removable', 'material': 'plastic'}, 1.0, 0.065, ANTHRACITE),
                                         ({'material': 'stone', 'height': '0.5'}, 0.5, 0.17, STONE)):
            body, *band = drawn('bollard', tags)
            self.assertAlmostEqual(corners([body])[:, 2].max(), top)
            self.assertAlmostEqual(corners([body])[:, 0].max(), reach)
            self.assertEqual((body[1], [c for _, c in band]), (colour, [] if colour == STONE else [WHITE]))

    def test_arm_across_the_road(self):
        points = corners(drawn('lift_gate', a=0.0))
        self.assertGreater(np.ptp(points[:, 1]), 3.5)
        self.assertLess(np.ptp(points[:, 0]), 0.5)

    def test_signpost_points_where_the_map_says(self):
        pole, east, south = drawn('guidepost', {'direction_east': 'Bern', 'direction_south': 'Thun', 'hiking': 'yes'})
        self.assertGreater(corners([east])[:, 0].max(), 0.5)
        self.assertLess(corners([south])[:, 1].min(), -0.5)
        self.assertEqual(east[1], SIGN_YELLOW)
        _, only = drawn('guidepost', bearing=90)
        self.assertGreater(corners([only])[:, 0].max(), 0.5)
        self.assertEqual(drawn('guidepost', {'bicycle': 'yes'})[1][1], SIGN_RED)
        self.assertEqual(len(drawn('guidepost', on_lamp=True)), 2)   # the lamp is its pole

    def test_sides(self):
        self.assertEqual(len(drawn('billboard')) + 1, len(drawn('billboard', {'sides': '2'})))
        self.assertEqual(len(drawn('poster_box', turned='wall')), 2)   # the box and one poster, no legs

    def test_sign_across_the_road(self):
        points = corners(drawn('bike_share', a=0.0))
        self.assertAlmostEqual(np.ptp(points[:, 1]), street_items.STELE[0])

    def test_slide_goes_down(self):
        line = shapely.LineString([(0, 0), (3, 0)])
        for shape, by, foot in ((line, 0.0, 3), (line, 0.5, 0), (line.reverse(), 0.0, 0)):
            chute = corners(drawn('slide', shape=shape, by=by)[:1])
            lowest = chute[np.argmin(chute[:, 2])]
            self.assertAlmostEqual(lowest[0], foot, msg=(shape, by))
        self.assertEqual(len(drawn('slide', shape=line, by=0.5)), 3)   # down the slope, without a ladder

    def test_slide_over_a_mound(self):
        class Mound(Slope):
            def heights(self, points):
                return 500.0 + np.maximum(0, 2 - abs(np.asarray(points, float)[:, 0] - 3))
        T = Things(Mound())
        placed(T, 0.0, 0.0, street_items.draw, Item('slide', 0.0, 0.0, 0.0, {}, shapely.LineString([(0, 0), (6, 0)])))
        steel = np.concatenate([ring for surfaces, _ in T.parts for _, ring in surfaces if len(ring) == 4])
        self.assertGreater(steel[abs(steel[:, 0] - 3) < 0.1][:, 2].min(), 502)

    def test_sand_covers_the_outline(self):
        bay = shapely.Polygon([(0, 0), (9, 0), (9, 9), (6, 9), (6, 3), (0, 3)])
        (faces, colour), *frame = drawn('sandpit', shape=bay, by=0.1)
        sand = [ring for ring in faces if len(ring) == 3]
        self.assertEqual((colour, len(frame) > 0), (street_items.SAND, True))
        self.assertAlmostEqual(sum(shapely.Polygon(ring[:, :2]).area for ring in sand), bay.area)
        for ring in sand:
            np.testing.assert_allclose(ring[:, 2] - 0.1 * ring[:, 0], 0.06, atol=1e-9)


class ScanTest(unittest.TestCase):
    def cloud(self, length, width, height, degrees, middle):
        x, y = (v.ravel() for v in np.meshgrid(np.arange(-length / 2, length / 2, 0.2), np.arange(-width / 2, width / 2 + 0.01, 0.2)))
        c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
        return np.column_stack([middle[0] + c * x - s * y, middle[1] + s * x + c * y, np.full(len(x), height)])

    def test_table(self):
        points = self.cloud(2.74, 1.5, 0.76, 30, (0.5, 0.2))
        (off, _, middle, along, length, top), = fits('table_tennis', (0, 0), points)
        np.testing.assert_allclose(middle, (0.5, 0.2), atol=0.15)
        self.assertAlmostEqual(along, 30, delta=4)
        self.assertAlmostEqual(top, 0.76)
        # half hidden at a corner, its direction still shows
        self.assertAlmostEqual(table(points[~((points[:, 0] > 1) & (points[:, 1] > 0.6))][:, :2])[1], 30, delta=8)

    def test_not_what_is_too_large_or_too_far(self):
        self.assertEqual(fits('table_tennis', (0, 0), self.cloud(4.5, 1.8, 0.8, 0, (0, 0))), [])
        self.assertEqual(fits('table_tennis', (0, 0), self.cloud(2.74, 1.5, 0.76, 0, (4, 0))), [])
        self.assertEqual(fits('table_tennis', (0, 0), np.zeros((0, 3))), [])


if __name__ == '__main__':
    unittest.main()
