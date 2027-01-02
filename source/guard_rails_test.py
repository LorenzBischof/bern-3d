"""Tests of the barriers between a motorway's carriageways (guard_rails.py), with a made-up scan, and of how they are drawn:

    nix develop .#data -c python3 -m unittest discover -s source -p '*_test.py'"""
import importlib.util
import unittest

NEED = all(importlib.util.find_spec(m) for m in ('numpy', 'scipy', 'shapely'))
if NEED:
    import numpy as np
    import shapely
    import barriers
    import guard_rails as g
    import motorway
    from road_scan import Road

E, N, LONG = 2600000.0, 1200000.0, 600


class Scan:
    """Two carriageways on a slope, and `things` on them: (from, to, y, lowest, highest, points a m)."""

    def __init__(self, *things):
        rng = np.random.default_rng(1)
        x, y = rng.uniform(0, LONG, LONG * 200), rng.uniform(-5, 15, LONG * 200)
        cloud = [np.c_[x, y, rng.normal(0, 0.02, len(x))]]
        for start, end, at, low, high, many in things:
            n = int((end - start) * many)
            cloud.append(np.c_[rng.uniform(start, end, n), rng.normal(at, 0.03, n), rng.uniform(low, high, n)])
        p = np.concatenate(cloud)
        self.points = np.c_[E + p[:, 0], N + p[:, 1], 500 + 0.03 * p[:, 0] + p[:, 2], np.zeros(len(p))]

    def road(self, axis):
        return Road(axis, self.points)


def found(scan, apart=10):
    """barriers() between carriageways whose edge lines are `apart` - 7 m from each other, from y = 3.5: [(y, from, to, height, solid, scanned)]."""
    nodes = {1: (E, N), 2: (E + LONG, N), 3: (E + LONG, N + apart), 4: (E, N + apart)}
    ways = motorway.read(nodes, [(1, {'highway': 'motorway', 'lanes': '2'}, [1, 2]), (2, {'highway': 'motorway', 'lanes': '2'}, [3, 4])])
    motorway.measure(ways, type('None_', (), {'road': lambda *_: None})())
    motorway.join(ways)
    rows = []
    for line, height, solid, shown in g.barriers(ways, scan):
        c = shapely.get_coordinates(line, include_z=True) - (E, N, 500)
        np.testing.assert_allclose(c[:, 2], 0.03 * c[:, 0], atol=0.25)   # on the road
        rows.append((round(float(c[:, 1].mean()), 1), round(float(c[:, 0].min()), -1), round(float(c[:, 0].max()), -1), round(height, 1), solid, shown))
    return sorted(rows)


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class GuardRails(unittest.TestCase):
    def test_one_that_both_see_is_one(self):
        self.assertEqual(found(Scan((0, LONG, 5, 0.6, 0.8, 3))), [(5.0, 0, LONG, 0.8, False, True)])

    def test_two_beside_each_other(self):
        rows = found(Scan((0, LONG, 4.2, 0.6, 0.8, 3), (0, LONG, 5.8, 0.6, 0.8, 3)))
        self.assertEqual([row[0] for row in rows], [4.2, 5.8])

    def test_concrete_reflects_from_the_foot_up(self):   # and is wider there
        self.assertEqual(found(Scan((0, LONG, 5, 0.0, 1.1, 4), (0, LONG, 5, 0.0, 0.5, 4))), [(5.0, 0, LONG, 1.0, True, True)])

    def test_goes_on_over_a_gap(self):
        self.assertEqual(found(Scan((0, 250, 5, 0.6, 0.8, 3), (380, LONG, 5, 0.6, 0.8, 3))), [(5.0, 0, LONG, 0.8, False, True)])

    def test_one_window_of_another_kind_is_no_hole(self):
        side = g.Side([motorway.read({1: (E, N), 2: (E + 200, N)}, [(1, {'highway': 'motorway'}, [1, 2])])[0]])
        at = np.linspace(0, side.s[-1], 21)
        rows = g.scanned(side, at, [(1.0, 0.8, k == 7) for k in range(21)])
        self.assertEqual([(round(line.length), solid) for line, _, solid in rows], [(200, False)])

    def test_calculated_up_to_what_is_seen(self):
        seen, calculated = sorted(found(Scan((0, 200, 5, 0.6, 0.8, 3))), key=lambda row: row[1])
        self.assertEqual((seen[1], seen[5], calculated[2], calculated[5]), (0, True, LONG, False))
        self.assertAlmostEqual(seen[2], calculated[1], delta=1)

    def test_a_bridge_over_it_is_not_its_height(self):
        scan = Scan((0, LONG, 5, 0.6, 0.8, 3))
        p = scan.points
        over = np.abs(p[:, 0] - E - 300) < 35
        scan.points = np.r_[p[~over], p[over] + (0, 0, 6, 0)]
        _, levels = g.surface(scan.road(shapely.LineString([(E, N + 3.5), (E + LONG, N + 3.5)])))
        self.assertLess(np.abs(levels[:, 1] - 500 - 0.03 * levels[:, 0]).max(), 1.5)   # of 6
        self.assertGreater(len(levels), 45)

    def test_calculated_where_the_scan_has_none(self):
        self.assertEqual(found(Scan()), [(5.0, 0, LONG, round(g.USUAL, 1), False, False)])

    def test_none_where_the_carriageways_are_apart(self):
        self.assertEqual(found(Scan(), apart=20), [])

    def test_cars_and_bushes_are_none(self):
        rng = np.random.default_rng(2)
        cars = [(x, x + 4, y, 0.3, 1.5, 60) for x, y in zip(rng.uniform(0, LONG - 4, 12), rng.uniform(-3, 2.5, 12))]
        bush = [(0, LONG, y, 0.0, 1.4, 4) for y in np.arange(3.8, 6.3, 0.1)]
        self.assertFalse(any(shown for *_, shown in found(Scan(*cars, *bush))))

    def test_swept(self):
        faces = barriers.swept(shapely.LineString([(0, 0), (4, 0)]), lambda pts: np.full(len(pts), 10.0), [(0.3, 0), (0.1, 1)])
        corners = np.array([c for _, face in faces for c in face])
        self.assertEqual((corners.min(0).tolist(), corners.max(0).tolist()), ([0, -0.3, 10], [4, 0.3, 11]))
        middle = np.array([2, 0, 10.5])
        for _, face in faces:   # all face outwards
            a, b, c = np.array(face[:3], float)
            self.assertGreater(np.cross(b - a, c - a) @ (a - middle), 0)

    def test_on_the_deck_not_in_it(self):
        flat = lambda z: [[(-9, -9, z), (9, -9, z), (0, 9, z)]]
        decks = barriers.Surfaces(np.array(flat(12.0) + flat(14.0)))   # the scan's road is 1.4 m under the model's
        at = np.array([(0.0, 0.0)])
        self.assertEqual(decks.nearest(at, np.array([0.0]), np.array([12.6])).tolist(), [14])
        self.assertEqual(decks.nearest(at, np.array([0.0]), np.array([0.5])).tolist(), [0])

    def test_a_bridge_railing_that_it_is_is_left_out(self):
        rail = lambda *ends: {'rail': [(*end, 500) for end in ends], 'height': 1}
        own, across, paved = rail((3, 0.4), (9, 0.4)), rail((5, -20), (5, 20)), {'surface': 'wood'}
        self.assertEqual(barriers.bridges.without([own, across, paved], [shapely.LineString([(0, 0), (50, 0)])]), [across, paved])

    def test_mapped_along_it_is_left_out(self):
        rails = [shapely.LineString([(0, 0), (10, 0)])]
        rows = list(barriers.without([('fence', shapely.LineString([(0, 1), (20, 1)]), {}), ('wall', shapely.LineString([(5, -9), (5, 9)]), {})], rails, {}))
        self.assertAlmostEqual(sum(shape.length for kind, shape, _ in rows if kind == 'fence'), 9.3, places=1)
        self.assertEqual([shape.length for kind, shape, _ in rows if kind == 'wall'], [18])   # it crosses
        wall = shapely.LineString([(0, 1), (20, 1)])
        (_, _, tags), = barriers.without([('wall', wall, {})], rails, {barriers.mapped_key(wall): 1.7})
        self.assertEqual(tags, {'height': '1.7'})


if __name__ == '__main__':
    unittest.main()
