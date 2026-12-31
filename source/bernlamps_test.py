import math, unittest

import numpy as np
import shapely

import bernlamps
from bernlamps import Deck, Streets, below, likely, merged, missing, on_deck, places, shares

box = lambda e0, n0, e1, n1: [[(e0, n0), (e1, n0), (e1, n1), (e0, n1), (e0, n0)]]
# a street 12 m wide to the east, in two areas, with a house along its north side only
STREET = Streets([('Strasse_Weg', box(0, 0, 50, 12)), ('Strasse_Weg', box(50, 0, 100, 12)), ('Gebaeude', box(0, 16, 100, 30))])
north = lambda e, n: (0.0, 1.0)


class Lamps(unittest.TestCase):
    def one(self, e, n, facing=north, streets=STREET):
        return places(np.array([[e, n]], float), np.array([1]), streets, facing)

    def test_hung_from_the_house_and_a_mast(self):
        (e, n, (way, ahead, behind), _), = self.one(50, 6)   # on the seam of the two areas, which is no edge
        self.assertEqual((e, n), (50, 6))
        self.assertEqual(way, (0, 1))
        self.assertEqual(ahead, (10, False))
        self.assertAlmostEqual(behind[0], 6 + bernlamps.MAST)
        self.assertTrue(behind[1])

    def test_hung_the_shortest_way_across_a_junction(self):
        (_, _, (way, ahead, behind), _), = self.one(50, 6, lambda e, n: (1.0, 0.0))   # along it, where nothing holds
        self.assertAlmostEqual(abs(way[1]), 1)
        self.assertAlmostEqual(ahead[0] + behind[0], 16 + bernlamps.MAST)

    def test_stands_on_a_square(self):
        square = Streets([('Strasse_Weg', box(0, 0, 100, 100))])
        self.assertEqual(self.one(50.0, 50.0, streets=square), [(50, 50, None, None)])

    def test_a_channel_is_no_edge(self):
        street = Streets([('Strasse_Weg', box(0, 0, 100, 6)), ('Gewaesser_fliessendes', box(0, 6, 100, 6.7)), ('Strasse_Weg', box(0, 6.7, 100, 12))])
        (_, n, wire, _), = self.one(50.0, 5.0, streets=street)
        self.assertEqual(n, 5)
        self.assertAlmostEqual(wire[1][0], 7 + bernlamps.MAST)

    def test_an_arm_from_beside_the_carriageway(self):
        (e, n, (way, ahead, (length, stands)), _), = self.one(30, 1)
        self.assertEqual((e, n, ahead, stands), (30, 1, None, True))
        np.testing.assert_allclose((*way, length), (0, 1, 1 + bernlamps.MAST))

    def test_a_mast_stands_at_the_back_of_the_sidewalk(self):
        for wide in (1.8, 2.6):
            street = Streets([('Strasse_Weg', box(0, 0, 100, 12)), ('Trottoir', box(0, -wide, 100, 0))])
            (_, _, (_, _, (length, stands)), _), = self.one(30, 1, streets=street)
            self.assertTrue(stands)
            self.assertAlmostEqual(length, 1 + wide - bernlamps.BACK)
            (_, _, (_, _, (behind, mast)), _), = self.one(30, 6, streets=street)   # and that of a wire
            self.assertTrue(mast)
            self.assertAlmostEqual(behind, 6 + wide - bernlamps.BACK)

    def test_masts_on_a_broad_sidewalk(self):
        street = Streets([('Strasse_Weg', box(0, 0, 100, 12)), ('Trottoir', box(0, -5, 100, 0))])
        (_, _, (_, _, (length, _)), _), = self.one(30, 1, streets=street)   # an arm's in front
        self.assertAlmostEqual(length, 1 + bernlamps.FRONT)
        (_, _, (_, _, (behind, _)), _), = self.one(30, 6, streets=street)   # a wire's at the back
        self.assertAlmostEqual(behind, 11 - bernlamps.BACK)

    def test_a_mast_on_a_sidewalk_without_an_end(self):
        square = Streets([('Strasse_Weg', box(0, 0, 100, 12)), ('Trottoir', box(0, -50, 100, 0))])
        (_, _, (_, _, (behind, _)), _), = self.one(30, 6, streets=square)
        self.assertAlmostEqual(behind, 6 + bernlamps.FRONT)

    def test_a_mast_on_a_narrow_median(self):
        two = Streets([('Strasse_Weg', box(0, 0, 100, 8)), ('Strasse_Weg', box(0, 8.4, 100, 16))])
        (_, _, (_, _, (length, _)), _), = self.one(30, 7, streets=two)
        self.assertAlmostEqual(length, 1.2)

    def test_the_middle_of_the_carriageway_from_a_lamp(self):
        self.assertAlmostEqual(STREET.ahead((30, 1), (0, 1)), 5)
        self.assertAlmostEqual(STREET.ahead((30, 8), (0, 1)), -2)

    def test_a_mast_under_a_light_at_the_edge(self):
        self.assertEqual(self.one(30.0, 0.5), [(30, 0.5, None, None)])
        street = Streets([('Strasse_Weg', box(0, 0, 100, 12)), ('Gebaeude', box(0, -20, 100, -0.2))])   # or on the wall there
        (_, _, (_, _, (length, stands)), _), = self.one(30, 0.5, streets=street)
        self.assertAlmostEqual(length, 0.7)
        self.assertFalse(stands)

    def test_a_mast_stands_in_front_of_a_retaining_wall(self):
        # the street goes up to the wall: the mast is on it, not in the wall
        walled = Streets([('Strasse_Weg', box(0, 0, 100, 12))], [shapely.box(0, 12, 100, 14)])
        off, stands = walled.foot((50, 12), (0, 1))
        self.assertTrue(stands)
        self.assertAlmostEqual(off, -bernlamps.CLEAR)
        # and so is a lamp whose light is mapped in it
        np.testing.assert_allclose(walled.off_walls((50, 12.8)), (50, 12 - bernlamps.CLEAR))

    def test_an_arm_on_the_wall_behind_the_sidewalk(self):
        street = Streets([('Strasse_Weg', box(0, 0, 100, 12)), ('Trottoir', box(0, -2, 100, 0)), ('Gebaeude', box(0, -20, 100, -2))])
        (_, _, (_, _, (length, stands)), _), = self.one(30, 1, streets=street)
        self.assertEqual((length, stands), (3, False))

    def test_hung_near_the_edge_between_houses(self):
        between = Streets([('Strasse_Weg', box(0, 0, 100, 10)), ('Gebaeude', box(0, -3, 100, -1)), ('Gebaeude', box(0, 12, 100, 30))])
        (_, n, wire, _), = self.one(50.0, 2.5, streets=between)
        self.assertEqual((n, wire[1][1], wire[2][1]), (2.5, False, False))
        (_, n, wire, _), = self.one(50, 2.5)   # on an arm, where houses are on one side only
        self.assertIsNone(wire[1])

    def test_lights_with_one_number_hang_from_one_wire(self):
        # three carriageways 9 m wide with medians of 1 m, a lamp over each, the middle one of two heads and beside a median
        wide = Streets([('Strasse_Weg', box(0, k * 10, 100, k * 10 + 9)) for k in range(3)])
        lamps = places(np.array([[50, 4], [50, 11], [51, 12], [50, 24]], float), np.array([7, 7, 7, 7]), wide, north)
        self.assertEqual([row for *_, row in lamps], [7, 7, 7])
        masts = [(e + way[0] * d, n + way[1] * d) for e, n, (way, (a, m), (b, k)), _ in lamps for d, mast in ((a, m), (-b, k)) if mast]
        self.assertEqual(sorted(round(n, 1) for _, n in masts), [-bernlamps.MAST, 29 + bernlamps.MAST])   # at the outer edges only
        for (e, n, (way, (to, _), _), _), after in zip(lamps, lamps[1:]):   # each to the next
            self.assertAlmostEqual(e + way[0] * to, after[0])
            self.assertAlmostEqual(n + way[1] * to, after[1])

    def test_one_number_along_the_street_is_no_wire(self):
        lamps = places(np.array([[40.0, 6.0], [50.0, 6.0]]), np.array([7, 7]), STREET, north)
        self.assertEqual([row for *_, row in lamps], [None, None])

    def test_a_wire_ends_beside_the_last_carriageway(self):
        # the second lamp stands between two carriageways too far apart for a median
        two = Streets([('Strasse_Weg', box(0, 0, 100, 12)), ('Strasse_Weg', box(0, 18, 100, 28))])
        lamps = places(np.array([[50, 6], [50, 13]], float), np.array([7, 7]), two, north)
        self.assertEqual([row for *_, row in lamps], [7, 7])
        self.assertAlmostEqual(lamps[-1][2][1][0], bernlamps.MAST)

    def test_no_wire_through_a_house_or_to_another_street(self):
        two = Streets([('Strasse_Weg', box(0, 0, 100, 12)), ('Gebaeude', box(0, 14, 100, 20)), ('Strasse_Weg', box(0, 22, 100, 34)), ('Strasse_Weg', box(0, 90, 100, 102))])
        for n in (28, 96):
            lamps = places(np.array([[50, 6], [50, n]], float), np.array([7, 7]), two, north)
            self.assertEqual([row for *_, row in lamps], [None, None])

    def test_a_series_is_below_with_most_of_it(self):
        cover, tunnel, street = shapely.box(0, 0, 100, 20), shapely.LineString([(0, 10), (100, 10)]), shapely.LineString([(0, 2), (100, 2)])
        points = np.array([[10, 9], [20, 11], [30, 3], [40, 3], [200, 10]], float)
        self.assertEqual(below(points, np.array([1, 2, 3, 9, 4]), [cover], [tunnel], [street]).tolist(), [True, True, True, False, False])

    def test_a_wire_goes_over_a_median(self):
        wide = Streets([('Strasse_Weg', box(0, k * 10, 100, k * 10 + 9)) for k in range(2)])
        (_, _, wire, row), = self.one(50.0, 4.0, streets=wide)
        self.assertIsNone(row)
        self.assertAlmostEqual(wire[1][0], 15 + bernlamps.MAST)

    def test_wires_next_to_each_other_are_one(self):
        # a lamp on each side of the street, each with a number of its own, 1 m apart along it
        lamps = places(np.array([[50, 4], [51, 9]], float), np.array([1, 2]), STREET, north)
        self.assertEqual(len({row for *_, row in lamps} - {None}), 1)
        self.assertEqual(sum(mast for _, _, (_, *ends), _ in lamps for _, mast in ends), 1)
        # further along they are two
        lamps = places(np.array([[50, 4], [55, 9]], float), np.array([1, 2]), STREET, north)
        self.assertEqual([row for *_, row in lamps], [None, None])

    def test_a_lamp_beside_a_wire_joins_all_of_it(self):
        lamps = places(np.array([[50, 3], [50, 11], [51, 7]], float), np.array([7, 7, 8]), STREET, north)
        self.assertEqual([row for *_, row in lamps], [lamps[0][3]] * 3)
        self.assertEqual([round(ahead[0]) for _, _, (_, ahead, _), _ in lamps][:2], [4, 4])

    def test_a_mast_faces_the_carriageway_it_stands_at(self):
        way, off = STREET.towards((30, -0.4))
        np.testing.assert_allclose((*way, off), (0, 1, 6.4), atol=0.01)
        way, off = STREET.towards((30, 13))   # on the other side
        np.testing.assert_allclose((*way, off), (0, -1, 7), atol=0.01)
        self.assertIsNone(STREET.towards((30, -5)))

    def test_a_street_without_carriageway_that_way(self):
        self.assertTrue(STREET.reaches((30, -0.4), (0, 1), 6.4))
        self.assertFalse(STREET.reaches((30, -0.4), (0, -1), 2))
        self.assertFalse(STREET.reaches((30, -8), (0, 1), 14))   # too far from it

    def test_on_a_bridge(self):
        bridge, street, path = shapely.box(0, 0, 100, 14), shapely.LineString([(-5, 7), (105, 7)]), shapely.LineString([(50, -20), (50, 20)])
        points = np.array([[10, 0], [20, 14.5], [48, 0], [52, 14], [50, -8]], float)
        on, lines = on_deck(points, np.array([1, 2, 3, 4, 9]), [bridge], [street], [path])
        self.assertEqual((on.tolist(), dict(lines)), ([0, 0, 0, 0, -1], {0: [street]}))   # those at the path are of the same series
        deck = Deck(bridge, [street])
        np.testing.assert_allclose(deck.onto((20, 14.5)), (20, 14 - bernlamps.SIDE))
        way, off = deck.towards((20, 14 - bernlamps.SIDE))
        np.testing.assert_allclose((*way, off), (0, -1, 7 - bernlamps.SIDE), atol=0.01)
        self.assertEqual(self.one(20.0, bernlamps.SIDE, streets=deck), [(20, bernlamps.SIDE, None, None)])   # on its pole at the side
        (_, _, (_, _, (length, stands)), _), = self.one(20, 2, streets=deck)   # on an arm from there
        self.assertAlmostEqual(length, 2 - bernlamps.SIDE)
        # over the middle, near the end, which holds nothing: masts at the sides, inside
        (_, n, (way, *ends), _), = self.one(1, 6, streets=deck)
        self.assertEqual((n, way), (6, (0, 1)))
        for (far, mast), at in zip(ends, (8, 6)):
            self.assertTrue(mast)
            self.assertAlmostEqual(far, at - bernlamps.SIDE)

    def test_a_street_is_on_the_bridge_it_is_longest_in(self):
        lower, upper = shapely.box(0, 0, 30, 100), shapely.box(-50, 40, 80, 60)
        street = shapely.LineString([(15, 0), (15, 100)])
        self.assertEqual(dict(on_deck(np.zeros((1, 2)), np.array([1]), [upper, lower], [street], [shapely.LineString([(0, 0), (1, 0)])])[1]), {1: [street]})

    def test_lamps_close_together_share_the_light(self):
        alone, near = shares(np.array([[0, 0], [100, 0]]), np.full(2, 6)), shares(np.array([[0, 0], [5, 0], [10, 0]]), np.full(3, 6))
        self.assertEqual(alone.tolist(), [1, 1])
        self.assertTrue(all(near < 0.6))

    def test_lamps_are_as_high_as_those_near_them(self):
        points, kinds = np.array([[0, 0], [30, 0], [60, 0], [90, 0], [5000, 0]], float), np.array(['arm'] * 5)
        self.assertEqual(likely(points, kinds, np.array([8, math.nan, 8.2, 4, math.nan])).tolist(), [8, 8, 8.2, 4, 8])

    def test_buildings(self):
        self.assertEqual(self.one(30, 20), [])   # an arcade's
        (_, n, _, _), = self.one(30, 16.5)          # on the wall
        self.assertAlmostEqual(n, 16 - bernlamps.CLEAR)

    def test_a_wall_between_two_houses_is_no_way_out(self):
        houses = Streets([('Strasse_Weg', box(0, 0, 100, 5)), ('Gebaeude', box(0, 10, 50, 30)), ('Gebaeude', box(50, 10, 100, 30))])
        self.assertEqual(self.one(49.5, 20.0, streets=houses), [])

    def test_the_net_over_the_wankdorfplatz(self):
        lamps = bernlamps.net()
        self.assertEqual([sum(row == name for *_, row in lamps) for name in dict.fromkeys(row for *_, row in lamps)], [3, 5, 5, 5, 3])
        self.assertTrue(all(ahead[0] > 0 for _, _, (_, ahead, _), _ in lamps))

    def test_two_heads_are_one_lamp(self):
        self.assertEqual(merged([[0, 0], [1, 1], [2, 2], [9, 9]]).tolist(), [True, False, True, True])

    def test_only_what_ewb_has_not(self):
        self.assertEqual(missing([(0, 0, 6), (30, 0, 6)], np.array([[5.0, 0.0]])), [(30, 0, 6)])
        self.assertEqual(missing([], np.array([[5.0, 0.0]])), [])


if __name__ == '__main__':
    unittest.main()
