import unittest
from unittest import mock

import numpy as np

import swissbuildings
from citybuildings import cleaned, normals, once, outward, surfaces, uncovered


def house(e=0, n=0, size=10, eave=0.5):
    """A flat-roofed house of `size` m wound outwards: walls and slab, and a roof as a sheet that reaches over the walls."""
    a, b, h = 0, size, 6
    quads = [[(a, a, 0), (b, a, 0), (b, a, h), (a, a, h)], [(b, a, 0), (b, b, 0), (b, b, h), (b, a, h)],
             [(b, b, 0), (a, b, 0), (a, b, h), (b, b, h)], [(a, b, 0), (a, a, 0), (a, a, h), (a, b, h)],
             [(a, a, 0), (a, b, 0), (b, b, 0), (b, a, 0)],
             [(a - eave, a - eave, h), (b + eave, a - eave, h), (b + eave, b + eave, h), (a - eave, b + eave, h)]]
    tris = np.array([t for p, q, r, s in quads for t in ((p, q, r), (p, r, s))], float)
    return tris + (e, n, 500)


def facing(tris):
    """The triangles with the way they are wound, whatever corner each starts at."""
    return {min(tuple(map(tuple, np.roll(t, k, 0))) for k in range(3)) for t in tris}


class Cleaned(unittest.TestCase):
    def test_wound_inwards(self):
        right = house()
        for flip in (slice(None), slice(0, 8), slice(10, 12), slice(None, None, 3)):
            wrong = right.copy()
            wrong[flip] = wrong[flip, ::-1]
            self.assertEqual(facing(outward(once(wrong))), facing(right))

    def test_dormer(self):
        """A box of its own on a roof with a ceiling under it, so that an even number of surfaces is under what is inside the box."""
        box = np.delete(house(4, 4, size=2, eave=0), (8, 9), 0) + (0, 0, 6)
        floor = house(4, 4, size=2, eave=0)[8:10] + (0, 0, 6.5)
        rest = np.concatenate([house(), house(eave=0)[10:] - (0, 0, 1), floor])
        found = facing(outward(once(np.concatenate([rest, box[:, ::-1]]))))
        self.assertLessEqual(facing(box), found)

    def test_copies(self):
        right = house()
        self.assertEqual(facing(outward(once(np.concatenate([right, right[:, ::-1], right])))), facing(right))

    def test_slab(self):
        tris = cleaned(house())
        self.assertEqual(len(tris), 10)
        self.assertGreater(normals(tris)[:, 2].min(), -0.1)

    def test_nothing_left(self):
        self.assertEqual(len(cleaned(np.zeros((2, 3, 3)))), 0)   # triangles without an area

    def test_a_single_sheet_stays(self):
        roof = house()[10:]
        self.assertEqual(facing(cleaned(roof[:, ::-1])), facing(roof))

    def test_steep_roof(self):
        spire = np.array([[(0, 0, 0), (1, 0, 0), (0.5, 0.5, 6)]], float)
        self.assertEqual(surfaces(spire)[0][0], 'RoofSurface')
        self.assertEqual([kind for kind, _ in surfaces(house()[:2])], ['WallSurface'] * 2)


class Merged(unittest.TestCase):
    def test_uncovered(self):
        self.assertEqual(uncovered([house(), house(8), house(30)], [house()]), [False, True, True])

    def test_each_building_once(self):
        swiss = [(egid, surfaces(house(e)), 'sheet') for egid, e in ((1, 0), (2, 20), (0, 60))]
        city = [(1, house(0)), (2, house(20)), (4, house(80))]
        with mock.patch.object(swissbuildings, 'city_buildings', lambda: ('v', city)):
            _, found = swissbuildings.merged(swiss, [])
        self.assertEqual([(egid, item) for egid, _, item in found], [(1, None), (2, None), (4, None), (0, 'sheet')])
        with mock.patch.object(swissbuildings, 'city_buildings', lambda: ('v', city)), mock.patch.object(swissbuildings, 'LEFT_OUT', {2}):
            _, found = swissbuildings.merged(swiss, [])
        self.assertEqual([(egid, item) for egid, _, item in found], [(1, None), (4, None), (2, 'sheet'), (0, 'sheet')])

    def test_a_part_of_one_that_stays(self):
        swiss = [(1, surfaces(house(size=30)), 'sheet')]
        with mock.patch.object(swissbuildings, 'city_buildings', lambda: ('v', [(1, house())])):   # a corner of it
            _, found = swissbuildings.merged(swiss, [])
        self.assertEqual([(egid, item) for egid, _, item in found], [(1, 'sheet')])

    def test_a_shelter_stands_for_one(self):
        swiss = [(1, surfaces(house()), 'sheet'), (0, surfaces(house(20)), 'sheet')]
        with mock.patch.object(swissbuildings, 'city_buildings', lambda: ('v', [])):
            _, found = swissbuildings.merged(swiss, [house()[10:]])
        self.assertEqual([egid for egid, *_ in found], [0])

    def test_roof_key(self):
        self.assertEqual(swissbuildings.roof_key(5, surfaces(house())), (5,))
        self.assertEqual(swissbuildings.roof_key(0, surfaces(house(e=3))), (2500, -500))


if __name__ == '__main__':
    unittest.main()
