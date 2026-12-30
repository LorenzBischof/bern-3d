"""python3 -m unittest discover -s source -p '*_test.py'"""
import sys, unittest
from pathlib import Path
from unittest import mock

import numpy as np
from shapely import Point, box

sys.path.insert(0, str(Path(__file__).resolve().parent))
import osmfountains
import swissfountains
from osmfountains import Shape, sort_parts

WATER, WALL, POST = {'natural': 'water'}, {'barrier': 'retaining_wall'}, {'man_made': 'yes'}


class Parts(unittest.TestCase):
    def kinds(self, *parts):
        return [('solid' if s.solid else 'basin', round(s.outline.area, 2), len(s.waters)) for s in sort_parts(parts)]

    def test_a_rim_with_its_water_and_a_post(self):
        self.assertEqual(self.kinds((box(0, 0, 3, 2), WALL), (box(.2, .2, 2.8, 1.8), WATER), (box(3, 1, 3.5, 1.5), POST)),
                         [('basin', 6, 1), ('solid', .25, 0)])

    def test_the_hole_in_a_rim_is_its_water_without_a_tag(self):
        self.assertEqual(self.kinds((box(0, 0, 3, 2), WALL), (box(.2, .2, 2.8, 1.8), {})), [('basin', 6, 1)])

    def test_what_stands_in_the_water_is_solid(self):
        self.assertEqual(self.kinds((box(0, 0, 8, 8), WATER), (box(3, 3, 5, 5), {'area': 'yes'})), [('basin', 64, 0), ('solid', 4, 0)])

    def test_two_basins_in_one_rim(self):
        self.assertEqual(self.kinds((box(0, 0, 5, 2), WALL), (box(.2, .2, 2, 1.8), WATER), (box(2.2, .2, 4.8, 1.8), WATER)),
                         [('basin', 10, 2)])

    def test_the_paving_round_a_basin_is_left_out(self):
        self.assertEqual(self.kinds((box(0, 0, 12, 12), {}), (box(5, 5, 7, 7), WATER)), [('basin', 4, 0)])

    def test_paving_beside_a_basin_is_left_out_but_an_untagged_fountain_is_a_basin(self):
        self.assertEqual(self.kinds((box(0, 0, 5, 5), {}), (box(6, 0, 8, 2), WATER)), [('basin', 4, 0)])
        self.assertEqual(self.kinds((box(0, 0, 5, 5), {'amenity': 'fountain'})), [('basin', 25, 0)])

    def test_a_kerb_without_water_is_a_sandpit(self):
        self.assertEqual(self.kinds((box(0, 0, 4, 4), {'barrier': 'kerb'})), [])


class Squares(unittest.TestCase):
    at = staticmethod(lambda x, y, w: box(2604100 + x, 1204100 + y, 2604100 + x + w, 1204100 + y + w))

    def test_nothing_the_survey_has_is_drawn_again(self):
        parts = [(self.at(0, 0, 2), WATER), (self.at(3, 0, 1), POST)]
        with mock.patch.object(osmfountains, 'survey_objects', lambda *_: []):
            found = osmfountains.fountains((2604, 1204), [self.at(.2, .1, 2)], [(Point(2604102, 1204101), parts)])
        self.assertEqual([[s.outline for s in f] for f in found], [[parts[1][0]]])

    def test_the_same_outline_a_little_aside_is_the_survey_s(self):
        with mock.patch.object(osmfountains, 'survey_objects', lambda *_: []):
            for w, there in ((2, False), (1.5, True)):
                found = osmfountains.fountains((2604, 1204), [self.at(3, 0, 2)], [(Point(2604101, 1204101), [(self.at(0, 0, w), WATER)])])
                self.assertEqual(bool(found), there)

    def test_a_post_is_no_mapped_fountain_and_not_on_a_wall(self):
        house = ('Gebaeude', [list(self.at(50, 0, 5).exterior.coords)])
        drinking = {'amenity': 'drinking_water'}
        points = [(Point(2604100 + x, 1204100), t) for x, t in
                  ((1, drinking), (20, drinking), (20.5, drinking), (49.5, drinking), (30, {'amenity': 'fountain'}))]
        with mock.patch.object(osmfountains, 'survey_objects', lambda *_: [house]):
            found = osmfountains.posts((2604, 1204), [], [(Point(0, 0), [(self.at(0, 0, 2), WATER)])], points)
        self.assertEqual([round(s.outline.centroid.x) for s in found], [2604120])


class Heights(unittest.TestCase):
    def top(self, rim, covered=box(9, 9, 9, 9), kind=swissfountains.OBJECT, bush=0, wide=3):
        """How high a basin of 3 m comes out on ground at 500 m whose rim the laser sees at `rim` m above it."""
        x, y = (v.ravel() for v in np.meshgrid(np.arange(-2, 5, .2), np.arange(-2, 5, .2)))
        on = (x >= 0) & (x <= wide) & (y >= 0) & (y <= wide)
        beside = (x > 3) & (x < 3.3) & (y > 2) & (y < 3) & bool(bush)
        points = (x, y, 500 + rim * on + bush * beside, np.where(beside, swissfountains.OBJECT, np.where(on, kind, swissfountains.GROUND)))
        parts = swissfountains.fountain_parts([Shape(box(0, 0, wide, wide), False)], points, lambda _: None, covered,
                                              dict.fromkeys(swissfountains.COUNTS, 0))
        return round(max(p[2] for s, _ in parts for _, ring in s for p in ring) - 500, 2) if parts else None

    def test_the_rim_is_as_high_as_measured(self):
        self.assertEqual(self.top(.6), .6)

    def test_a_column_outlined_as_a_basin(self):
        self.assertEqual(self.top(8, wide=1.6), 8)

    def test_a_trough_the_scan_takes_for_the_ground(self):
        self.assertEqual(self.top(.5, kind=swissfountains.GROUND), .5)

    def test_a_bush_beside_a_flat_basin_is_no_rim(self):
        self.assertEqual(self.top(0, kind=swissfountains.GROUND, bush=1), swissfountains.LOW)

    def test_a_flat_pond(self):
        self.assertEqual(self.top(0, kind=swissfountains.GROUND), swissfountains.LOW)

    def test_a_pond_the_ground_has_is_left_out_unless_it_has_a_rim(self):
        self.assertIsNone(self.top(0, box(0, 0, 3, 3), swissfountains.GROUND))
        self.assertEqual(self.top(.6, box(0, 0, 3, 3)), .6)


if __name__ == '__main__':
    unittest.main()
