"""Tests of finding walls that two sources draw (doubled_walls.py), and of drawing each once (barriers.py); no data is needed:

    python3 -m unittest discover -s source -p '*_test.py'"""
import unittest

import numpy as np
import shapely

import barriers
from doubled_walls import Model

UP = lambda p: np.where(p[:, 1] > 0.3 - 1e-6, 503.0, 500.0)   # a garden 3 m over the street, behind a wall from 0 to 0.3


def box(south, north, low=500, high=503, west=0, east=20):
    faces = barriers.solid(shapely.box(west, south, east, north), lambda p: np.zeros(len(p)), (low, high))
    return np.array([(p[0], p[i], p[i + 1]) for _, p in faces for i in range(1, len(p) - 1)])


class DoubledWalls(unittest.TestCase):
    def share(self, faces, model):
        area, double = Model(model).doubled(faces)
        return double.sum() / area.sum()

    def test_one_in_front_of_the_other(self):
        self.assertGreater(self.share(box(-0.4, 0), box(0, 0.4)), 0.4)   # its front; the back faces the other way

    def test_one_within_the_other_is_not_seen(self):
        self.assertLess(self.share(box(0.1, 0.2, west=1, east=19), box(0, 0.4)), 0.01)

    def test_walls_apart_or_across(self):
        self.assertEqual(self.share(box(-5, -4.7), box(0, 0.4)), 0)
        self.assertLess(self.share(box(-8, -0.01, west=9, east=9.3), box(0, 0.4)), 0.05)


class SurveyWall(unittest.TestCase):
    def test_goes_from_its_foot_to_the_higher_side(self):
        wall = barriers.Wall(shapely.box(0, 0, 20, 0.3), UP)
        self.assertTrue(wall.steps)
        points = np.array([[p for _, face in wall.solid(wall.shape, 0.15) for p in face]]).reshape(-1, 3)
        self.assertAlmostEqual(points[:, 2].min(), 500 - 0.08)
        self.assertAlmostEqual(points[:, 2].max(), 503.15)
        self.assertEqual({round(z, 2) for z in points[:, 2]}, {499.92, 503.15})   # and level

    def test_what_the_model_has_is_left_out_along_it(self):
        wall = barriers.Wall(shapely.box(0, 0, 20, 0.3), UP)
        left = wall.shape.difference(shapely.union_all(wall.modelled(barriers.Surfaces(box(-0.2, 0.2, west=0, east=8), walls_only=True), 0.15)[0]))
        self.assertAlmostEqual(left.area, 12 * 0.3, delta=0.15)
        across = wall.shape.difference(shapely.union_all(wall.modelled(barriers.Surfaces(box(0.3, 8, west=9, east=9.3), walls_only=True), 0.15)[0]))
        self.assertGreater(across.area, 19 * 0.3)

    def test_the_model_has_only_the_upper_part(self):
        wall = barriers.Wall(shapely.box(0, 0, 20, 0.3), UP)
        whole, upper = wall.modelled(barriers.Surfaces(box(-0.2, 0.2, low=502, high=506), walls_only=True), 0.15)
        self.assertEqual(whole, [])
        self.assertEqual({z for _, z in upper}, {502})
        self.assertAlmostEqual(max(p[2] for _, face in wall.solid(wall.shape, 0.15, 502) for p in face), 502)


if __name__ == '__main__':
    unittest.main()
