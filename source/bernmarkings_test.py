"""Tests of bernmarkings.py's deterministic lane, yield, stop, bike-box and red-surface rules:

    nix develop -c python3 -m unittest discover -s source -p '*_test.py'"""
import importlib.util
import unittest

NEED = all(importlib.util.find_spec(m) for m in ('numpy', 'scipy', 'shapely'))
if NEED:
    import numpy as np
    import shapely
    import bernmarkings as bm


class FakePhoto:
    """Deterministic photo stub for testing red-paint detection without network or files."""

    def __init__(self, red_zone=None, lit=True):
        self.red_zone = red_zone
        self.lit = lit

    def sample_red(self, points):
        pts = np.asarray(points, float)
        lit = np.full(len(pts), self.lit, bool)
        if self.red_zone is None or not len(pts):
            return np.zeros(len(pts), bool), lit
        red = shapely.contains_xy(self.red_zone, pts[:, 0], pts[:, 1])
        return red, lit


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class LaneLayout(unittest.TestCase):
    def test_lane_values_ordering(self):
        # One-way forward: OSM left->right reverses to right->left (k=0 rightmost)
        tags = {'lanes': '3', 'oneway': 'yes', 'bus:lanes': 'no|yes|designated'}
        self.assertEqual(bm.lane_values(tags, 'bus:lanes', 3), ['designated', 'yes', 'no'])
        # One-way backward (-1): OSM left->right in backward travel matches right->left of way
        tags = {'lanes': '2', 'oneway': '-1', 'bus:lanes': 'yes|designated'}
        self.assertEqual(bm.lane_values(tags, 'bus:lanes', 2), ['yes', 'designated'])
        # Two-way with :forward and :backward
        tags = {'lanes': '3', 'lanes:forward': '2', 'lanes:backward': '1',
                'bus:lanes:forward': 'yes|designated', 'bus:lanes:backward': 'designated'}
        self.assertEqual(bm.lane_values(tags, 'bus:lanes', 3), ['designated', 'yes', 'designated'])

    def test_dividers_bus_and_change_lanes(self):
        # Bus lane on rightmost forward lane -> yellow solid divider between lane 0 and 1
        lay = bm.layout({'lanes': '2', 'oneway': 'yes', 'bus:lanes': 'yes|designated'})
        self.assertEqual(lay['bus_lanes'], (True, False))
        self.assertEqual(lay['dividers'], (('yellow', True),))
        # Explicit change:lanes=no|no -> solid white divider
        lay = bm.layout({'lanes': '2', 'oneway': 'yes', 'change:lanes': 'no|no'})
        self.assertEqual(lay['dividers'], (('white', True),))
        # Plain 2-lane road -> dashed white divider
        lay = bm.layout({'lanes': '2'})
        self.assertEqual(lay['dividers'], (('white', False),))
        # Tunnel or lane_markings=no -> None
        self.assertIsNone(bm.layout({'lanes': '2', 'tunnel': 'yes'}))
        self.assertIsNone(bm.layout({'lanes': '2', 'lane_markings': 'no'}))


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class ApproachMarkings(unittest.TestCase):
    def _street_box(self):
        # Straight east-west road from x=0..100, y=-4..+4 (width 8 m)
        room = shapely.box(0, -4, 100, 4)
        clear = shapely.buffer(room, -0.1)
        box = shapely.box(-10, -10, 110, 10)
        line = shapely.LineString([(0, 0), (100, 0)])
        return room, clear, box, line

    def test_two_way_give_way_right_half_and_divider(self):
        room, clear, box, line = self._street_box()
        ap = {'kind': 'give_way', 'point': (60.0, 0.0), 'line': line, 's': 60.0, 'sign': 1,
              'tags': {'highway': 'secondary', 'lanes': '2'}, 'cross_dir': None, 'is_cycle': False}
        marks = bm.approach_markings([ap], room, clear, box)
        yields = [p for k, c, p in marks if k == 'yield' and c == 'white']
        divs = [p for k, c, p in marks if k == 'lane' and c == 'white']
        # Approaching east: right half is y in [-4, 0] -> ~5 triangles (50cm + 25cm gap)
        self.assertGreaterEqual(len(yields), 4)
        self.assertTrue(all(p.bounds[3] <= 0.01 for p in yields), 'two-way yield stays on right half')
        # Triangle tips point backward (west, smaller x than base)
        for tri in yields:
            xs = [pt[0] for pt in tri.exterior.coords[:-1]]
            self.assertAlmostEqual(max(xs) - min(xs), bm.YIELD_HEIGHT, places=2)
        # 5 m solid divider on road >= 4 m wide
        self.assertEqual(len(divs), 1)
        self.assertAlmostEqual(divs[0].bounds[2] - divs[0].bounds[0], bm.APPROACH_DIVIDER, delta=0.2)

    def test_oneway_stop_full_width_no_divider(self):
        room, clear, box, line = self._street_box()
        ap = {'kind': 'stop', 'point': (50.0, 0.0), 'line': line, 's': 50.0, 'sign': 1,
              'tags': {'highway': 'residential', 'oneway': 'yes', 'lanes': '2'}, 'cross_dir': None, 'is_cycle': False}
        marks = bm.approach_markings([ap], room, clear, box)
        stops = [p for k, c, p in marks if k == 'stop' and c == 'white']
        divs = [p for k, c, p in marks if k == 'lane']
        self.assertEqual(len(stops), 1)
        # Full width (~8 m - 0.3 m margins)
        self.assertGreater(stops[0].bounds[3] - stops[0].bounds[1], 7.0)
        self.assertEqual(len(divs), 0)

    def test_oneway_dual_carriageway_clamps_to_own_side(self):
        # Wide 12 m shared survey polygon where a 1-lane one-way road runs at y=+3 (3 m from top kerb, 9 m from bottom)
        room = shapely.box(0, -6, 100, 6)
        clear = shapely.buffer(room, -0.1)
        box = shapely.box(-10, -10, 110, 10)
        line = shapely.LineString([(0, 3), (100, 3)])
        ap = {'kind': 'stop', 'point': (50.0, 3.0), 'line': line, 's': 50.0, 'sign': 1,
              'tags': {'highway': 'secondary', 'oneway': 'yes', 'lanes': '1'}, 'cross_dir': None, 'is_cycle': False}
        marks = bm.approach_markings([ap], room, clear, box)
        stops = [p for k, c, p in marks if k == 'stop' and c == 'white']
        self.assertEqual(len(stops), 1)
        self.assertLess(stops[0].bounds[3] - stops[0].bounds[1], 4.0)
        self.assertGreater(stops[0].bounds[1], 0.5)

    def test_asl_bike_box_with_red_fill(self):
        room, clear, box, line = self._street_box()
        ap = {'kind': 'asl', 'point': (50.0, 0.0), 'line': line, 's': 50.0, 'sign': 1,
              'tags': {'highway': 'secondary', 'oneway': 'yes', 'lanes': '2'}, 'cross_dir': None, 'is_cycle': False}
        photo = FakePhoto(red_zone=shapely.box(44, -4, 51, 4))
        marks = bm.approach_markings([ap], room, clear, box, photo=photo)
        kinds = [(k, c) for k, c, _ in marks]
        self.assertIn(('bike box', 'yellow'), kinds)
        self.assertIn(('stop', 'white'), kinds)
        self.assertIn(('red lane', 'red'), kinds)

    def test_roundabout_deduplicates_against_give_way(self):
        # Roundabout node at (50, 0), entry arm from (0, 0) to (50, 0) with explicit give_way at (44, 0)
        nodes = {1: (0.0, 0.0), 2: (44.0, 0.0), 3: (50.0, 0.0), 4: (50.0, 10.0), 5: (60.0, 0.0)}
        tagged = {2: {'highway': 'give_way', 'direction': 'forward'}}
        ways = [
            (10, {'highway': 'secondary'}, [1, 2, 3]),
            (20, {'highway': 'secondary', 'junction': 'roundabout'}, [3, 4, 5, 3]),
        ]
        aps = bm.extract_approaches(nodes, tagged, ways)
        self.assertEqual([a['kind'] for a in aps], ['give_way'])


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class RedStrips(unittest.TestCase):
    def test_min_run_filters_short_red_car(self):
        at = np.arange(0, 30, 1.0)
        ea = np.column_stack([at, np.zeros_like(at)])
        eb = np.column_stack([at, np.full_like(at, 1.6)])
        clear = shapely.box(-1, -1, 35, 3)
        box = shapely.box(0, -10, 100, 10)
        # 3 m red car at x=5..8 should be rejected; 10 m red bike lane at x=15..25 kept
        red_zone = shapely.union_all([shapely.box(5, 0, 8, 1.6), shapely.box(15, 0, 25, 1.6)])
        polys = bm.red_strips(at, ea, eb, FakePhoto(red_zone=red_zone), clear, box)
        self.assertEqual(len(polys), 1)
        self.assertGreater(polys[0].bounds[0], 14.0)
        self.assertGreater(polys[0].area, 10.0)


if __name__ == '__main__':
    unittest.main()
