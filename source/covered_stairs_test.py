import unittest

import numpy as np
import shapely

from covered_stairs import Surface, room_at_foot, roofs
from swissground import own_ground


def slab(corners):
    """A roof's top from its corners, counter-clockwise from above."""
    a, b, c, d = np.array(corners, float)
    return np.array([(a, b, c), (a, c, d)])


# falls 10 m over 20 to the east, 3 m wide, then 5 m level; and a level one over it that touches it nowhere
SLOPE = slab([(0, 0, 20), (20, 0, 10), (20, 3, 10), (0, 3, 20)])
LANDING = slab([(20, 0, 10), (25, 0, 10), (25, 3, 10), (20, 3, 10)])
HALL = slab([(-9, 0, 27), (1, 0, 27), (1, 3, 27), (-9, 3, 27)])


class CoveredStairs(unittest.TestCase):
    def test_tops_that_hang_together(self):
        self.assertEqual(sorted(len(top) for top in roofs(np.concatenate([SLOPE, LANDING, HALL]))), [2, 4])

    def test_heights(self):
        found = Surface(SLOPE).heights(np.array([(0, 0), (10, 1), (20, 3), (30, 1)], float))
        np.testing.assert_allclose(found, [20, 15, 10, np.nan], atol=1e-6)

    def test_its_height_over_the_ground_at_its_foot(self):
        roof = Surface(roofs(np.concatenate([SLOPE, LANDING]))[0])
        stairs = shapely.box(-2, 0.5, 26, 2.5)
        # the terrace beside the stair is as high as the roof, and under it the scan sees none
        scan = lambda p: np.where((p[:, 0] > 25), 6.7, np.where(p[:, 1] > 3, 15.0, np.nan))
        self.assertAlmostEqual(room_at_foot(roof, scan, stairs), 3.3, places=2)
        self.assertIsNone(room_at_foot(roof, lambda p: np.full(len(p), np.nan), stairs))

    def test_wins_over_the_terrain(self):
        self.assertIsNone(own_ground(np.zeros((0, 3))))
        own = own_ground(np.array([(10.0, 1.0, 99.0), (40.0, 1.0, 5.0)]), [Surface(SLOPE)])
        np.testing.assert_allclose(own(np.array([(10.0, 1.0), (40.0, 1.0), (60.0, 1.0)])), [15, 5, np.nan], atol=1e-6)


if __name__ == '__main__':
    unittest.main()
