"""Tests of pack.py, which need numpy:

    nix develop -c python3 -m unittest discover -s source -p '*_test.py'"""
import importlib.util, tempfile, unittest
from pathlib import Path

import pack

CORNER = (2000000, 1000000)
TRIANGLE = [(2000001, 1000002, 500), (2000003, 1000002, 500), (2000001, 1000004.5, 503.25)]


@unittest.skipUnless(importlib.util.find_spec('numpy'), 'needs numpy')
class Unpack(unittest.TestCase):
    def unpack(self, data):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, '2000-1000.bin')
            path.write_bytes(data)
            return list(pack.unpack(path))

    def test_what_was_packed(self):
        square = [(x, y, 510) for x, y in ((2000000, 1000000), (2000010, 1000000), (2000010, 1000010), (2000000, 1000010))]
        (first, corners, kinds), (second, *_) = self.unpack(pack.pack([
            (7, [('GroundSurface', square), ('RoofSurface', square), ('WallSurface', TRIANGLE)], (1, 2, 3)),
            (0, [('RoofSurface', TRIANGLE)], None)], CORNER))
        self.assertEqual((first, second), (7, 0))
        self.assertEqual(kinds.tolist(), [pack.ROOF, pack.ROOF, pack.WALL])   # what is under the ground isn't kept
        self.assertEqual([tuple(p) for p in corners[2].tolist()], TRIANGLE)

    def test_other_files(self):
        data = pack.pack([(1, [('RoofSurface', TRIANGLE)], None)], CORNER)
        for name, other in {'magic': b'CGND' + data[4:], 'version': data[:4] + b'\2' + data[5:]}.items():
            with self.subTest(name), self.assertRaises(ValueError):
                self.unpack(other)


if __name__ == '__main__':
    unittest.main()
