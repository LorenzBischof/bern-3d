"""Tests of what ground_cache.py takes again:

    python3 -m unittest discover -s source -p '*_test.py'"""
import os, tempfile, unittest
from pathlib import Path
from unittest import mock

import numpy as np
import shapely

import ground_cache


class Kept(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        patch = mock.patch.object(ground_cache, 'KEPT', Path(folder.name, 'kept'))
        patch.start()
        self.addCleanup(patch.stop)
        self.made = 0

    def get(self, *parts):
        def make():
            self.made += 1
            return {'points': np.array([[1.5, 2]]), 'rounds': self.made}
        return ground_cache.kept('ground_tin.py', 'Tin', parts, make)

    def test_the_same_is_taken_again(self):
        parts = np.arange(3.0), shapely.box(0, 0, 1, 1), [(1, 2)], None
        self.get(*parts)
        again = self.get(np.arange(3.0), shapely.box(0, 0, 1, 1), [(1, 2)], None)
        self.assertEqual((self.made, int(again['rounds']), again['points'].tolist()), (1, 1, [[1.5, 2]]))

    def test_anything_else_is_made(self):
        different = [(np.arange(3.0),), (np.arange(3),), (np.arange(4.0),), (np.arange(3.0)[None],), (shapely.box(0, 0, 1, 1),),
                     (shapely.box(0, 0, 1, 2),), ([(1, 2)],), ([(1, 3)],), (None,), ('a', 'b'), ('ab',), ()]
        for parts in different:
            self.get(*parts)
        self.assertEqual(self.made, len(different))

    def test_other_code_makes_it_again(self):
        self.get(1)
        with mock.patch.object(ground_cache, 'made_with', lambda *step: 'other'):
            self.get(1)
        self.assertEqual(self.made, 2)

    def test_one_cut_off_is_made_again(self):
        self.get(1)
        path, = ground_cache.KEPT.iterdir()
        path.write_bytes(path.read_bytes()[:50])
        self.get(1)
        self.get(1)
        self.assertEqual(self.made, 2)

    def test_prune_drops_those_used_longest_ago(self):
        for k in range(3):
            self.get(k)
        old, *_ = paths = list(ground_cache.KEPT.iterdir())
        os.utime(old, (1, 1))
        ground_cache.prune(2.5 * old.stat().st_size)
        self.assertEqual({p for p in paths if p.exists()}, set(paths) - {old})


if __name__ == '__main__':
    unittest.main()
