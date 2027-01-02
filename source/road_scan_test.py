"""Tests of road_scan.py and bridge_lanes.py on a made-up scan:

    nix develop -c python3 -m unittest discover -s source -p '*_test.py'"""
import importlib.util
import unittest
import unittest.mock

NEED = all(importlib.util.find_spec(m) for m in ('numpy', 'scipy', 'shapely'))
if NEED:
    import numpy as np
    import shapely
    import bridge_lanes
    import motorway
    from road_scan import Road
    AT = np.array([2600000.0, 1200000.0])


def scanned(length, paint=lambda s, left: np.zeros(len(s), bool), height=lambda s, left: np.zeros(len(s)), dense=20):
    """A Road along the x axis, of `dense` points a m², brighter where `paint`."""
    r = np.random.default_rng(1)
    s, left = r.uniform(0, length, int(length * 24 * dense)), r.uniform(-12, 12, int(length * 24 * dense))
    bright = np.where(paint(s, left), 14, 7) + r.normal(0, 1, len(s))
    axis = shapely.LineString(AT + [(0, 0), (length, 0)])
    return Road(axis, np.c_[AT[0] + s, AT[1] + left, 500 + height(s, left), bright])


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class RoadScan(unittest.TestCase):
    def test_line_is_followed(self):
        # it moves half a metre aside over the 200 m
        road = scanned(200, lambda s, left: np.abs(left - 3.6 - s / 400) < 0.12)
        found = road.line(3.6, 1.0)
        self.assertGreater(len(found), 8)
        self.assertLess(np.abs(found[:, 1] - 3.6 - found[:, 0] / 400).max(), 0.15)

    def test_no_line_where_there_is_none(self):
        self.assertEqual(len(scanned(200).line(3.6, 1.0)), 0)

    def test_rhythm_of_dashes(self):
        road = scanned(200, lambda s, left: (np.abs(left) < 0.1) & ((s - 5) % 18 < 6), dense=40)
        start, period, _ = road.rhythm(np.array([0, 200]), np.zeros(2), 6, 12)
        self.assertAlmostEqual(period, 18, delta=0.15)
        self.assertLess(abs((start - 5 + 9) % 18 - 9), 1)
        self.assertIsNone(scanned(200).rhythm(np.array([0, 200]), np.zeros(2), 6, 12))

    def test_symbols(self):
        arrow, where = shapely.union_all(motorway.ARROW.strokes), (np.array([0, 200]), np.zeros(2))
        places = [(20, 0), (52, 0.3), (84, -0.3), (130, 0.1)]
        road = scanned(200, lambda s, left: np.any([shapely.contains_xy(arrow, s - a, left - b) for a, b in places], axis=0))
        found = road.symbols(motorway.ARROW, *where)
        self.assertEqual(len(found), 4)
        np.testing.assert_allclose(found, places, atol=0.26)
        # a line across the lane as slanted as the arrow's shaft is none
        across = scanned(200, lambda s, left: np.abs((s - 100) * 0.455 - left) < 0.15)
        self.assertEqual(across.symbols(motorway.ARROW, *where), [])

    def test_kerbs(self):
        road = scanned(90, height=lambda s, left: 0.12 * ((left > 4) | (left < -7)))
        lay = {'n': 3, 'left': False, 'right': False}
        right, left = bridge_lanes.kerbs(lay, road)
        self.assertAlmostEqual(left, 4, delta=0.25)
        self.assertAlmostEqual(right, -7, delta=0.25)

    def test_usual_width_where_no_kerb_shows(self):
        np.testing.assert_allclose(bridge_lanes.kerbs({'n': 2, 'left': True, 'right': True}, None), [-4.8, 4.8])


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class OnADeck(unittest.TestCase):
    def deck(self):
        """A bridge from 20 to 60 m along the axis, its top rising from 510 m, and over its middle another at 520 m."""
        x, y = (v.ravel() for v in np.meshgrid(np.arange(20.5, 60), np.arange(-5.5, 6)))
        cells = np.c_[AT[0] + x, AT[1] + y, np.where(np.abs(x - 40) < 6, 520, 510 + x / 20)]
        line = lambda *c: shapely.LineString(AT + c)
        with unittest.mock.patch.object(bridge_lanes, 'cells', lambda axis, reach, squares: cells):
            return bridge_lanes.Deck(line((0, 0), (80, 0)), [], [line((40, -30), (40, 30))])

    def strip(self, a, b):
        return shapely.box(AT[0] + a, AT[1] - 0.1, AT[0] + b, AT[1] + 0.1)

    def test_split_between_ground_and_deck(self):
        ground, [(over, height)] = self.deck().split(self.strip(0, 40))
        self.assertAlmostEqual(ground.bounds[2] - AT[0], 20, delta=1)
        self.assertLessEqual(over.bounds[0] - AT[0], 20)
        self.assertEqual(over.bounds[2] - AT[0], 40)
        self.assertAlmostEqual(height, 511.4, delta=0.5)

    def test_a_bridge_that_a_road_runs_on_is_told_from_one_over_it(self):
        # the road rises from 510 m, on the first bridge and under the second; no ground is scanned on and under them
        x = np.arange(0.5, 200)
        row = lambda x, z: np.c_[AT[0] + x, np.full(len(x), AT[1]), z]
        ground = lambda points, squares: (lambda x: np.where(((x > 50) & (x < 80)) | ((x > 120) & (x < 140)), np.nan, 510 + x / 20))(points[:, 0] - AT[0])
        found = np.r_[row(x, 510.1 + x / 20)[50:80], row(x, 516 + x / 20)[120:140]]
        with unittest.mock.patch.multiple(bridge_lanes, ground_at=ground, cells=lambda *_: found):
            own = bridge_lanes.at_level(found, shapely.LineString(AT + [(0, 0), (200, 0)]), [])
        self.assertTrue(own[:30].all())
        self.assertFalse(own[30:].any())

    def test_height_under_a_higher_bridge(self):
        self.assertAlmostEqual(self.deck().split(self.strip(38, 42))[1][0][1], 512, delta=0.5)

    def test_ground_before_it(self):
        ground, over = self.deck().split(self.strip(0, 5))
        self.assertEqual(over, [])
        self.assertEqual(ground, self.strip(0, 5))
