import unittest

import numpy as np
import shapely

from platforms import Heights
from swissplatforms import off_decks, raised, ramps, stairwells

TRACK = np.array([[x, 0, 500 + 0.01 * x] for x in range(101)], float)   # one that climbs by 1 %


class Raised(unittest.TestCase):
    def test_goes_on_evenly_where_the_scan_sees_a_pit_a_roof_or_nothing(self):
        over = np.full(len(TRACK), 0.55)
        over[10:20], over[40:60], over[70:80] = -3, np.nan, 5
        step, (edge,) = raised([TRACK], [over])
        self.assertAlmostEqual(step, 0.55)
        np.testing.assert_allclose(np.interp(TRACK[:, 0], edge[:, 0], edge[:, 2]), TRACK[:, 2] + 0.55, atol=0.011)

    def test_leaves_out_what_is_level_with_the_tracks_or_unseen(self):
        self.assertIsNone(raised([TRACK], [np.full(len(TRACK), 0.05)]))
        self.assertIsNone(raised([TRACK], [np.full(len(TRACK), np.nan)]))


class Stairwells(unittest.TestCase):
    platform = shapely.box(0, 0, 100, 6)
    heights = Heights([np.array([[0, 0, 500.0], [100, 0, 500]])])
    flights = [shapely.box(40, 1, 44, 5), shapely.box(45.5, 1, 49.5, 5)]   # with a landing between
    nosings = [shapely.LineString([(x, 1), (x, 5)]) for x in (*np.arange(40, 44, 0.4), *np.arange(45.5, 49.5, 0.4))]
    tunnel = shapely.box(50, -20, 54, 20)
    unseen = staticmethod(lambda points: np.full(len(points), np.nan))

    def wells(self, bridge=shapely.Polygon(), ground=None):
        return stairwells(self.platform, self.heights, self.flights, self.nosings, self.tunnel, bridge, ground or self.unseen)

    def test_flights_in_a_line_go_down_to_the_underpass(self):
        well, = self.wells()
        self.assertEqual((well['top'], well['foot']), ([40, 3], [49.5, 3]))
        self.assertAlmostEqual(well['down'], 20 * 0.16, delta=0.33)

    def test_the_scan_tells_how_deep_it_is_where_it_sees_it(self):
        well, = self.wells(ground=lambda points: 500 - 4.9 * (points[:, 0] - 40) / 9.5)
        self.assertAlmostEqual(well['down'], 4.9, delta=0.6)

    def test_those_at_a_bridge_go_up(self):
        self.assertEqual(self.wells(shapely.box(36, -20, 40, 20)), [])


class Ramps(unittest.TestCase):
    platform = shapely.box(0, 0, 100, 8)
    heights = Heights([np.array([[0, 0, 500.0], [100, 0, 500]])])

    def found(self, slope, off=0):
        def ground(points):   # down from 30 to 60, where it goes on level to 62
            x, y = points.T
            return np.where((x > 30) & (x < 62) & (y > 3) & (y < 6), 500 - slope * np.clip(x - 30, 0, 30) + off * (x % 2 - 1), 500)
        return list(ramps(self.platform, self.heights, ground))

    def test_an_even_slope_in_the_scan(self):
        ramp, = self.found(0.12)
        self.assertAlmostEqual(ramp['down'], 3.6, delta=0.1)
        np.testing.assert_allclose([ramp['top'], ramp['foot']], [[30, 4.5], [60, 4.5]], atol=0.6)
        self.assertAlmostEqual(shapely.Polygon(ramp['outline']).symmetric_difference(shapely.box(30, 3, 62, 6)).area, 0, delta=4)

    def test_nothing_as_steep_as_stairs_or_uneven(self):
        self.assertEqual(self.found(0.3), [])
        self.assertEqual(self.found(0.12, off=2), [])


class Decks(unittest.TestCase):
    def left(self, under):
        class Deck:
            def height(self, e, n, near, reach):
                return near - under if e > 60 else np.nan
        return off_decks(Ramps.platform, Ramps.heights, Deck()).bounds[2]

    def test_ends_where_it_stands_on_a_bridge(self):
        self.assertAlmostEqual(self.left(0.8), 60, delta=1)

    def test_goes_on_over_an_underpass_whose_cover_is_its_surface(self):
        self.assertEqual(self.left(0.03), 100)


if __name__ == '__main__':
    unittest.main()
