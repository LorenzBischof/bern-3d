"""Tests of the bars that masts.py makes of power lines and masts; no data is needed:

    python3 -m unittest discover -s source -p '*_test.py'"""
import json, struct, unittest

import numpy as np

import masts
from city_ground import ORIGIN

E, N = ORIGIN


def tower(e, n, along, arms, top=530.0):
    return {'kind': 'tower', 'at': (E + e, N + n), 'along': along, 'top': top, 'arms': arms}


class Wires(unittest.TestCase):
    def runs(self, a, b, sag=5.0):
        """The wires' ends, those at the first tower and at the last."""
        bars = masts.Bars()
        masts.wires(bars, a, b, (500, 500), sag)
        rows = np.array([r[:6] for r in bars.rows if r[7] == masts.WIRE])
        near = lambda p, at: np.hypot(*(p[:, :2] - at['at']).T) < 6
        start, end = rows[:, :3], rows[:, :3] + rows[:, 3:]
        return start[near(start, a)], end[near(end, b)], np.vstack([start, end])

    def test_a_wire_for_each_arm_and_the_earths(self):
        arms = [[526, 4, 4], [520, 5, 0]]
        start, end, _ = self.runs(tower(0, 0, 0, arms), tower(200, 0, 0, arms))
        self.assertEqual((len(start), len(end)), (4, 4))

    def test_a_tower_turned_round_does_not_cross_them(self):
        # the second one's left is the first one's right: 10 and 190 degrees are the same line
        a, b = tower(0, 0, 5, [[526, 5, 3]]), tower(200, 0, 175, [[526, 3, 5]])
        start, end, _ = self.runs(a, b)
        side = lambda p: sorted(round(float(v)) for v in p[:, 1] - N)
        self.assertEqual(side(start), side(end))

    def test_they_hang_as_far_as_measured(self):
        *_, points = self.runs(tower(0, 0, 0, [[526, 4, 4]]), tower(200, 0, 0, [[526, 4, 4]]), sag=6.0)
        self.assertAlmostEqual(points[:, 2].min(), 520, delta=0.3)


class File(unittest.TestCase):
    def test_one_bar_ends_where_the_next_begins(self):
        bars = masts.Bars()
        p = [np.array([E + 0.333 * k, N + 0.777 * k, 500 + 0.111 * k]) for k in range(20)]
        for a, b in zip(p, p[1:]):
            bars.add(a, b, 0.03)
        data = masts.packed(bars)
        self.assertEqual(data[:4], b'CMST')
        length, = struct.unpack_from('<I', data, 8)
        n, at = json.loads(data[12:12 + length])['bars'], 12 + length
        self.assertEqual((n, at % 4), (19, 0))
        start = np.frombuffer(data, '<i4', 3 * n, at).reshape(-1, 3)
        way = np.frombuffer(data, '<i2', 3 * n, at + 12 * n).reshape(-1, 3)
        np.testing.assert_array_equal(start[:-1] + way[:-1], start[1:])


class Legs(unittest.TestCase):
    def test_on_a_slope_each_reaches_the_ground(self):
        class Slope:
            def heights(self, points):
                return 500 + 0.3 * (points[:, 0] - E)
        bars = masts.Bars()
        masts.tower(bars, tower(0, 0, 0, [[526, 4, 4]]) | {'width': 6}, 500, Slope())
        legs = [r for r in bars.rows if r[6] == 0.16][:4]
        self.assertEqual(sorted(round(r[2], 1) for r in legs), [498.6, 498.6, 500.4, 500.4])


if __name__ == '__main__':
    unittest.main()
