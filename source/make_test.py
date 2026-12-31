"""Tests of make.py that need no data and only Python itself:

    python3 -m unittest discover -s source -p '*_test.py'"""
import ast, contextlib, io, json, re, tempfile, unittest
from collections import Counter
from pathlib import Path
from unittest import mock

import digests, make

LAYERS = {
    'low': (('low.py',), (), ('data',), ('low',)),
    'high': (('high.py',), ('low',), (), ('high.bin',)),
    'other': (('other.py',), (), (), ('other.bin',)),
    'facades': (('facades.py',), (), (), ('facades',)),
}
CODE = {'low.py': 'import shared\nprint(shared.SIZE)\n', 'high.py': 'print(1)\n', 'other.py': 'print(2)\n', 'facades.py': 'print(3)\n',
        'shared.py': 'SIZE = 1\n'}


class Stale(unittest.TestCase):
    """What there is to make again, of layers just made."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = root = Path(folder.name)
        self.source, self.made = root / 'source', root / 'tiles' / 'made'
        for path in (self.source, self.made / 'low', self.made / 'facades', root / 'data'):
            path.mkdir(parents=True)
        for name, text in {**CODE, '../flake.lock': '{}', '../data/input.txt': 'a'}.items():
            (self.source / name).write_text(text)
        for name in ('low/1-1.bin', 'high.bin', 'other.bin', 'facades/1-1.json'):
            (self.made / name).write_bytes(b'made')
        for patch in (mock.patch.multiple(make, ROOT=root, SOURCE=self.source, MADE=self.made, INDEX=self.made / 'index.json', LAYERS=LAYERS),
                      mock.patch.object(digests, 'SOURCE', self.source)):
            patch.start()
            self.addCleanup(patch.stop)
        make.code.cache_clear()
        self.addCleanup(make.code.cache_clear)
        squares = {'low': '1-1', 'high': 'all', 'other': 'all', 'facades': '1-1'}
        make.INDEX.write_text(json.dumps({name: {'squares': {square: {'bytes': 4}}, 'from': make.made_from(name)}
                                          for name, square in squares.items()}))

    def stale(self):
        make.code.cache_clear()
        with mock.patch('sys.argv', ['make.py', '--stale', '--same-timetable']), contextlib.redirect_stdout(io.StringIO()) as out:
            make.main()
        return out.getvalue().strip()

    def test_nothing(self):
        self.assertEqual(self.stale(), 'nothing to make')

    def test_comment(self):
        (self.source / 'high.py').write_text('# says more\nprint(1)\n')
        self.assertEqual(self.stale(), 'nothing to make')

    def test_what_makes_it(self):
        for name, stale in {'source/high.py': 'high', 'source/shared.py': 'low high', 'data/input.txt': 'low high',
                            'flake.lock': 'low high other facades'}.items():
            with self.subTest(name):
                path = self.root / name
                before = path.read_text()
                path.write_text('changed = 1\n')
                self.assertEqual(self.stale(), stale)
                path.write_text(before)

    def test_incomplete(self):
        (self.made / 'other.bin').write_bytes(b'cut')
        self.assertEqual(self.stale(), 'other')
        (self.made / 'other.bin').unlink()
        self.assertEqual(self.stale(), 'other')
        (self.made / 'low' / '2-1.bin').write_bytes(b'from before')
        self.assertEqual(self.stale(), 'low high other')
        (self.made / 'facades' / '1-1.json').write_bytes(b'cut')
        self.assertEqual(self.stale(), 'low high other facades')


class Shared(unittest.TestCase):
    def test_no_list_of_layers(self):
        """In code that several layers use: a new layer, added to it, would have them all made again."""
        used = Counter(each for command, *_ in make.LAYERS.values() for each in make.code(command[0]))
        self.assertEqual(used['swissdata.py:write_index'], len(make.LAYERS))
        for file in {each.split(':')[0] for each, scripts in used.items() if scripts > 1}:
            module = digests.Module(file)
            parts = {f'{file}:{name}': nodes for name, nodes in module.defined.items()}
            parts |= {f'{file}: {digests.digest([node])}': [node] for node in module.run}
            for part, nodes in parts.items():
                if used[part] > 1:
                    words = {word for node in nodes for n in ast.walk(node) if isinstance(n, ast.Constant) and isinstance(n.value, str)
                             for word in re.findall(r'[\w-]+', n.value)}
                    # one or two are what it reads
                    self.assertLess(len(words & make.LAYERS.keys()), 3, f'{part} lists layers: let the script of each say it')


if __name__ == '__main__':
    unittest.main()
