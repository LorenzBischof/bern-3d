import unittest

import numpy as np

import bernlamps
from bernlamps import Streets, merged, missing, places, shares

box = lambda e0, n0, e1, n1: [[(e0, n0), (e1, n0), (e1, n1), (e0, n1), (e0, n0)]]
# a street 12 m wide to the east, in two areas, with a house along its north side only
STREET = Streets([('Strasse_Weg', box(0, 0, 50, 12)), ('Strasse_Weg', box(50, 0, 100, 12)), ('Gebaeude', box(0, 16, 100, 30))])
north = lambda e, n: (0.0, 1.0)


class Lamps(unittest.TestCase):
    def one(self, e, n, facing=north):
        return places(np.array([[e, n]], float), STREET, facing)

    def test_hung_from_the_house_and_a_mast(self):
        (e, n, (way, ahead, behind)), = self.one(50, 6)   # on the seam of the two areas, which is no edge
        self.assertEqual((e, n), (50, 6))
        self.assertEqual(way, (0, 1))
        self.assertEqual(ahead, (10, False))
        self.assertAlmostEqual(behind[0], 6 + bernlamps.MAST)
        self.assertTrue(behind[1])

    def test_hung_the_shortest_way_across_a_junction(self):
        (_, _, (way, ahead, behind)), = self.one(50, 6, lambda e, n: (1.0, 0.0))   # along it, where nothing holds
        self.assertAlmostEqual(abs(way[1]), 1)
        self.assertAlmostEqual(ahead[0] + behind[0], 16 + bernlamps.MAST)

    def test_stands_on_a_square(self):
        square = Streets([('Strasse_Weg', box(0, 0, 100, 100))])
        self.assertEqual(places(np.array([[50.0, 50.0]]), square, north), [(50, 50, None)])

    def test_a_channel_is_no_edge(self):
        street = Streets([('Strasse_Weg', box(0, 0, 100, 6)), ('Gewaesser_fliessendes', box(0, 6, 100, 6.7)), ('Strasse_Weg', box(0, 6.7, 100, 12))])
        (_, n, wire), = places(np.array([[50.0, 5.0]]), street, north)
        self.assertEqual(n, 5)
        self.assertAlmostEqual(wire[1][0], 7 + bernlamps.MAST)

    def test_a_masts_head_goes_back_to_the_edge(self):
        (e, n, wire), = self.one(30, 1)
        self.assertIsNone(wire)
        self.assertAlmostEqual(e, 30)
        self.assertAlmostEqual(n, -bernlamps.MAST)

    def test_hung_near_the_edge_between_houses(self):
        between = Streets([('Strasse_Weg', box(0, 0, 100, 10)), ('Gebaeude', box(0, -3, 100, -1)), ('Gebaeude', box(0, 12, 100, 30))])
        (_, n, wire), = places(np.array([[50.0, 2.5]]), between, north)
        self.assertEqual((n, wire[1][1], wire[2][1]), (2.5, False, False))
        (_, n, wire), = self.one(50, 2.5)   # a mast's, where houses are on one side only
        self.assertIsNone(wire)

    def test_lamps_close_together_share_the_light(self):
        alone, near = shares(np.array([[0, 0], [100, 0]])), shares(np.array([[0, 0], [5, 0], [10, 0]]))
        self.assertEqual(alone.tolist(), [1, 1])
        self.assertTrue(all(near < 0.6))

    def test_buildings(self):
        self.assertEqual(self.one(30, 20), [])   # an arcade's
        (_, n, _), = self.one(30, 16.5)          # on the wall
        self.assertAlmostEqual(n, 16 - bernlamps.CLEAR)

    def test_a_wall_between_two_houses_is_no_way_out(self):
        houses = Streets([('Strasse_Weg', box(0, 0, 100, 5)), ('Gebaeude', box(0, 10, 50, 30)), ('Gebaeude', box(50, 10, 100, 30))])
        self.assertEqual(places(np.array([[49.5, 20.0]]), houses, north), [])

    def test_two_heads_are_one_lamp(self):
        self.assertEqual(merged([[0, 0], [1, 1], [2, 2], [9, 9]]).tolist(), [True, False, True, True])

    def test_only_what_ewb_has_not(self):
        self.assertEqual(missing([(0, 0, 6), (30, 0, 6)], np.array([[5.0, 0.0]])), [(30, 0, 6)])
        self.assertEqual(missing([], np.array([[5.0, 0.0]])), [])


if __name__ == '__main__':
    unittest.main()
