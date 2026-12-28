"""How transit.py takes a bus's line round a corner."""
import unittest

import numpy as np

from transit import BUS_STEP, LANE, offset, rounded


def turns(points):
    """The degrees the line through points turns at each."""
    d = np.diff(points, axis=0)
    a, b = d[:-1], d[1:]
    return np.degrees(np.arctan2(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0], (a * b).sum(1)))


class Rounded(unittest.TestCase):
    def corner(self, side):
        steps = np.arange(0, 40.5, BUS_STEP)
        road = np.vstack([np.c_[steps, steps * 0], np.c_[steps[1:] * 0 + 40, side * steps[1:]]])
        along = np.r_[0, np.cumsum(np.hypot(*np.diff(road, axis=0).T))]
        return offset(road, np.full(len(road) - 1, 1.5 * LANE)), along

    def test_no_running_back(self):
        for side in (1, -1):
            (lane, shift), along = self.corner(side)
            line = rounded(lane, along, [0, len(lane) - 1], shift)
            self.assertLess(np.abs(turns(line)).max(), 30)
            self.assertAlmostEqual(turns(line).sum(), side * 90, places=3)
        # on the inside of the corner the lane itself does run back
        self.assertGreater(np.abs(turns(self.corner(-1)[0][0])).max(), 90)

    def test_stops_and_straights_stay(self):
        (lane, shift), along = self.corner(1)
        line = rounded(lane, along, [0, 22, len(lane) - 1], shift)
        for k in (0, 5, 22, -1):
            np.testing.assert_allclose(line[k], lane[k], atol=1e-6)


if __name__ == '__main__':
    unittest.main()
