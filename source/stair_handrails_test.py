"""Tests for source/stair_handrails.py: the red rail and the submerged steps of the Aare's exits."""
import unittest

import numpy as np
import shapely

from stair_handrails import _aare_railing, _wet_steps


class StairHandrailsTest(unittest.TestCase):
    def test_aare_railing_one_sided_and_water_side(self):
        class FlatSlopeGround:
            def heights(self, pts):
                pts = np.asarray(pts, float).reshape(-1, 2)
                return 505.0 - 0.5 * pts[:, 0]  # descends toward +x

        # Bank-parallel stair (4 m long in x, 1.2 m wide in y) with Aare on the y < 0 side
        poly = shapely.box(0.0, 0.0, 4.0, 1.2)
        aare = shapely.box(-10.0, -20.0, 20.0, 0.0)
        surfaces = _aare_railing(poly, aare, FlatSlopeGround())
        self.assertTrue(len(surfaces) > 6)  # rail bar + posts
        ys = [p[1] for _, ring in surfaces for p in ring]
        # Single rail placed along the water-facing y ≈ 0.08 edge, NOT both sides
        self.assertLess(max(ys), 0.25)
        self.assertGreater(min(ys), 0.0)
        points = np.array([p for _, ring in surfaces for p in ring])
        self.assertTrue(((points[:, 0] < 0.1) | (points[:, 0] > 3.9)).all())
        self.assertAlmostEqual(points[:, 2].max(), 505.30, delta=0.04)
        tall = _aare_railing(poly, aare, FlatSlopeGround(), height=0.92)
        self.assertGreater(max(p[0] for _, ring in tall for p in ring), 4.55)

    def test_exit_continues_below_water(self):
        class Bank:
            def heights(self, pts):
                return np.where(pts[:, 0] < 4, 500.45, 500.)

        poly = shapely.box(0, -0.7, 4, 0.7)
        args = poly, np.array([2., 0]), np.array([1., 0]), 1.4
        wet = _wet_steps(*args, shapely.box(4, -5, 10, 5), Bank())
        levels = [face[0][2] for _, face in wet[::4]]
        self.assertGreater(levels[0], 500.)
        self.assertLess(levels[-1], 500.)
        self.assertEqual(_wet_steps(*args, shapely.box(0, 1, 10, 5), Bank()), [])


if __name__ == '__main__':
    unittest.main()
