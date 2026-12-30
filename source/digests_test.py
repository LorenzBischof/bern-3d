"""Tests of what counts as the code something is made with:

    python3 -m unittest discover -s source -p '*_test.py'"""
import tempfile, unittest
from pathlib import Path
from unittest import mock

import digests

FILES = {
    'main.py': '''"""Says what it is."""
import math
import tools, other as o
from tools import scale, LIST as WORDS

def step(x):
    """Doubles."""
    from late import more
    return scale(x) * math.pi + tools.offset() + more

def main():
    print(step(1), WORDS, o.thing)

if __name__ == '__main__':
    main()
''',
    'tools.py': '''FACTOR, SHIFT = 2, 3
LIST = ['a']
unused = 1
class Grid:
    pass
def scale(x):
    return x * FACTOR
def offset():
    return Grid
def main():
    pass
if __name__ == '__main__':
    main()
''',
    'other.py': 'thing = 1\n',
    'late.py': 'more = 1\nless = 1\n',
}


class Code(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        for name, text in FILES.items():
            (self.folder / name).write_text(text)
        patch = mock.patch.object(digests, 'SOURCE', self.folder)
        patch.start()
        self.addCleanup(patch.stop)

    def code(self, *of):
        return digests.code.__wrapped__(*of)

    def changes(self, file, old, new):
        """Whether a change is one to main.py, and to its step()."""
        before = self.code('main.py'), self.code('main.py', 'step')
        self.assertIn(old, FILES[file])
        (self.folder / file).write_text(FILES[file].replace(old, new))
        after = self.code('main.py'), self.code('main.py', 'step')
        (self.folder / file).write_text(FILES[file])
        return before[0] != after[0], before[1] != after[1]

    def test_what_is_used_counts(self):
        for file, old, new, expected in (
                ('tools.py', 'FACTOR, SHIFT = 2', 'FACTOR, SHIFT = 5', (True, True)), ('tools.py', 'x * FACTOR', 'x + FACTOR', (True, True)),
                ('tools.py', 'class Grid:\n    pass', 'class Grid:\n    size = 1', (True, True)), ('late.py', 'more = 1', 'more = 2', (True, True)),
                ('main.py', 'scale(x) *', 'scale(x) +', (True, True)), ('main.py', 'import math', 'import cmath as math', (True, True)),
                ('tools.py', "LIST = ['a']", "LIST = ['b']", (True, False)), ('other.py', '1', '2', (True, False)),
                ('main.py', 'print(', 'print(0, ', (True, False)), ('main.py', "'__main__':\n    main()", "'__main__':\n    main(1)", (True, False)),
                # what a module does when it is imported may change what is used
                ('tools.py', 'unused = 1', "unused = 1\nLIST.append('b')", (True, True)), ('other.py', 'thing = 1', 'thing = 1\nprint(1)', (True, True))):
            with self.subTest(new):
                self.assertEqual(self.changes(file, old, new), expected)

    def test_the_rest_does_not(self):
        for file, old, new in (('tools.py', 'unused = 1', 'unused = 2'), ('tools.py', 'def main():\n    pass', 'def main():\n    return 1'),
                               ('main.py', 'Doubles.', 'Doubles it.'), ('main.py', 'Says what', 'Tells what'), ('late.py', 'less = 1', 'less = 2'),
                               ('tools.py', "'__main__':\n    main()", "'__main__':\n    main(1)"), ('main.py', 'import tools', '# a comment\nimport tools')):
            with self.subTest(new):
                self.assertEqual(self.changes(file, old, new), (False, False))

    def test_a_module_passed_on_counts_whole(self):
        (self.folder / 'main.py').write_text('import tools\ndef step():\n    return vars(tools)\n')
        self.assertIn('tools.py:unused', self.code('main.py', 'step'))

    def test_a_name_that_is_not_there(self):
        with self.assertRaises(ValueError):
            self.code('main.py', 'stepp')


if __name__ == '__main__':
    unittest.main()
