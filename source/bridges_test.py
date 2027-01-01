"""Tests for source/bridges.py, the drawn railings and chains, and for source/scanbridges.py, what finds them in the laser scan."""
import math, unittest

import numpy as np
import shapely

import barriers
from bridges import DECKS, LOOKS, Paved, bar, things
from scanbridges import USUAL, once, railings, sides, unseen

nowhere = lambda p: np.zeros(len(p), bool)
# a deck of 20 by 3 m, 10 m up, counter-clockwise
RING = np.array([(0, 0, 10), (20, 0, 10), (20, 3, 10), (0, 3, 10), (0, 0, 10)], float)


def scanned(y, height=1.1, start=0, end=20, seed=0):
    """Points as the scan has them on a railing along y: some 0.2 m to its sides."""
    r, x = np.random.default_rng(seed), np.arange(start, end, 0.25)
    return np.column_stack([x, y + r.uniform(-0.2, 0.2, len(x)), 10 + height + r.uniform(-0.05, 0.05, len(x))])


class Railings(unittest.TestCase):
    def found(self, points, paths=()):
        return [r for side in sides(RING, paths) for r in railings(side, points)]

    def test_both_sides_and_not_across_the_ends(self):
        path = shapely.LineString([(-10, 1.5), (30, 1.5)])
        found = self.found(np.concatenate([scanned(0), scanned(3, seed=1)]), [path])
        self.assertEqual(len(found), 2)
        for top, height, *_ in found:
            self.assertAlmostEqual(height, 1.1, delta=0.03)
            self.assertAlmostEqual(math.dist(top[0], top[-1]), 20, delta=0.1)
            self.assertLess(np.ptp(top[:, 1]), 0.1)

    def test_over_a_gap_under_a_tree_but_not_a_long_one(self):
        self.assertEqual(len(self.found(np.concatenate([scanned(0, end=8), scanned(0, start=12)]))), 1)
        self.assertEqual(len(self.found(np.concatenate([scanned(0, end=6), scanned(0, start=14)]))), 2)

    def test_not_from_a_few_points(self):
        self.assertEqual(self.found(scanned(0)[::12]), [])


    def test_not_a_short_piece_on_a_long_side(self):
        self.assertEqual(self.found(scanned(0, end=5)), [])

    def test_one_the_scan_misses_where_one_could_fall(self):
        south = next(side for side in sides(RING, ()) if np.ptp(side[:, 0]) > 10 and side[0, 1] == 0)
        everywhere = lambda p: np.ones(len(p), bool)
        (top, height), = unseen(south, [], everywhere, nowhere)
        self.assertEqual(height, USUAL)
        self.assertAlmostEqual(math.dist(top[0], top[-1]), 20, delta=0.1)
        self.assertGreater(top[:, 1].min(), 0)
        self.assertEqual(list(unseen(south, [], lambda p: p[:, 0] < 2, nowhere)), [])
        # the rest of a side goes on as the part that is seen
        seen = railings(south, scanned(0, height=0.9, end=10))
        (top, height), = unseen(south, seen, everywhere, nowhere)
        self.assertAlmostEqual(height, 0.9, delta=0.05)
        self.assertAlmostEqual(top[:, 0].min(), 10, delta=0.5)

    def test_none_across_the_street_where_the_deck_ends_before_it(self):
        east = next(side for side in sides(RING, ()) if np.ptp(side[:, 0]) < 1 and side[0, 0] == 20)
        everywhere = lambda p: np.ones(len(p), bool)
        self.assertEqual(len(list(unseen(east, [], everywhere, nowhere))), 1)
        self.assertEqual(list(unseen(east, [], everywhere, lambda p: p[:, 0] > 21.2)), [])


    def test_one_railing_between_two_decks(self):
        rail = lambda deck, y, a=0, b=20, z=11, measured=True: (np.array([(a, y, z), (b, y, z)], float), 1.1, measured, deck)
        self.assertEqual(len(once([rail(0, 0), rail(1, 0.2), rail(1, 3), rail(2, 0, z=16)])), 3)
        measured, rest = once([rail(0, 0, 0, 30, measured=False), rail(1, 0.1)])
        self.assertTrue(measured[2])
        self.assertAlmostEqual(rest[0][0][0], 21, delta=0.6)
        # nothing of what is left between two others when it is short
        self.assertEqual(len(once([rail(0, 0), rail(0, 0, 21.5, 40), rail(1, 0.1, 12, 28, measured=False)])), 2)

    def test_a_deck_s_own_railings_meet(self):
        ends = [(np.array([(a, 0, 11), (b, 0, 11)], float), 1.1, measured, 0) for a, b, measured in ((0, 10, True), (10, 20, False))]
        self.assertEqual([r[0][:, 0].tolist() for r in once(ends)], [[0, 10], [10, 20]])


class Drawn(unittest.TestCase):
    def test_a_bars_faces_look_outwards(self):
        for q in ((5, 0, 0), (0, 0, 3), (0, 0, -3), (3, -2, 1), (-4, 1, -2)):
            for _, face in bar((0, 0, 0), q, 0.1, 0.2):
                a, b, c = np.array(face[:3])
                self.assertGreater(np.cross(b - a, c - a) @ (np.mean(face, 0) - np.array(q) / 2), 0)

    def test_a_railing_stands_on_its_deck(self):
        (_, kind, faces, _), = things([{'rail': [[0, 0, 11], [20, 0, 12]], 'height': 1.0}])
        z = [p[2] - p[0] / 20 for _, f in faces for p in f]
        self.assertEqual(kind, 'railing')
        self.assertAlmostEqual(max(z), 11, delta=0.02)
        self.assertTrue(9.8 < min(z) < 10)

    def test_every_look_is_drawn(self):
        for name in LOOKS:
            (_, _, faces, colour), = things([{'name': name, 'rail': [[0, 0, 11], [20, 5, 11]], 'height': 1.0}])
            self.assertEqual(colour, LOOKS[name]['colour'])
            self.assertTrue(np.isfinite([p for _, f in faces for p in f]).all())

    def test_a_chain_hangs_between_its_masts(self):
        row = {'rail': [[0, 0, 11], [50, 0, 11]], 'height': 1.0, 'chain': [[0, 0, 15], [50, 0, 15]], 'low': 10.5,
               'anchors': [[-8, 0, 9], [58, 0, 9]], 'feet': [8, 9]}
        _, (_, kind, faces, _) = things([row])
        p = np.array([q for _, f in faces for q in f])
        self.assertEqual(kind, 'chain')
        self.assertAlmostEqual(p[np.abs(p[:, 0] - 25) < 2][:, 2].max(), 10.5, delta=0.15)
        self.assertAlmostEqual(p[:, 0].min(), -8, delta=0.1)
        self.assertLess(p[np.abs(p[:, 0]) < 0.3][:, 2].min(), 8)   # its mast reaches the ground


class Fences(unittest.TestCase):
    def test_a_mapped_fence_stands_on_the_deck_not_on_the_arch_under_it_or_a_roof(self):
        flat = lambda y0, y1, z, x=20: [[(0, y0, z), (x, y0, z), (x, y1, z)], [(0, y0, z), (x, y1, z), (0, y1, z)]]
        # a deck with a parapet a metre high along its edge, an arch under it and a house on it
        decks = barriers.Surfaces(np.array(flat(0, 9, 30) + flat(0, 0.3, 31) + flat(0, 1, 12, 18) + flat(0, 6, 36, 12), float))
        at, ground = np.array([(10.0, 0.5)]), np.array([0.0])
        self.assertEqual(decks.deck(at, ground, True)[0], 30)
        self.assertEqual(decks.deck(at, ground, False)[0], 0)   # one at street level under it

    def test_nor_on_a_roof_where_the_deck_does_not_reach(self):
        flat = lambda x0, x1, z: [[(x0, 0, z), (x1, 0, z), (x1, 5, z)], [(x0, 0, z), (x1, 5, z), (x0, 5, z)]]
        decks = barriers.Surfaces(np.array(flat(0, 30, 30) + flat(31, 39, 36), float))
        at, ground = np.array([(20.0, 1), (35, 1)]), np.array([0.0, 30])
        most = decks.highest(at, ground)
        np.testing.assert_allclose(decks.deck(at, ground, True, most), [30, 30])
        self.assertEqual(decks.highest(at[1:], ground[1:]), math.inf)

    def test_one_mapped_along_a_railing_is_the_railing(self):
        rails = barriers.Railings([{'rail': [[0, 0, 11], [20, 0, 11]], 'height': 1.0}, {'at': [1, 1]}])
        beside, away = shapely.LineString([(5, 0.4), (7, 0.4)]), shapely.LineString([(5, 3), (7, 3)])
        self.assertTrue(shapely.union_all(list(rails.along(beside, 10, 11.1))).contains(beside))
        self.assertEqual(list(rails.along(beside, 4, 5.1)), [])   # on the street below
        self.assertEqual(list(rails.along(away, 10, 11.1)), [])


class Decks(unittest.TestCase):
    def test_colour_and_whether_it_is_thin(self):
        paved = Paved([{'at': [1, 1], 'surface': 'wood', 'thin': True}, {'at': [11, 1], 'thin': True}])
        self.assertEqual(paved.on(shapely.box(0, 0, 5, 5)), (DECKS['wood'], True))
        self.assertEqual(paved.on(shapely.box(10, 0, 20, 5)), (None, True))
        self.assertEqual(paved.on(shapely.box(30, 0, 40, 5)), (None, False))
        self.assertEqual(Paved([]).on(shapely.box(0, 0, 5, 5)), (None, False))


class OnDeck(unittest.TestCase):
    """barriers.py: which fences without bridge tags run onto a bridge, and the gaps in those that are its railings."""

    def test_a_level_railing_past_an_abutment(self):
        ground, level = np.array([30, 30, 24, 23.0]), np.full(4, 30.0)
        self.assertTrue(barriers.on_deck(ground, level, (False, True)))
        self.assertFalse(barriers.on_deck(ground, level, (False, False)))   # it ends in the air, with nothing to go on as

    def test_not_under_a_deck_that_crosses(self):
        self.assertFalse(barriers.on_deck(np.full(4, 24.0), np.array([24, 30, 30, 24.0]), (False, False)))

    def test_the_opening_where_stairs_leave(self):
        line = shapely.LineString([(0, 0), (30, 0)])
        rails = [shapely.box(-1, -1, 10, 1), shapely.box(12.3, -1, 20, 1), shapely.box(27, -1, 31, 1)]
        (gap,) = barriers.openings(line, rails)
        self.assertAlmostEqual(gap.bounds[0], 10, delta=0.05)
        self.assertAlmostEqual(gap.bounds[2], 12.3, delta=0.05)


if __name__ == '__main__':
    unittest.main()
