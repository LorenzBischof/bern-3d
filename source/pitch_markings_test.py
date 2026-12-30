"""Tests of which pitches get their sport's lines, and where; no data is needed:

    python3 -m unittest discover -s source -p '*_test.py'"""
import math
import unittest

import numpy as np
import shapely
from shapely.affinity import rotate, translate

from pitch_equipment import equipment
from pitch_markings import lines
from swisssports import RULES, fields


def area(length, width, turn=0, at=(1000, 2000)):
    return translate(rotate(shapely.box(-length / 2, -width / 2, length / 2, width / 2), turn, origin=(0, 0)), *at)


def pitch(shape, sport, **tags):
    return {'leisure': 'pitch', 'sport': sport, **tags}, shape


class Fields(unittest.TestCase):
    def test_the_survey_says_where_the_lines_are(self):
        (sport, middle, along, length, width), = fields([pitch(area(106, 70, 30), 'soccer')], [area(100, 64, 30, (1001, 2000))])
        self.assertEqual((sport, round(length, 3), round(width, 3), round(along, 3)), ('soccer', 100, 64, 30))
        self.assertLess(math.dist(middle, (1001, 2000)), 0.01)

    def test_two_courts_on_one_surface(self):
        courts = [area(23.8, 11, 90, (1000 + x, 2000)) for x in (-8, 8)]
        self.assertEqual(len(fields([pitch(area(37, 34), 'tennis')], courts)), 2)
        # nor are they drawn twice when mapped twice
        self.assertEqual(len(fields([pitch(area(37, 34), 'tennis'), pitch(courts[0], 'tennis')], courts)), 2)

    def test_an_outline_of_the_right_size_does(self):
        self.assertEqual(len(fields([pitch(area(23.8, 11), 'tennis')], [])), 1)
        (_, _, _, length, width), = fields([pitch(area(24, 15), 'beachvolleyball')], [])   # in the middle of the sand
        self.assertEqual((length, width), (16, 8))

    def test_what_is_left_out(self):
        for name, one in {'too small': pitch(area(60, 40), 'soccer'), 'several sports': pitch(area(28, 15), 'basketball;soccer'),
                          'none named': ({'leisure': 'pitch'}, area(100, 64)), 'another': pitch(area(100, 64), 'multi'),
                          'on a roof': pitch(area(28, 15), 'basketball', location='roof'),
                          'odd': pitch(area(100, 64) - area(50, 40, at=(1040, 2030)), 'soccer')}.items():
            self.assertEqual(fields([one], []), [], name)


class Drawn(unittest.TestCase):
    def field(self, sport, along=(1.0, 0.0)):
        return sport, np.zeros(2), np.array(along), *([(low + high) / 2 for low, high in RULES[sport]])

    def across(self, sport, x, y0, y1, along=(1.0, 0.0)):
        """Where the paint begins and ends along a line across the field."""
        turn = np.array([along, (-along[1], along[0])])
        cut = shapely.LineString([(x, y0), (x, y1)] @ turn) & lines(self.field(sport, along))
        return sorted(round(float(y), 3) for part in shapely.get_parts(cut) for y in (shapely.get_coordinates(part) @ turn.T)[:, 1])

    def test_the_lines_where_the_rules_have_them(self):
        half = self.field('soccer')[4] / 2
        for along in ((1.0, 0.0), (0.6, 0.8)):
            self.assertEqual(self.across('soccer', 47, 10, 90, along), [20.11, 20.21, half - 0.1, half])   # the penalty area's, the side line
        self.assertEqual(self.across('tennis', 9, 1, 9), [4.09, 4.14, 5.45, 5.5])
        self.assertEqual(self.across('handball', 13.5, -1, 1), [-0.5, 0.5])   # the 7 m mark
        for sport in RULES:
            paint = lines(self.field(sport))
            self.assertEqual(shapely.bounds(paint).round(6).tolist(), shapely.bounds(area(*self.field(sport)[3:], at=(0, 0))).tolist(), sport)

    def test_equipment(self):
        for sport in RULES:
            field = self.field(sport, (0.6, 0.8))
            things = list(equipment(field))
            self.assertEqual(len(things), 1 if sport in ('tennis', 'beachvolleyball') else 2)
            for at, boxes in things:
                self.assertAlmostEqual(math.hypot(*at), 0 if len(things) == 1 else field[3] / 2)
                self.assertTrue(all(top > base >= 0 and math.dist(at, box[:2]) < 7 for box in boxes for base, top in [box[5:7]]), sport)
        # a goal's net is behind the end line
        self.assertTrue(all(box[0] * 0.6 + box[1] * 0.8 >= 0 for box in list(equipment(self.field('soccer', (0.6, 0.8))))[0][1]))


if __name__ == '__main__':
    unittest.main()
