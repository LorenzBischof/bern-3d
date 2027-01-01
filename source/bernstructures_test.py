import unittest
from unittest import mock

import numpy as np
import shapely
import shapely.affinity

import bernstructures
from bernstructures import end_walls, joined, seen_sides, straight, surveyed
from citybuildings import normals
from citybuildings_test import facing, house


def survey(**kinds):
    """The survey with one area of each kind, for surveyed()."""
    def objects(box, layer):
        for kind, area in kinds.items():
            if (layer == 'SOSF') == (kind == 'Bruecke_Passerelle'):
                yield kind, [shapely.get_coordinates(area).tolist()]
    return mock.patch.multiple(bernstructures, survey_objects=objects), mock.patch('under_bridges.survey_objects', objects)


class SeenSides(unittest.TestCase):
    def test_a_closed_box_is_wound_outwards(self):
        box = house(eave=0)
        wrong = box.copy()
        wrong[::3] = wrong[::3, ::-1]
        self.assertEqual(facing(seen_sides(np.concatenate([wrong, box]))), facing(box))

    def test_a_railings_bar_without_sides_is_drawn_both_ways(self):
        bar = house(eave=0)[8:] * (1, 0.01, 0.1 / 6) + (0, 0, 500)   # a bottom and a top, 10 cm apart
        for given in (bar, bar[:, ::-1]):
            self.assertEqual(facing(seen_sides(given)), facing(bar) | facing(bar[:, ::-1]))

    def test_a_pier_without_its_ends_gets_them(self):
        def pier(x, y, z, sides):   # upright walls, each in two parts one over the other
            c = [(0, 0), (x, 0), (x, y), (0, y), (0, 0)]
            return np.array([t for k in sides for low, high in ((0, z / 2), (z / 2, z))
                             for a, b in zip(c[k:], c[k + 1:k + 2])
                             for t in (((*a, low), (*b, low), (*b, high)), ((*a, low), (*b, high), (*a, high)))], float)
        added = end_walls(pier(14, 5, 26, (0, 2)))
        self.assertEqual(len(added), 4)   # both ends, and nothing across the walls there are
        self.assertEqual({tuple(np.unique(t[:, 0])) for t in added}, {(0,), (14,)})
        lids = np.array([[(0, 0, z), (14, a, z), (b, 5, z)] for z in (0, 26) for a, b in ((0, 14), (5, 0))], float)
        ends = [t for t in seen_sides(np.concatenate([pier(14, 5, 26, (0, 2)), lids])) if np.ptp(t[:, 0]) == 0]
        self.assertEqual(len(ends), 4)
        self.assertEqual([normals(t[None])[0, 0] for t in ends], [1 if t[0, 0] else -1 for t in ends])   # seen from outside only
        arch = np.array([[(14, 1, 26), (14, 4, 26), (14, 2.5, 10)]])
        self.assertEqual(len(end_walls(np.concatenate([pier(14, 5, 26, (0, 2)), arch]))), 2)   # a wall with an opening under it
        self.assertEqual(len(end_walls(pier(14, 5, 26, range(4)))), 0)   # a whole one
        twins = end_walls(np.concatenate([pier(14, 2, 20, (0, 2)), pier(14, 2, 20, (0, 2)) + (0, 5, 0)]))
        self.assertEqual(len(twins), 8)   # each its own ends
        self.assertEqual(max(np.ptp(t[:, 1]) for t in twins), 2)
        in_line = np.concatenate([pier(5, 1, 10, (0,)), pier(5, 1, 10, (0,)) + (8, 0, 0)])
        self.assertEqual(len(end_walls(in_line)), 0)   # the gap between two walls in a row
        self.assertEqual(len(end_walls(pier(14, 5, 3, (0, 2)))), 0)      # a deck's ends stay open


class Outlines(unittest.TestCase):
    def outline(self, area, **kinds):
        own, bridges = survey(**kinds)
        with own, bridges:
            return surveyed(area)[0]

    def test_a_surveyed_bridge_is_taken_whole(self):
        bridge = shapely.box(0, 0, 40, 10)
        ragged = shapely.union(shapely.box(1, 1, 38, 9), shapely.box(5, 0, 9, 11))
        self.assertLess(shapely.symmetric_difference(self.outline(ragged, Bruecke_Passerelle=bridge), bridge).area, 0.1)

    def test_a_cell_beside_a_surveyed_bridge_is_not_deck(self):
        bridge = shapely.box(0, 0, 40, 3)
        ragged = shapely.union(bridge, shapely.Polygon([(18, 3), (20, 5.3), (22, 3)]))
        self.assertLess(shapely.symmetric_difference(self.outline(ragged, Bruecke_Passerelle=bridge), bridge).area, 0.1)

    def test_a_deck_ends_at_the_streets_edge(self):
        street = shapely.box(-50, 0, 90, 10)
        found = self.outline(shapely.box(0, 1, 40, 11), Strasse_Weg=street)
        self.assertAlmostEqual(found.bounds[1], 0, places=2)
        self.assertAlmostEqual(found.bounds[3], 10, places=2)
        # but not further along the street than the scan has it
        self.assertLessEqual(found.bounds[2], 40 + bernstructures.OUTLINE)

    def test_a_narrow_deck_the_survey_has_not_stays(self):
        deck = shapely.box(0, 0, 40, 2.2)
        self.assertLess(shapely.symmetric_difference(self.outline(deck), deck).area, 0.1)


class Straight(unittest.TestCase):
    def ragged(self, width):
        """A deck of 20 m at an angle in the scan's cells of 1 m."""
        turned = shapely.affinity.rotate(shapely.box(0, 0, 20, width), 25)
        e, n = (v.ravel() for v in np.meshgrid(np.arange(-5, 25), np.arange(-15, 20)))
        cells = shapely.box(e, n, e + 1, n + 1)
        return turned, shapely.union_all(cells[shapely.contains(turned, shapely.centroid(cells))])

    def test_a_narrow_deck_in_cells(self):
        deck, cells = self.ragged(3)
        found = straight(cells)
        self.assertEqual(len(found.exterior.coords), 5)
        self.assertAlmostEqual(found.area, cells.area, places=3)
        self.assertGreater(shapely.intersection(found, deck).area, 0.85 * deck.area)

    def test_not_a_wide_or_a_bent_one(self):
        wide = self.ragged(9)[1]
        self.assertIs(straight(wide), wide)
        bent = shapely.union(shapely.box(0, 0, 20, 2), shapely.box(18, 0, 20, 15))
        self.assertIs(straight(bent), bent)


class Joined(unittest.TestCase):
    def decks(self, over):
        """Two decks of 10 by 10 m, 8 m apart, and what is over the gap."""
        e, n = np.meshgrid(np.arange(10) + 0.5, np.arange(10) + 0.5)
        one = np.stack([e.ravel(), n.ravel()], 1)
        cells, plan = np.concatenate([one, one + (18, 0)]), np.array([over])
        return joined([np.arange(100), np.arange(100, 200)], cells, np.full(200, 5.0), np.array([10.0]), shapely.STRtree(plan))

    def test_under_a_higher_bridge(self):
        self.assertEqual(len(self.decks(shapely.box(8, -5, 20, 15))), 1)

    def test_not_across_an_open_gap(self):
        self.assertEqual(len(self.decks(shapely.box(8, -5, 13, 15))), 2)

    def test_no_deck_large_enough(self):
        self.assertEqual(joined([], np.zeros((0, 2)), np.zeros(0), np.zeros(0), shapely.STRtree([])), [])


if __name__ == '__main__':
    unittest.main()
