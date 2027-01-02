"""Tests of motorway.py's rules, without a scan:

    nix develop -c python3 -m unittest discover -s source -p '*_test.py'"""
import importlib.util
import unittest

NEED = all(importlib.util.find_spec(m) for m in ('numpy', 'scipy', 'shapely'))
if NEED:
    import numpy as np
    import shapely
    import motorway as m

E, N = 2600000.0, 1200000.0


class NoScan:
    def road(self, axis):
        return None

    def cloud(self, bounds):
        return np.zeros((0, 4))


def painted(nodes, *ways, rhythm={}):
    """[(number of the way, kind, polygon in m from (E, N))] of ways given as (tags, nodes); `rhythm`: {number of the way: its lanes' in the scan}."""
    ways = m.read({i: (E + x, N + y) for i, (x, y) in nodes.items()}, [(k, {'highway': 'motorway'} | tags, ids) for k, (tags, ids) in enumerate(ways)])
    m.measure(ways, NoScan())
    m.join(ways)
    for k, seen in rhythm.items():
        ways[k].rhythm = {'lane': seen}
    m.chain(ways)
    return ways, [(ways.index(w), kind, shapely.affinity.translate(p, -E, -N)) for w, kind, p in m.paint(ways, NoScan())]


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class Motorway(unittest.TestCase):
    def at(self, marks, x, kind):
        """The y of the marks of a kind that are at an x."""
        cut = shapely.LineString([(x, -50), (x, 50)])
        return sorted({round(p.intersection(cut).centroid.y, 1) + 0.0 for _, k, p in marks if k == kind and p.intersects(cut)})

    def test_where_the_axis_is(self):
        link = {'highway': 'motorway_link'}
        self.assertEqual(m.count({'highway': 'motorway'}), (2, 1))
        self.assertEqual(m.count(link), (1, 0.5))
        self.assertEqual(m.count({'highway': 'motorway', 'lanes': '3', 'placement': 'right_of:1'}), (3, 1))
        # a shoulder that is a lane at busy times is painted as a shoulder
        self.assertEqual(m.count({'highway': 'motorway', 'lanes': '3', 'access:lanes': '||variable'}), (2, 1))

    def test_plain_stretch(self):
        _, marks = painted({1: (0, 0), 2: (180, 0)}, ({'lanes': '2'}, [1, 2]))
        self.assertEqual(self.at(marks, 91, 'edge'), [-3.5, 3.5])
        dashes = [p for _, k, p in marks if k == 'lane']
        self.assertEqual(len(dashes), 10)
        self.assertAlmostEqual(sum(p.area for p in dashes), 10 * 6 * 0.2, places=3)

    def test_no_lane_lines_where_there_are_none(self):
        _, marks = painted({1: (0, 0), 2: (180, 0)}, ({'lanes': '2', 'lane_markings': 'no'}, [1, 2]))
        self.assertEqual({kind for _, kind, _ in marks}, {'edge'})

    def test_a_lane_ends_after_the_node(self):
        nodes = {1: (0, 0), 2: (200, 0), 3: (400, 0)}
        _, marks = painted(nodes, ({'lanes': '3', 'placement': 'right_of:1', 'turn:lanes': 'none|none|merge_to_left'}, [1, 2]), ({'lanes': '2'}, [2, 3]))
        self.assertEqual(self.at(marks, 180, 'edge'), [-7.1, 3.5])
        self.assertEqual(self.at(marks, 310, 'edge'), [-3.5, 3.5])
        self.assertTrue(-6.5 < self.at(marks, 230, 'edge')[0] < -4, 'half way')
        # an unbroken line beside the entry lane
        self.assertIn(-3.6, self.at(marks, 100, 'lane'))

    def test_dashes_are_whole_and_side_by_side(self):
        nodes = {1: (0, 0), 2: (205, 0), 3: (212, 0), 4: (500, 0)}
        three = {'lanes': '3'}
        _, marks = painted(nodes, (three, [1, 2]), (three, [2, 3]), (three, [3, 4]), rhythm={0: (4.0, 18.0, 1.7), 2: (11.0, 18.0, 1.6)})   # 7 m from each other's
        rows = []
        for y in (-1.8, 1.8):
            lane = shapely.union_all([p.buffer(0.01) for _, kind, p in marks if kind == 'lane' and abs(p.centroid.y - y) < 0.3])
            rows.append(sorted(p.bounds[::2] for p in shapely.get_parts(lane)))
        np.testing.assert_allclose(*rows, atol=0.01)
        starts, ends = np.array(rows[0]).T
        np.testing.assert_allclose(ends - starts, 6, atol=0.05)
        self.assertTrue((np.abs(np.diff(starts) - 18) < 18 * m.STRETCH + 0.05).all(), np.diff(starts))

    def test_dashes_go_by_the_measured_length_on_a_long_way(self):
        ways, _ = painted({1: (0, 0), 2: (2000, 0)}, ({'lanes': '2'}, [1, 2]), rhythm={0: (0.0, 18.3, 1.7)})
        starts = ways[0].dashes['lane']
        middle = starts[(starts > 500) & (starts < 1500)]
        np.testing.assert_allclose(middle / 18.3, np.round(middle / 18.3), atol=0.01)

    def test_a_ramp_that_joins_takes_nothing_of_the_motorway(self):
        nodes = {1: (0, 0), 2: (200, 0), 3: (500, 0), 4: (100, -12), 5: (0, -40)}
        ramp = {'highway': 'motorway_link', 'lanes': '1'}, [5, 4, 2]
        _, marks = painted(nodes, ramp, ({'lanes': '2'}, [1, 2]), ({'lanes': '2'}, [2, 3]), rhythm={1: (4.0, 18.0, 1.7), 2: (9.0, 18.0, 1.6)})
        for x in (195, 205):
            self.assertEqual((self.at(marks, x, 'edge')[0], self.at(marks, x, 'edge')[-1]), (-3.5, 3.5))
        # whatever the order of the ways, and with no part of a dash
        lane = shapely.union_all([p.buffer(0.01) for k, kind, p in marks if kind == 'lane' and k])
        starts, ends = np.array(sorted(p.bounds[::2] for p in shapely.get_parts(lane))).T
        np.testing.assert_allclose(ends - starts, 6, atol=0.05)
        self.assertLess(np.abs(np.diff(starts) - 18).max(), 18 * m.STRETCH + 0.05)

    def test_a_short_way_without_placement_goes_on_straight(self):
        nodes = {1: (0, 0), 2: (200, 0), 3: (207, 0), 4: (400, 0)}
        ways, _ = painted(nodes, ({'lanes': '3', 'placement': 'right_of:1'}, [1, 2]), ({'lanes': '3'}, [2, 3]), ({'lanes': '2'}, [3, 4]))
        for w in ways:
            self.assertLess(np.abs(w.edges[:, 0] - m.LANE).max(), 0.05)

    def test_lanes_that_begin_after_a_fork(self):
        nodes = {1: (0, 0), 2: (200, 0), 3: (500, 0), 4: (300, -8), 5: (500, -40)}
        ways, _ = painted(nodes, ({'lanes': '3', 'placement': 'right_of:1', 'turn:lanes': 'none|none|slight_right'}, [1, 2]),
                          ({'lanes': '2'}, [2, 3]), ({'highway': 'motorway_link', 'lanes': '2'}, [2, 4, 5]))
        left, right = ways[2].edges[0]
        self.assertAlmostEqual(left, -3.6, delta=0.3)
        self.assertTrue(-8.5 < right < -7.0, right)   # of -10.8 with both; the corner where it gets wider is rounded

    def test_arrows_that_a_vehicle_hid(self):
        np.testing.assert_allclose(m.filled([(10, 1), (45, 1), (80, 1), (150, 2)]), [(10, 1), (45, 1), (80, 1), (115, 1.5), (150, 2)])
        self.assertEqual(m.filled([(10, 1), (60, 1)]), [(10, 1), (60, 1)])

    def test_an_exit_parts_with_hatching(self):
        nodes = {1: (0, 0), 2: (200, 0), 3: (500, 0), 4: (300, -12), 5: (400, -40)}
        ways, marks = painted(nodes, ({'lanes': '3', 'placement': 'right_of:1', 'turn:lanes': 'none|none|slight_right'}, [1, 2]),
                              ({'lanes': '2'}, [2, 3]), ({'highway': 'motorway_link', 'lanes': '1'}, [2, 4, 5]))
        # the ramp begins on its own lane
        np.testing.assert_allclose(ways[2].edges[0], [-3.6, -7.2], atol=0.3)
        bars = [p for _, k, p in marks if k == 'hatching']
        self.assertTrue(bars)
        for bar in bars:
            self.assertTrue(200 < bar.centroid.x < 400)
            for w in ways:
                self.assertLess(shapely.affinity.translate(w.area(0.3), -E, -N).intersection(bar).area, 0.01)

    def test_a_road_on_another_level_cuts_nothing(self):
        # ramps that leave the motorway, one of which turns over it
        nodes = {1: (0, 0), 2: (200, 0), 3: (500, 0), 4: (260, -14), 5: (330, -12), 6: (380, 40)}
        over = lambda layer: painted(nodes, ({'lanes': '2'}, [1, 2]), ({'lanes': '2'}, [2, 3]), ({'highway': 'motorway_link'}, [2, 4, 5]),
                                     ({'highway': 'motorway_link', 'bridge': 'yes', 'layer': layer}, [5, 6]))[1]
        length = lambda marks: sum(p.area for w, k, p in marks if w in (1, 3) and k == 'edge') / m.EDGE
        self.assertGreater(length(over('1')), length(over('0')) + 10)

    def test_bars_turn_with_the_road(self):
        turn = np.linspace(0, 1, 30)
        ahead, left = np.c_[np.cos(turn), np.sin(turn)], np.c_[-np.sin(turn), np.cos(turn)]
        inner, outer = (r * np.c_[np.sin(turn), -np.cos(turn)] for r in (57, 60))
        for order in (slice(None), slice(None, None, -1)):   # where the road parts, and where it comes together
            found = [(middle, slant) for middle, slant in m.bars(m.middle_line(*(v[order] for v in (inner, outer, ahead, left))), 40, 0, 3)
                     if 0 < np.arctan2(middle[0], -middle[1]) < 1]
            self.assertGreater(len(found), 9)
            for middle, slant in found:
                road = np.array([-middle[1], middle[0]]) / np.linalg.norm(middle)
                self.assertAlmostEqual(np.degrees(np.arccos(abs(slant @ road))), 40, delta=1)

    def test_two_ways_in_and_two_out_are_hatched_once(self):
        nodes = {1: (-200, 40), 2: (-200, -40), 3: (0, 0), 4: (200, 40), 5: (200, -40)}
        _, marks = painted(nodes, *(({'lanes': '1'}, ids) for ids in ([1, 3], [2, 3], [3, 4], [3, 5])))
        bars = [p.wkt for _, k, p in marks if k == 'hatching']
        self.assertTrue(bars)
        self.assertEqual(len(bars), len(set(bars)))

    def test_two_nodes_at_one_place(self):
        ways, _ = painted({1: (0, 0), 2: (50, 0), 3: (50, 0), 4: (100, 0)}, ({'lanes': '2'}, [1, 2, 3, 4]))
        self.assertAlmostEqual(ways[0].length, 100, places=3)

    def test_a_curve_of_corners_is_smooth(self):
        # a quarter of a circle of 60 m between two straights, mapped in corners some dm off and as three ways
        turn = np.radians(np.arange(0, 91, 15))
        corners = [(-100, 0), *np.c_[60 * np.sin(turn), 60 - 60 * np.cos(turn)], (60, 160)]
        nodes = {k: (x + 0.2 * (-1) ** k, y) for k, (x, y) in enumerate(corners)}
        ways, _ = painted(nodes, *(({'highway': 'motorway_link'}, ids) for ids in ([0, 1, 2, 3], [3, 4, 5], [5, 6, 7, 8])))
        line = np.vstack([w.line(w.edges[:, 0])[bool(k):] for k, w in enumerate(ways)])
        step = np.diff(line, axis=0)
        bend = np.degrees(np.abs(np.diff(np.unwrap(np.arctan2(step[:, 1], step[:, 0]))))) / np.hypot(*step[1:].T)
        self.assertLess(bend.max(), 1.6 * np.degrees(1 / 58))
        # and no tighter than the road
        off = np.hypot(line[:, 0] - E, line[:, 1] - N - 60)[(line[:, 0] > E + 20) & (line[:, 1] < N + 40)] - 60
        self.assertLess(np.abs(off + 1.8).max(), 0.5)

    def test_both_directions_are_a_street(self):
        self.assertFalse(m.its({'highway': 'trunk'}))
        self.assertTrue(m.its({'highway': 'trunk', 'oneway': 'yes'}))
        self.assertTrue(m.its({'highway': 'motorway_link'}))

    def test_a_long_side_stays_straight_beside_a_short_one(self):
        ways, _ = painted({1: (0, 0), 2: (160, 0), 3: (170, 2), 4: (230, 20)}, ({'lanes': '2'}, [1, 2, 3, 4]))
        p = ways[0].p - (E, N)
        self.assertLess(np.abs(p[p[:, 0] < 140, 1]).max(), 0.5)

    def test_edges_meet_where_a_way_is_short_or_the_road_turns_sharply(self):
        nodes = {1: (0, 0), 2: (100, 0), 3: (106, 0), 4: (200, 0), 5: (200, 90)}
        ways, _ = painted(nodes, ({'lanes': '3'}, [1, 2]), ({'lanes': '2', 'placement': 'right_of:1'}, [2, 3]), ({'lanes': '2'}, [3, 4]), ({'lanes': '2'}, [4, 5]))
        for a, b in zip(ways, ways[1:]):
            for side in (0, 1):
                self.assertLess(np.hypot(*(a.line(a.edges[:, side])[-1] - b.line(b.edges[:, side])[0])), 0.1)

    def test_a_fork_is_hatched_whichever_of_its_ways_is_asked_for(self):
        nodes = {1: (0, 0), 2: (200, 0), 3: (600, 0), 4: (400, -12), 5: (600, -60)}
        ways, _ = painted(nodes, ({'lanes': '3'}, [1, 2]), ({'lanes': '2'}, [2, 3]), ({'highway': 'motorway_link'}, [2, 4, 5]))
        bars = lambda some: sum(kind == 'hatching' for _, kind, _ in m.paint(some, NoScan()))
        self.assertGreater(bars(ways), 2)
        for way in ways:
            self.assertEqual(bars([way]), bars(ways))

    def test_edge_lines_that_are_too_near_and_then_too_far_say_nothing(self):
        ways, _ = painted({1: (0, 0), 2: (90, 0)}, ({'lanes': '2'}, [1, 2]))
        class Road:
            windows = lambda self: np.arange(6)
            line = lambda self, where, reach, most: np.c_[[0, 44.9, 45.1, 90], where + np.sign(where) * np.array([-1, -1, 1, 1])]
        way = ways[0]
        self.assertEqual(len(way.s) % 2, 0)   # so that the median is between the two
        self.assertIsNone(m.edges_seen(way, Road(), way.axis))

    def test_a_lane_that_was_added_leaves_the_median(self):
        # 10.2 m between the axes: two lanes each leave 3 m in the middle, a third one in one direction 1.2 m
        nodes = {1: (0, 0), 2: (200, 0), 3: (200, 10.2), 4: (0, 10.2)}
        ways, _ = painted(nodes, ({'lanes': '3'}, [1, 2]), ({'lanes': '2'}, [3, 4]))
        self.assertAlmostEqual(ways[0].line(ways[0].edges[:, 0])[40][1] - N, 10.2 - 3.6 - m.MEDIAN, places=2)
        self.assertAlmostEqual(ways[1].line(ways[1].edges[:, 0])[40][1] - N, 10.2 - 3.6, places=2)

    def test_ramps_side_by_side_or_crossing_have_no_median(self):
        beside = {1: (0, 0), 2: (200, 0), 3: (200, 4), 4: (0, 4)}
        crossing = {1: (0, 0), 2: (200, 0), 3: (200, 40), 4: (0, -40)}
        for nodes, lanes in ((beside, '1'), (crossing, '1'), (beside, '2')):   # two lanes 4 m apart are one over the other
            ways, _ = painted(nodes, *(({'highway': 'motorway_link', 'lanes': lanes}, ids) for ids in ([1, 2], [3, 4])))
            self.assertEqual(m.apart(ways), {}, (nodes, lanes))

    def test_a_road_over_it_at_a_narrow_angle_is_not_the_other_direction(self):
        nodes = {1: (0, 0), 2: (200, 0), 3: (200, 40), 4: (0, -30)}
        for over, near in (({}, True), ({'bridge': 'yes'}, False)):
            ways, _ = painted(nodes, ({'lanes': '2'}, [1, 2]), ({'lanes': '2', **over}, [3, 4]))
            self.assertEqual(bool(m.apart(ways)), near)

    def test_lane_lines_meet_where_their_ways_do(self):
        ways, _ = painted({1: (0, 0), 2: (200, 0), 3: (400, 0)}, ({'lanes': '2'}, [1, 2]), ({'lanes': '2'}, [2, 3]))
        one, two = ways
        two.edges += [0.1, 0.5]   # so that the line between its lanes is 0.3 m further left
        ends = lambda: (one.line(one.place(1))[-1], two.line(two.place(1))[0])
        self.assertGreater(np.hypot(*np.subtract(*ends())), 0.1)
        m.line_up(ways)
        self.assertLess(np.hypot(*np.subtract(*ends())), 0.01)
        self.assertEqual(one.nudge[1][0], 0)

    def test_edge_lines_go_on_without_a_step_where_a_motorway_forks(self):
        nodes = {1: (0, 0), 2: (200, 0), 3: (500, 50), 4: (500, -50)}
        ways, _ = painted(nodes, ({'lanes': '4'}, [1, 2]), ({'lanes': '2'}, [2, 3]), ({'lanes': '2'}, [2, 4]))
        line = np.vstack([w.line(w.edges[:, 1]) for w in (ways[0], ways[2])]) - (E, N)
        line = line[line[:, 0].argsort()]
        x = np.arange(180, 220, 4)
        slope = np.degrees(np.arctan(np.diff(np.interp(x, *line.T)) / 4))
        self.assertLess(np.abs(np.diff(slope)).max(), 1)

    def test_lanes_that_reach_into_the_median_beside_a_bridge_are_moved(self):
        nodes = {1: (0, 0), 2: (300, 0), 3: (300, 10.5), 4: (0, 7.5)}
        ways, _ = painted(nodes, ({'lanes': '3'}, [1, 2]), ({'lanes': '2', 'bridge': 'yes'}, [3, 4]))
        self.assertIn(ways[0], m.apart(ways))
