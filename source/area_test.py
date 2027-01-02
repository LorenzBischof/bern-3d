"""Checks that the layers in the repository were made for the squares there are now (area.py), as nothing else notices:
the map only lacks something there. Only Python itself is needed:

    python3 source/area_test.py"""
import json, sys, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'source'))
from area import BESIDE, MADE_FOR
from osm import BOX
from swissdata import to_wgs84

# The layers that depend on which squares there are, in the order to make them, as some read others. `make` is
# source/make.py, for those that read tiles/made/; the markings read the tracks alone of it.
STEPS = [('survey', 'survey.py'), ('crossings', 'swisscrossings.py --bfs 351'), (None, 'transit_network.py'),
         ('markings', 'bernmarkings.py --bfs 351'), ('guard-rails', 'guard_rails.py'),
         ('stairs', 'swissstairs.py'), ('sports', 'swisssports.py'), ('shelters', 'bernshelters.py'),
         ('covered-stairs', 'covered_stairs.py'),
         (None, 'make.py'), ('platforms', 'swissplatforms.py'),
         ('signal-masts', 'bernsignals.py'), ('street-items', 'scanitems.py'), ('street-lamps', 'scanlamps.py'), ('bridges', 'scanbridges.py'),
         ('mast-places', 'swissmasts.py'), ('fountains', 'swissfountains.py --bfs 351'),
         ('arcades', 'arcades.py'), ('balconies', 'balconies.py'), ('water', 'swisswater.py'), ('tunnels', 'swisstunnels.py'), ('tunnel-outlines', 'tunnel_outlines.py'), ('trees', 'swisstrees.py --bfs 351'),
         ('forest', 'swissforest.py --bfs 351'), ('region', 'swissregion.py --bfs 351'),
         (None, 'make.py')]   # again, for the platforms, the signals, the bridges, the street furniture and the masts
# those that don't: a photo scan and the horizon stay where they are
ANYWHERE = {'sculptures', 'relief'}


class Area(unittest.TestCase):
    def setUp(self):
        self.index = json.loads((ROOT / 'tiles' / 'index.json').read_text())

    def test_every_layer_is_made_for_these_squares(self):
        old = {layer for layer, _ in STEPS if layer and self.index.get(layer, {}).get('beside') != MADE_FOR}
        todo = [f'nix develop -c python3 source/{command}' for layer, command in STEPS if layer in old or layer is None and old]
        self.assertFalse(old, 'made for other squares than source/area.py has. Run, in this order, and commit what changes '
                              '(docs/updating-data.md, "More squares"):\n' + '\n'.join(todo))

    def test_every_layer_is_known_here(self):
        self.assertEqual(set(self.index), {layer for layer, _ in STEPS if layer} | ANYWHERE,
                         'a new layer in tiles/index.json: say here whether it depends on which squares there are')

    def test_openstreetmap_reaches_them(self):
        west, south, east, north = map(float, BOX.split(','))
        for (w, s), (e, n) in BESIDE[351]:
            for corner in ((w, s), (e + 1, n + 1)):
                lat, lon = to_wgs84(*(1000 * v for v in corner))
                self.assertTrue(west < lon < east and south < lat < north, f'{corner} is outside BOX in source/osm.py')


if __name__ == '__main__':
    unittest.main()
