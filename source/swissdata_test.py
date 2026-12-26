"""Tests of swissdata.py that need no data and only Python itself:

    python3 -m unittest discover -s source -p '*_test.py'"""
import contextlib, http.client, io, math, tempfile, unittest, urllib.error, zipfile
from pathlib import Path
from unittest import mock

import swissdata


class Socket:
    def __init__(self, data):
        self.data = data

    def makefile(self, *_):
        return io.BufferedReader(io.BytesIO(self.data))


def answer(body, *headers):
    """A server's answer as urlopen gives it, whatever its headers promise."""
    response = http.client.HTTPResponse(Socket('\r\n'.join(('HTTP/1.1 200 OK', *headers, '', '')).encode() + body))
    response.begin()
    return response


def timed_out():
    response = answer(b'', 'Content-Length: 6')
    response.read = mock.Mock(side_effect=TimeoutError('timed out'))
    return response


def refused(code):
    return urllib.error.HTTPError('https://example.org', code, 'no', {}, None)


class Fetch(unittest.TestCase):
    def fetch(self, *answers):
        """What fetch() keeps when the server gives these answers in turn, and how often it asked."""
        with (tempfile.TemporaryDirectory() as cache, mock.patch.object(swissdata, 'CACHE', Path(cache)),
              mock.patch('time.sleep'), mock.patch('urllib.request.urlopen', side_effect=answers) as urlopen,
              contextlib.redirect_stderr(io.StringIO())):
            try:
                kept = swissdata.fetch('https://example.org', 'file').read_bytes()
            except Exception as e:
                kept = type(e)
                self.assertEqual(list(Path(cache).iterdir()), [], 'a failed download leaves nothing in the cache')
            return kept, urlopen.call_count

    def test_whole(self):
        self.assertEqual(self.fetch(answer(b'abcdef', 'Content-Length: 6')), (b'abcdef', 1))

    def test_no_length_given(self):
        self.assertEqual(self.fetch(answer(b'abcdef')), (b'abcdef', 1))

    def test_asked_again(self):
        whole = b'3\r\nabc\r\n3\r\ndef\r\n0\r\n\r\n'
        for name, first in {
                'cut off': answer(b'abc', 'Content-Length: 6'),
                'cut off in chunks': answer(whole[:10], 'Transfer-Encoding: chunked'),
                'read timed out': timed_out(),
                'busy': refused(503)}.items():
            with self.subTest(name):
                self.assertEqual(self.fetch(first, answer(whole, 'Transfer-Encoding: chunked')), (b'abcdef', 2))

    def test_always_cut_off(self):
        self.assertEqual(self.fetch(*(answer(b'abc', 'Content-Length: 6') for _ in range(4))), (ConnectionError, 4))

    def test_refused(self):
        self.assertEqual(self.fetch(refused(404)), (urllib.error.HTTPError, 1))


class Grid(unittest.TestCase):
    """Heights of e + 10 n (from the grid's corner) on points 2 m apart."""

    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as folder:
            sheets = []
            # two sheets side by side, rows from the north as swisstopo has them; the second lacks a point
            for k in (0, 1):
                rows = [f'{e} {n} {e + 10 * n}' for n in (7, 5, 3, 1) for e in range(8 * k + 1, 8 * k + 9, 2) if (e, n) != (13, 3)]
                sheets.append(Path(folder, f'{k}.zip'))
                with zipfile.ZipFile(sheets[-1], 'w') as z:
                    z.writestr('sheet.xyz', '\n'.join(['X Y Z', *rows, '']))
            cls.whole = swissdata.Grid(sheets, (0, 0, 16, 8), 2)
            cls.part = swissdata.Grid(sheets, (4, 2, 10, 6), 2)

    def test_every_point(self):
        g = self.whole
        self.assertEqual((g.e0, g.n0, g.w, g.h), (1, 1, 8, 4))
        missing = [(i, j) for j in range(g.h) for i in range(g.w) if math.isnan(g.z[j * g.w + i])]
        self.assertEqual(missing, [(6, 1)])   # and not the first point read, (0, 3)

    def test_box(self):
        self.assertEqual((self.part.e0, self.part.n0, self.part.w, self.part.h), (5, 3, 3, 2))
        self.assertEqual(self.part.z.tolist(), [35, 37, 39, 55, 57, 59])

    def test_between_the_points(self):
        self.assertAlmostEqual(self.whole.at(4.5, 5.5), 59.5)


if __name__ == '__main__':
    unittest.main()
