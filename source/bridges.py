"""What bernstructures.py's decks from the laser scan lack, from tiles/bridges.json (scanbridges.py measures it): their railings
and, on the two suspension bridges, the chains with their masts, drawn by streetfurniture.py; and what those decks are
paved with that aren't the streets' colour. The city's own model has the railings of its bridges.

Where a railing runs and how high it is, is measured. What it is made of the scan can't tell: it is drawn with a post
every POST_STEP and BARS, in grey, but for the bridges in LOOKS, which are drawn after photos."""
import json, math

import numpy as np
import shapely

from swissdata import TILES

FOUND = TILES / 'bridges.json'
GUARD_RAILS = TILES / 'guard-rails.json'   # the motorway's barriers (guard_rails.py), which barriers.py draws
SAME = 1.2         # m from one of those to a railing, fence or wall that is the same
RAIL = 0.06        # m, the top bar's width and height (a guess, as all below)
BAR = 0.03         # m, the thinner ones'
POST = 0.05        # m
POST_STEP = 2.0    # m
BARS = (0.12, 0.38, 0.64)   # of a railing's height, from the deck
SUNK = 0.15        # m that a post reaches below the deck's top
METAL = (138, 141, 143)
# sRGB of a deck by OpenStreetMap's surface=*, else a street's: the boards are weathered, near the asphalt's grey in SWISSIMAGE,
# and one sees through a grid
DECKS = {'wood': (156, 146, 134), 'metal_grid': (104, 109, 112)}
# by OpenStreetMap's name: the railing's colour and pattern, after photos on Wikimedia Commons. `lattice`: flat bars crossing, from
# one to the next in m. `truss`: the railing is the upper half of girders that reach so many m below the deck (the scan's)
LOOKS = {'Altenbergsteg': {'colour': (186, 189, 191), 'lattice': 0.5},    # Detail der Hängebrücken Altenbergsteg in Bern 2023.jpg
         'Schönausteg': {'colour': (92, 101, 100), 'lattice': 1.0},       # Schönausteg.JPG
         'Seftausteg': {'colour': (104, 104, 98), 'truss': 1.95}}         # Seftausteg.jpg
CHAIN = 0.09       # m, a chain's bars (Altenbergsteg's photo, against its railing)
HANGER = 0.035     # m
HANGER_STEP = 2.9  # m (the same photo)
MAST = 0.35        # m


def found():
    """The rows of tiles/bridges.json."""
    return json.loads(FOUND.read_text())


def guard_rails():
    """The rows of tiles/guard-rails.json."""
    return json.loads(GUARD_RAILS.read_text())


def without(rows, rails):
    """The rows of found() without the railings that are one of a motorway's barriers, the lines `rails`, that goes on over the bridge."""
    barriers = shapely.union_all(shapely.buffer(rails, SAME))
    along = lambda line: line.intersection(barriers).length > line.length / 2
    return [row for row in rows if 'rail' not in row or not along(shapely.LineString(row['rail']))]


def drawn():
    return without(found(), [shapely.LineString(row['line']) for row in guard_rails()])


def bar(p, q, wide, high):
    """The four long faces of a straight bar between two points (east, north, height), its middle on them."""
    p, q = np.asarray(p, float), np.asarray(q, float)
    along = (q - p) / np.linalg.norm(q - p)
    across = np.array([-along[1], along[0], 0])
    flat = np.linalg.norm(across)
    across = across / flat if flat > 1e-3 else np.array([1.0, 0, 0])   # any way for an upright one
    up = np.cross(along, across)
    ring = [a * wide / 2 * across + b * high / 2 * up for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    return [('RoofSurface', [tuple(p + ring[k - 1]), tuple(p + ring[k]), tuple(q + ring[k]), tuple(q + ring[k - 1])]) for k in range(4)]


class Line:
    """A railing's top (corners as east, north, height) by the way along it in plan."""

    def __init__(self, corners):
        self.corners = np.asarray(corners, float)
        self.at = np.r_[0, np.cumsum(np.hypot(*np.diff(self.corners[:, :2], axis=0).T))]
        self.length = self.at[-1]

    def __call__(self, s, down=0.0):
        return np.array([np.interp(s, self.at, v) for v in self.corners.T]) - (0, 0, down)

    def steps(self, step):
        return np.linspace(0, self.length, max(1, round(self.length / step)) + 1)

    def along(self, down, wide, high):
        """A bar all along it."""
        return [f for a, b in zip(self.at, self.at[1:]) for f in bar(self(a, down), self(b, down), wide, high)]

    def crossing(self, top, bottom, step, wide):
        """Bars between two depths under it, crossing at right angles where there is room, a `step` apart."""
        reach, faces = bottom - top, []
        for a in np.arange(0, self.length - reach + 1e-6, step):
            faces += bar(self(a, top), self(a + reach, bottom), wide, 0.02) + bar(self(a, bottom), self(a + reach, top), wide, 0.02)
        return faces


def railing(row):
    """The faces of a row's railing and their colour."""
    line, height, look = Line(row['rail']), row['height'], LOOKS.get(row.get('name'), {})
    faces = line.along(RAIL / 2, RAIL, RAIL)
    foot = height + look.get('truss', 0)
    for s in line.steps(POST_STEP):
        faces += bar(line(s, foot + (0 if 'truss' in look else SUNK)), line(s, RAIL), POST, POST)
    if 'truss' in look:
        faces += line.along(foot, 2 * RAIL, 2 * RAIL)
        faces += line.along(height, RAIL, RAIL)
        at = line.steps(POST_STEP)
        for k, (a, b) in enumerate(zip(at, at[1:])):
            faces += bar(line(a, foot if k % 2 else 0), line(b, 0 if k % 2 else foot), POST, POST)
    elif 'lattice' in look:
        faces += line.along(height, RAIL, RAIL) + line.crossing(RAIL, height, look['lattice'], BAR)
    else:
        for share in BARS:
            faces += line.along((1 - share) * height, BAR, BAR)
    return faces, look.get('colour', METAL)


def chain(row):
    """The faces of the chain over a row's railing, which hangs between two masts' tops as a parabola and goes on to the ground
    behind each, with its hangers and masts, and their colour."""
    (a, b), low = np.array(row['chain'], float), row['low']
    deck, start = Line(row['rail']), np.array(row['rail'][0][:2])

    def hang(t):   # t from 0 to 1 between the masts
        p = a + t * (b - a)
        return np.array([p[0], p[1], low + (p[2] - low) * (2 * t - 1) ** 2])

    steps = np.linspace(0, 1, round(math.dist(a[:2], b[:2]) / HANGER_STEP) + 1)
    points = [np.array(row['anchors'][0], float), *map(hang, steps), np.array(row['anchors'][1], float)]
    faces = [f for p, q in zip(points, points[1:]) for f in bar(p, q, CHAIN / 2, CHAIN)]
    for p in points[2:-2]:
        foot = deck(math.dist(p[:2], start), row['height'] + SUNK)[2]
        faces += bar((*p[:2], foot), p, HANGER, HANGER) if p[2] > foot + SUNK else []
    for top, foot in zip((a, b), row['feet']):
        faces += bar((*top[:2], foot - MAST), top + (0, 0, CHAIN), MAST, MAST)
        faces.append(('RoofSurface', [(top[0] + i * MAST / 2, top[1] + j * MAST / 2, top[2] + CHAIN) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]))
    return faces, LOOKS.get(row.get('name'), {}).get('colour', METAL)


def things(rows):
    """((east, north), kind, faces, colour) for each railing and chain."""
    for row in rows:
        for kind, draw in (('rail', railing), ('chain', chain)):
            if kind in row:
                yield tuple(np.mean(row[kind], 0)[:2]), {'rail': 'railing'}.get(kind, kind), *draw(row)


class Paved:
    """What is known of the decks with a surface in DECKS or that chains or girders beside it hold."""

    def __init__(self, rows):
        self.rows = [row for row in rows if 'at' in row]
        self.tree = shapely.STRtree([shapely.Point(row['at']) for row in self.rows])

    def on(self, area):
        """(the colour of a deck of this area or None, whether it is thin)."""
        row = next((self.rows[k] for k in self.tree.query(area, 'intersects')), {})
        return DECKS.get(row.get('surface')), 'thin' in row
