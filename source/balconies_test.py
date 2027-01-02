"""How balconies are told from canopies and terraces in the scan's points (balconies.py)."""
import sys, unittest
from pathlib import Path

import numpy as np
import shapely

sys.path.insert(0, str(Path(__file__).resolve().parent))
from balconies import apart, judge, sides

# 8 m along a house, 2 m deep
OUTLINE, HOUSE = shapely.box(0, 0, 8, 2), shapely.box(0, 2, 8, 12)


def level(h, kind=6, n=120, box=(0, 0, 8, 2), seed=1):
    r = np.random.default_rng(seed)
    return np.column_stack([r.uniform(box[0], box[2], n), r.uniform(box[1], box[3], n), r.normal(h, 0.02, n), np.full(n, kind)])


GROUND = level(500, 2)
railing = lambda h: level(h, 1, 30, (0, 0, 8, 0.1))
no_roofs, eaves = lambda places: [[] for _ in places], lambda places: [[512.0] for _ in places]


class Balconies(unittest.TestCase):
    def judge(self, *levels, roofs=no_roofs):
        what, floors, _ = judge(OUTLINE, HOUSE, np.concatenate([GROUND, *levels]), roofs)
        return what, [round(h, 1) for h in floors]

    def test_stack_with_a_floor_that_is_not_seen(self):
        self.assertEqual(self.judge(level(502.8, n=20), level(508.4, n=20), level(511.9), roofs=eaves), ('balconies', [502.8, 505.6, 508.4]))

    def test_roof_over_a_stack(self):
        floors = [level(502.8, n=30), level(505.6, n=30), level(508.4)]
        self.assertEqual(self.judge(*floors), ('balconies under a roof', [502.8, 505.6, 508.4]))
        self.assertEqual(self.judge(*floors, railing(509.4)), ('balconies', [502.8, 505.6, 508.4]))

    def test_one_level(self):
        self.assertEqual(self.judge(level(503)), ('a canopy', [503.0]))
        self.assertEqual(self.judge(level(503), railing(503.9)), ('a balcony', [503.0]))

    def test_what_the_buildings_have_is_not_drawn_again(self):
        self.assertEqual(self.judge(level(503), roofs=lambda places: [[503.2] for _ in places])[1], [])

    def test_terrace(self):
        self.assertEqual(self.judge(level(500.6))[1], [])

    def test_open_sides(self):
        self.assertEqual([open_ for *_, open_ in sides(OUTLINE.exterior, HOUSE)].count(0), 1)

    def test_outlines_over_each_other(self):
        small, apart_ = shapely.box(7, 0, 10, 2), shapely.box(20, 0, 24, 2)
        found = apart([(small, HOUSE), (OUTLINE, HOUSE), (apart_, HOUSE), (shapely.box(1, 0, 3, 1), HOUSE)])
        self.assertEqual([round(outline.area, 3) for outline, _ in found], [16, 8, 4])


if __name__ == '__main__':
    unittest.main()
