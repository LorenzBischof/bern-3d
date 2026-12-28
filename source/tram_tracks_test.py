import math
import unittest

import numpy as np
import shapely

from tram_tracks import Tracks, radii, smooth

TRAM = {'railway': 'tram'}


def corner(radius, straight=40, step=1.0):
    """A straight north, a quarter turn right and a straight east, as points `step` m apart."""
    arc = np.arange(0, radius * math.pi / 2, step) / radius
    return np.vstack([[(0, y) for y in np.arange(-straight, 0, step)],
                      np.column_stack([radius - radius * np.cos(arc), radius * np.sin(arc)]),
                      [(x, radius) for x in np.arange(radius, radius + straight, step)]])


def track(points, first=1):
    return {first + k: tuple(p) for k, p in enumerate(np.asarray(points, float).tolist())}


class TramTracks(unittest.TestCase):
    def test_the_surveys_line_wins_over_the_maps(self):
        true = corner(20)
        nodes = track(true[::6] + [0.4, -0.3])
        ways = {7: (TRAM, [*nodes])}
        tracks, seen = smooth(nodes, ways, [shapely.LineString(true)])
        self.assertGreater(seen.mean(), 0.9)
        off = shapely.distance(shapely.points(tracks.points[3:-3]), shapely.LineString(true))
        self.assertLess(off.max(), 0.05)
        # and still as wide a curve as the one there
        self.assertGreater(radii(tracks)[1].min(), 17)

    def test_a_mapped_corner_becomes_a_curve(self):
        nodes = track(corner(25)[::5])
        ways = {7: (TRAM, [*nodes])}
        sharpest = radii(Tracks(nodes, ways))[1].min()
        tracks, seen = smooth(nodes, ways, [])
        self.assertFalse(seen.any())
        self.assertLess(sharpest, 12)
        self.assertGreater(radii(tracks)[1].min(), 18)
        d = np.diff([nodes[n] for n in ways[7][1]], axis=0)
        turn = np.abs(np.diff(np.unwrap(np.arctan2(d[:, 1], d[:, 0]))))
        self.assertLess(math.degrees(turn.max()), 4)

    def test_a_long_straight_stays(self):
        nodes = track([(0, 0), (300, 0), (330, 5), (600, 50)])
        ways = {7: (TRAM, [*nodes])}
        tracks, _ = smooth(nodes, ways, [])
        on = tracks.points[(tracks.points[:, 0] > 20) & (tracks.points[:, 0] < 270)]
        self.assertLess(np.abs(on[:, 1]).max(), 0.1)

    def test_a_switch_leaves_the_track_in_its_direction(self):
        nodes = {**track([(x, 0) for x in range(0, 101, 10)]), 50: (60, 2), 51: (70, 6), 52: (80, 12)}
        ways = {7: (TRAM, [*range(1, 12)]), 8: (TRAM, [6, 50, 51, 52])}
        smooth(nodes, ways, [])
        self.assertEqual(ways[8][1][0], 6)
        self.assertIn(6, ways[7][1])
        a, b = (np.array(nodes[n]) for n in ways[8][1][:2])
        self.assertLess(math.degrees(math.atan2(*(b - a)[::-1])), 6)

    def test_two_tracks_side_by_side_stay_apart(self):
        # the survey has only one of them
        nodes = {**track([(0, 0), (50, 0), (100, 0)]), **track([(0, 3), (50, 3), (100, 3)], 11)}
        ways = {7: (TRAM, [1, 2, 3]), 8: (TRAM, [11, 12, 13])}
        smooth(nodes, ways, [shapely.LineString([(0, 0.2), (100, 0.2)])])
        self.assertLess(max(abs(nodes[n][1] - 0.2) for n in ways[7][1]), 0.02)
        self.assertLess(max(abs(nodes[n][1] - 3) for n in ways[8][1]), 0.02)

    def test_two_tracks_the_map_has_aside_take_one_each(self):
        # the second one's nearest is the first one's
        nodes = {**track([(0, -1.7), (50, -1.7), (100, -1.7)]), **track([(0, 1.2), (50, 1.2), (100, 1.2)], 11)}
        ways = {7: (TRAM, [1, 2, 3]), 8: (TRAM, [11, 12, 13])}
        smooth(nodes, ways, [shapely.LineString([(0, y), (100, y)]) for y in (0, 2.7)])
        for w, y in ((7, 0), (8, 2.7)):
            self.assertLess(max(abs(nodes[n][1] - y) for n in ways[w][1]), 0.05)

    def test_no_track_is_taken_twice(self):
        for rows, survey in (((0, 3, 6), (1.6, 4.6)), ((-1.35, 1.35), (0,))):
            nodes, ways = {}, {}
            for k, y in enumerate(rows):
                nodes |= track([(0, y), (50, y), (100, y)], 10 * k + 1)
                ways[k] = (TRAM, [10 * k + 1, 10 * k + 2, 10 * k + 3])
            smooth(nodes, ways, [shapely.LineString([(0, y), (100, y)]) for y in survey])
            middle = [np.median([nodes[n][1] for n in nds]) for _, nds in ways.values()]
            self.assertGreater(np.diff(middle).min(), 1)

    def test_another_railways_track_stays_joined(self):
        nodes = {**track([(0, 0), (20, 1), (40, 0)]), 9: (30, 9)}
        ways = {7: (TRAM, [1, 2, 3]), 8: ({'railway': 'narrow_gauge'}, [2, 9])}
        smooth(nodes, ways, [])
        self.assertIn(2, ways[7][1])

    def test_a_track_of_two_points(self):
        nodes, ways = track([(0, 0), (0.5, 0)]), {7: (TRAM, [1, 2])}
        smooth(nodes, ways, [])
        self.assertEqual([1, 2], ways[7][1])


if __name__ == '__main__':
    unittest.main()
