"""Tests of the traffic signals that need no data:

    python3 -m unittest discover -s source -p '*_test.py'"""
import math, unittest

import numpy as np

import bernsignals
import signals


class Parts(unittest.TestCase):
    """What a mast is made of."""

    def test_sizes_of_the_manual(self):
        head = {'kind': 'car', 'facing': 0, 'road': 0}
        mast, car, box = signals.parts({'heads': [head], 'boxes': [180]})
        self.assertEqual((mast[0], mast[5]), ('mast', signals.MAST))
        self.assertEqual((car[0], car[3]), ('car', 2.35))
        self.assertGreater(car[1], 0)   # in front of the mast
        self.assertLess(box[1], 0)

    def test_over_the_street(self):
        mast = {'arms': [{'towards': 90, 'length': 5, 'up': 6.1}], 'heads': [{'kind': 'over', 'facing': 0, 'road': 1, 'arm': 0, 'out': 4.7}]}
        pole, arm, over = signals.parts(mast)
        self.assertGreater(over[3], 4.5)   # vehicles pass below
        self.assertAlmostEqual(over[2], 4.7)
        self.assertGreater(pole[5], arm[3])

    def test_two_that_look_the_same_way(self):
        _, a, b = signals.parts({'heads': [{'kind': 'car', 'facing': 0, 'road': 0}, {'kind': 'tram', 'facing': 10, 'road': 0}]})
        self.assertGreater(math.dist(a[1:3], b[1:3]), 0.27)   # a head is 266 mm wide


class Stands(unittest.TestCase):
    """On a deck or under it."""

    def test_as_the_junction(self):
        class Ground:
            def heights(self, at): return np.array([math.nan if n else 10.0 if e else 15.2 for e, n in at])

        class Decks:
            def height(self, e, n, near, reach): return 15.0 if e and not n else math.nan
        masts = [{'at': (e, 0), 'junction': j} for e, j in ((0, 1), (1, 1), (1, 2))] + [{'at': (1, 0), 'junction': 3, 'deck': True}]
        self.assertEqual(signals.stands(masts, Ground(), Decks()), [15.2, 15, 10, 15])
        # one beyond the ground tells nothing about its junction
        self.assertEqual(signals.stands([{'at': (1, 1), 'junction': 3}, masts[3]], Ground(), Decks())[1], 15)


class Finding(unittest.TestCase):
    """Reading the scan's points."""

    def test_clusters(self):
        points = np.array([(0, 0, 1), (0.3, 0, 2), (0.6, 0, 3), (5, 0, 1)])
        self.assertEqual(sorted(map(len, bernsignals.clusters(points, 0.4))), [1, 3])

    def test_arm(self):
        class Street:   # 10 m of carriageway beside x = 0
            def beside(self, p): return max(0.0, min(p[0], 10 - p[0]))
            def over(self, p): return 0 < p[0] < 10
            def islands_on(self, a, b): return []

        class Scan:
            high = np.array([(x, 0.05 * (-1) ** k, 6.1) for k, x in enumerate(np.arange(-0.8, 5, 0.4))])
        (root, tip, up), = bernsignals.arms(Scan, Street())
        self.assertLess(root[0], tip[0])
        self.assertAlmostEqual(up, 6.1)
        # as wide as it is long, it is no arm
        Scan.high = np.array([(x, y, 6.1) for x in np.arange(0, 5, 0.5) for y in np.arange(0, 5, 0.5)])
        self.assertEqual(bernsignals.arms(Scan, Street()), [])

    def test_a_head_on_each_arm(self):
        mast = {'heads': []}
        for arm in (0, 1, 1):
            bernsignals.head(mast, 'over', np.array([1.0, 0]), 0, arm=arm, out=4.7)
        self.assertEqual([h['arm'] for h in mast['heads']], [0, 1])

    def test_junction_has_two_streets(self):
        east, north = np.array([1.0, 0]), np.array([0, 1.0])
        label, road = bernsignals.junctions(np.array([(0, 0), (5, 0), (0, 5), (500, 0)]), [east, -east, north, north])
        self.assertEqual(len(set(label[:3])), 1)
        self.assertNotEqual(label[0], label[3])
        self.assertEqual((road(label[0], east), road(label[0], -east), road(label[0], north)), (0, 0, 1))
        self.assertEqual(road(label[3], north), 0)


if __name__ == '__main__':
    unittest.main()
