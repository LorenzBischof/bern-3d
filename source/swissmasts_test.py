"""Tests of what swissmasts.py reads out of the laser scan's points; no data is needed:

    python3 -m unittest discover -s source -p '*_test.py'"""
import unittest

import numpy as np

from swissmasts import sag, slim, tip, tower

AT = np.array([2600000.0, 1200000.0])


class Tower(unittest.TestCase):
    def test_its_arms_and_top(self):
        rng = np.random.default_rng(1)
        shaft = np.column_stack([rng.uniform(-0.5, 0.5, (200, 2)), np.linspace(502, 530, 200)])
        arms = [np.column_stack([np.zeros(30), np.linspace(-r, l, 30), np.full(30, z)]) for z, l, r in ((526, 4, 4), (521, 6, 3))]
        points = np.vstack([shaft, *arms])
        points[:, :2] += AT + (0.8, -0.6)   # mapped a metre off
        found = tower(points, AT, 0, 500)
        self.assertLess(np.hypot(*(found['at'] - AT - (0.8, -0.6))), 0.4)
        self.assertAlmostEqual(found['top'], 530, delta=0.1)
        for arm, wanted in zip(found['arms'], ((526, 4, 4), (521, 6, 3)), strict=True):
            np.testing.assert_allclose(arm, wanted, atol=0.6)

    def test_a_tree_is_none(self):
        points = np.column_stack([np.random.default_rng(1).normal(0, 2, (300, 2)) + AT, np.linspace(502, 511, 300)])
        self.assertIsNone(tower(points, AT, 0, 500))


class Sag(unittest.TestCase):
    ENDS = [tuple(np.array([AT[0] + x, AT[1] + y, z]) for x in (0, 200)) for y in (-4, 4) for z in (526, 522)]

    def points(self, hang, levels):
        t = np.linspace(0.05, 0.95, 25)
        return np.vstack([np.column_stack([AT[0] + 200 * t, np.full(25, AT[1] + y), z - 4 * hang * t * (1 - t)]) for y in (-4, 4) for z in levels])

    def test_of_wires_over_each_other(self):
        self.assertAlmostEqual(sag(self.points(5, (526, 522)), self.ENDS), 5, delta=0.3)

    def test_too_few_points(self):
        self.assertIsNone(sag(self.points(5, (526,))[::8], self.ENDS))


class Mast(unittest.TestCase):
    def test_a_thin_one_beside_a_hedge(self):
        mast = np.column_stack([np.full(12, AT[0] + 1), np.full(12, AT[1]), np.linspace(502, 514, 12)])
        hedge = np.column_stack([AT[0] - 2 + np.random.default_rng(1).uniform(-0.6, 0.6, (80, 1))[:, 0], AT[1] + np.linspace(-3, 3, 80), np.full(80, 502)])
        middle, top = slim(np.vstack([mast, hedge]), AT, 500, 6)
        self.assertAlmostEqual(middle[0] - AT[0], 1, delta=0.1)
        self.assertAlmostEqual(top, 514)

    def test_left_is_left(self):
        np.testing.assert_allclose(tip({'at': AT, 'along': 0}, [520, 3, 2], 1), (*(AT + (0, 3)), 520))


if __name__ == '__main__':
    unittest.main()
