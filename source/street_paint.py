"""The paint on the streets as tiles/crossings (swisscrossings.py) and tiles/markings (bernmarkings.py) have it, for
the ground. Apart from those scripts, so that a change to how the paint is found doesn't make the ground again
(source/make.py) unless the paint changes."""
import json
from pathlib import Path

import shapely

TILES = Path(__file__).resolve().parent.parent / 'tiles'
PAINTS = ('white', 'blue', 'yellow', 'red')
PAVED = ('Strasse_Weg', 'uebrige_befestigte')   # the survey's covers parking spaces are painted on


def read_crossings(name):
    """The stripes of a square's file, as shapely polygons; [] if there is none."""
    path = TILES / 'crossings' / f'{name}.json'
    if not path.exists():
        return []
    return [shapely.Polygon(p[0], p[1:]) for c in json.loads(path.read_text()) for p in c['stripes']]


def read_markings(name):
    """The paint of a square's file, as {paint: [shapely polygon]}, but what is on a bridge's deck; empty lists if there is none."""
    out = {p: [] for p in PAINTS}
    path = TILES / 'markings' / f'{name}.json'
    if path.exists():
        for m in json.loads(path.read_text()):
            if 'height' in m:
                continue
            # rounded to the mm, a thin band can cross itself
            out[m['paint']].append(shapely.make_valid(shapely.Polygon(m['polygon'][0], m['polygon'][1:])))
    return out
