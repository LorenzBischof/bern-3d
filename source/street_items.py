"""The small things in the streets and on the playgrounds that look much the same everywhere, for source/streetfurniture.py,
which puts them among its other things: bollards, lift gates, signposts, information boards, billboards, poster boxes and advertising
columns, flagpoles, street cabinets, the signs of the city's bike share, table tennis tables, swings, slides, seesaws, spring
riders and sandpits, from OpenStreetMap. Play structures, climbing frames and artworks are left out, as each looks different.

What a thing is like follows its tags (`bollard`, `material`, `colour`, `height`, `direction`, `sides`, `support`...), then its mapped
outline, then the laser scan (tiles/street-items.json, which scanitems.py makes), then the usual size below. Where nothing
says how it is turned, it is turned to the nearest road or path, which is an assumption.

Sizes and colours, where not noted beside them:
- Bollards are the city's own: Normalien C 2.5.7 (galvanised, fixed), C 2.7.10 (lowered into the ground) and C 2.8.1 (removable; of
  plastic), at www.bern.ch/bernbaut.
- Those of cabinets, columns, poster boxes, swings and flagpoles are the median of what the scan measures.
- A signpost's blades point where its direction_* tags say, else both ways along the path; how high they are, and
  that they are yellow, is by photos on Wikimedia Commons.
- PubliBike's stations have no docks: bikes stand in a painted outline. Drawn is the dark sign with a red head at an end of the row, facing
  along the road, which photos show and SWISSIMAGE at 15 of 22 stations looked at in the open. The city's leaflet of 3 July 2017 has
  two other kinds, a panel or something on what is there already, and the map doesn't tell which one a station is."""
import json, math, re

import numpy as np
import shapely

from attractions import CONCRETE, STEEL
from swissdata import TILES

FOUND = TILES / 'street-items.json'
# colours, sRGB, as the photos and SWISSIMAGE show them
GALVANISED, ANTHRACITE = (150, 153, 154), (62, 64, 68)
WHITE, POSTER, CABINET = (226, 226, 222), (208, 206, 199), (196, 198, 195)
SIGN_YELLOW, SIGN_RED = (233, 170, 44), (170, 40, 47)
TABLE, STONE, TIMBER, SAND = (168, 171, 166), (161, 159, 153), (150, 129, 106), (203, 186, 153)
PAINTS = {'silver': STEEL, 'gray': GALVANISED, 'grey': GALVANISED, 'lightgrey': CABINET, 'lightgray': CABINET, 'white': WHITE}

# bollards: radius and height in m, colour, and whether with a white band
BOLLARD = (0.09, 0.9, GALVANISED, True)
BOLLARDS = {'rising': (0.1375, 0.8, GALVANISED, True), 'retractable': (0.1375, 0.8, GALVANISED, True),
            'removable': (0.05, 1.0, GALVANISED, True), 'foldable': (0.05, 1.0, GALVANISED, True)}
BOLLARD_OF = {'plastic': (0.065, 1.0, ANTHRACITE, True),
              'stone': (0.17, 0.7, STONE, False), 'concrete': (0.17, 0.7, CONCRETE, False)}   # sizes a guess
TABLE_SIZE = (2.74, 1.525, 0.76)       # the rules of the game
CABINET_SIZE = (1.4, 0.45, 1.4)        # m long, deep (by SWISSIMAGE: the scan can't tell) and high
COLUMN_SIZE = (0.42, 0.55, 2.5)        # m: the shaft's radius (by its shadow), the cap's, and the height
POLE_HEIGHT = 8.0                      # m, a flagpole's
STELE = (0.5, 0.15, 2.35)              # m wide, deep and high: by photos beside its bikes, and the few the scan has
# signs with a face: m long, top and bottom over the ground
SIGNS = {'billboard': (2.7, 2.1, 0.8),   # a poster of 268.5 x 128 cm, the common wide one
         'poster_box': (1.2, 2.3, 0.35), 'board': (1.1, 2.05, 0.85)}   # a board by the six that the scan has
GATE = 3.7             # m, a lift gate's arm: the median of ten in SWISSIMAGE
SWING, BASKET = (3.2, 2.6), (3.2, 2.7)   # m: the beam's length and height
SLIDE = 3.0            # m long, by SWISSIMAGE
SEESAW = 3.0           # m, by the scan's three
PIT = 3.0              # m, a side of a sandpit without an outline (a guess)
FRAMED = 50            # m2: a larger sandpit is a field of sand without a frame
CELL = 2.0             # m: the sand follows the ground in pieces of this size
AT_WALL = 0.4          # m from a building's wall: a sign this near hangs on it
ON_WALL = 3.0          # m: one mapped as on a wall is moved to one so near
INDOORS = 0.5          # m inside a building: what is further in isn't drawn
SAME = {'table_tennis': 1.5}   # m between two things of a kind, else 0.5: closer they are the same, mapped twice
COMPASS8 = {name: k * 45 for k, name in enumerate(('north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'))}
KINDS = {('barrier', 'bollard'): 'bollard', ('barrier', 'lift_gate'): 'lift_gate', ('information', 'guidepost'): 'guidepost',
         ('information', 'board'): 'board', ('man_made', 'flagpole'): 'flagpole', ('man_made', 'street_cabinet'): 'street_cabinet',
         ('sport', 'table_tennis'): 'table_tennis', ('leisure', 'table_tennis_table'): 'table_tennis',
         **{('advertising', v): v for v in ('billboard', 'poster_box', 'column')},
         **{('playground', v): v for v in ('swing', 'basketswing', 'slide', 'seesaw', 'springy', 'sandpit')}}
# not bollards mapped as a line, as it doesn't say how many
FILTER = [*(f'{"n" if kind == "bollard" else "nw"}/{key}={value}' for (key, value), kind in KINDS.items()), 'nw/amenity=bicycle_rental']


def kind_of(tags):
    """What to draw of an object, or None: also for one that is mapped as below the ground or inside a building."""
    if tags.get('indoor', 'no') != 'no' or any(re.match(r'-|[1-9]', tags.get(key, '')) for key in ('layer', 'level')):
        return None
    if tags.get('amenity') == 'bicycle_rental':
        return 'bike_share' if tags.get('operator', '').startswith('PubliBike') and tags.get('opening_hours') != 'closed' else None
    return next((kind for (key, value), kind in KINDS.items() if tags.get(key) == value), None)


def number(text):
    """The positive number a tag gives, in metres if it has a unit, or None."""
    found = re.fullmatch(r'(\d+(?:\.\d+)?) ?m?', text or '')
    return float(found[1]) or None if found else None


def sides(outline):
    """A corner of the smallest rectangle round an outline (shapely), and from there its shorter and its longer side."""
    corner, *ends = shapely.get_coordinates(shapely.oriented_envelope(outline))[[1, 0, 2]]
    return corner, *sorted((end - corner for end in ends), key=lambda side: np.hypot(*side))


class Item:
    """One thing as it is to be drawn: where, how it is turned (`a`, radians from east: along the road beside it; what has
    a face looks a quarter turn left of it), its length, width and height where they are known, and what each is by (`turned`, `sized`).
    `on_lamp`: a signpost whose pole is a street lamp's."""

    def __init__(self, kind, e, n, a, tags, shape=None, found=None, bearing=None):
        self.kind, self.e, self.n, self.a, self.tags, self.shape = kind, e, n, a, tags, shape
        self.length = self.width = None
        self.on_lamp = False
        self.height = number(tags.get('height'))
        self.turned, self.sized = 'assumed', 'tag' if self.height else 'usual'
        if shape is not None:
            self._outlined(shape)
        elif found:
            self._scanned(found)
        if bearing is not None and (kind in SIGNS or kind == 'guidepost'):
            # a sign faces there, a blade points there
            self.a, self.turned = math.radians(90 if kind == 'guidepost' else 0) - math.radians(bearing), 'tag'

    def _axis(self, along):
        """Turns it along an axis, the way round that is nearer to how it is turned; an arm is square to the road."""
        along -= math.pi / 2 if self.kind == 'lift_gate' else 0
        self.a = along if math.cos(along - self.a) >= 0 else along + math.pi

    def _outlined(self, shape):
        """Takes its axis and size from the mapped line or outline."""
        if shape.geom_type == 'LineString':
            ends = shapely.get_coordinates(shape)[[0, -1]]
            side = ends[1] - ends[0]
        else:
            _, across, side = sides(shape)
            self.width = float(np.hypot(*across))
        self.length = float(np.hypot(*side))
        self.turned = self.sized = 'outline'
        self._axis(math.atan2(side[1], side[0]))

    def _scanned(self, found):
        if 'along' in found:
            self._axis(math.radians(found['along']))
            self.turned = 'scan'
        if 'at' in found:
            self.e, self.n = found['at']
        if 'length' in found or 'top' in found:
            self.length, self.height = found.get('length'), self.height or found.get('top')
            self.sized = 'scan' if self.sized == 'usual' else self.sized

    def at(self, along, left=0.0):
        """The point so far along it and to its left."""
        c, s = math.cos(self.a), math.sin(self.a)
        return self.e + c * along - s * left, self.n + s * along + c * left


def hang(item, walls):
    """Puts a sign on the wall (shapely lines, in a tree) that it hangs on, if any."""
    on = item.tags.get('support', '').startswith('wall')
    at = shapely.Point(item.e, item.n)
    near = walls.query_nearest(at, max_distance=ON_WALL if on else AT_WALL, all_matches=False)
    if not len(near):
        return
    (ae, an), (be, bn) = shapely.get_coordinates(walls.geometries[near[0]])   # the building is on its left
    foot = shapely.get_coordinates(shapely.shortest_line(at, walls.geometries[near[0]]))[1]
    along = math.atan2(bn - an, be - ae)
    item.e, item.n = foot[0] + math.sin(along) * 0.06, foot[1] - math.cos(along) * 0.06
    item.a, item.turned = along + math.pi, 'wall'


def draw(T, item):
    """Adds the thing's parts to T (Things in streetfurniture.py)."""
    kind, tags, a, e, n = item.kind, item.tags, item.a, item.e, item.n
    across, hung, lamp = a + math.pi / 2, item.turned == 'wall', item.on_lamp
    colour = PAINTS.get(tags.get('colour', '').lower())
    if kind == 'bollard':
        r, height, paint, band = BOLLARD_OF.get(tags.get('material')) or BOLLARDS.get(tags.get('bollard'), BOLLARD)
        height = item.height or height
        T.post(e, n, r, 0, height, paint)
        if band:
            T.post(e, n, r + 0.006, height - 0.15, height - 0.05, WHITE)
    elif kind == 'lift_gate':
        length = item.length or GATE
        half = length / 2
        T.box(*item.at(0, half + 0.2), a, 0.35, 0.35, 0, 1.05, CABINET)
        T.box(*item.at(0, -half), a, 0.08, 0.08, 0, 0.9, GALVANISED)
        T.box(e, n, across, length, 0.06, 0.9, 1.0, WHITE, level=True)
        for k in range(4):
            T.box(*item.at(0, length * ((k + 0.5) / 4 - 0.5)), across, length / 10, 0.07, 0.895, 1.005, SIGN_RED, level=True)
    elif kind == 'guidepost':
        paint = SIGN_RED if tags.get('colour') == 'red' or tags.get('bicycle') == 'yes' and tags.get('hiking') != 'yes' else SIGN_YELLOW
        ways = [math.radians(90 - degrees) for name, degrees in COMPASS8.items() if f'direction_{name}' in tags]
        if ways:
            item.turned = 'tag'
        ways = ways or ([a] if item.turned == 'tag' else [a, a + math.pi])
        if not lamp:
            T.post(e, n, 0.03, 0, 2.6, GALVANISED, 6)
        for k, way in enumerate(ways):
            low = 2.4 - 0.17 * k
            start = 0.1 if lamp else 0.0
            T.plate(e, n, way, [(start, low), (start + 0.43, low), (start + 0.55, low + 0.075), (start + 0.43, low + 0.15), (start, low + 0.15)],
                    0.02 if not lamp else 0.03, paint)
    elif kind in SIGNS:
        length, top, bottom = SIGNS[kind]
        length, top = item.length or length, item.height or top
        bottom = max(0.2, bottom + top - SIGNS[kind][1])
        deep = 0.2 if kind == 'poster_box' and not hung else 0.05
        T.box(e, n, a, length, deep, bottom, top, ANTHRACITE if kind != 'billboard' else GALVANISED, level=True)
        both = not hung and tags.get('sides', '2' if kind == 'poster_box' else '1') != '1'
        for side in (1, -1)[:1 + both]:
            T.box(*item.at(0, side * deep / 2), a, length - 0.12, 0.02, bottom + 0.06, top - 0.06, POSTER, level=True)
        if not hung:
            for end in (-1, 1):
                T.box(*item.at(end * (length / 2 - 0.1), 0 if deep > 0.1 else -0.05), a, 0.07, 0.07, 0, top - 0.05, ANTHRACITE)
    elif kind == 'column':
        shaft, cap, height = COLUMN_SIZE
        height = item.height or height
        T.post(e, n, shaft, 0, height - 0.15, POSTER, 12)
        T.post(e, n, cap, height - 0.15, height, CONCRETE, 12)
    elif kind == 'flagpole':
        T.post(e, n, 0.05, 0, item.height or POLE_HEIGHT, WHITE, 6)
    elif kind == 'street_cabinet':
        length, width, height = CABINET_SIZE
        T.box(e, n, a, item.length or length, item.width or width, 0, item.height or height, colour or CABINET)
    elif kind == 'bike_share':
        wide, deep, height = STELE
        T.box(e, n, across, wide, deep, 0, height, ANTHRACITE)
        for low, high in ((height - 0.5, height - 0.02), (height - 1.0, height - 0.85)):
            T.box(e, n, across, wide - 0.02, deep + 0.02, low, high, SIGN_RED)
    elif kind == 'table_tennis':
        length, width, height = TABLE_SIZE
        T.box(e, n, a, length, width, height - 0.06, height, TABLE, level=True)
        T.box(e, n, across, width, 0.02, height, height + 0.15, STEEL, level=True)
        for end in (-0.8, 0.8):
            T.box(*item.at(end), across, 1.0, 0.12, 0, height - 0.06, CONCRETE)
    elif kind in ('swing', 'basketswing'):
        length, height = SWING if kind == 'swing' else BASKET
        length, height = float(np.clip(item.length or length, 2.0, 7.0)), item.height or height
        half = length / 2
        T.box(e, n, a, length, 0.1, height - 0.1, height, STEEL, level=True)
        for end in (-half + 0.05, half - 0.05):
            for foot in (-0.9, 0.9):
                T.beam((*item.at(end, foot), None), (*item.at(end), height - 0.05), 0.08, 0.22, STEEL)
        if kind == 'swing':
            seats = 1 if tags.get('capacity') == '1' or length < 2.3 else 2
            for k in range(seats):
                middle = length * ((k + 0.5) / seats - 0.5)
                T.box(*item.at(middle), a, 0.45, 0.18, 0.45, 0.49, ANTHRACITE, level=True)
                for side in (-0.22, 0.22):
                    T.box(*item.at(middle + side), a, 0.02, 0.02, 0.49, height - 0.1, GALVANISED, level=True)
        else:
            T.post(e, n, 0.55, 0.45, 0.53, ANTHRACITE, 10, level=True)
            for side in (-1, 1):
                for front in (-1, 1):
                    T.beam((*item.at(side * 0.35, front * 0.38), 0.5), (*item.at(side * 0.45), height - 0.1), 0.03, 0.08, GALVANISED)
    elif kind == 'slide':
        slide(T, item)
    elif kind == 'seesaw':
        half = min(item.length or SEESAW, 5.0) / 2
        T.box(e, n, a, 0.2, 0.25, 0, 0.5, GALVANISED)
        T.beam((*item.at(-half), 0.3), (*item.at(half), 0.8), 0.18, 0.08, TIMBER)
        for end, up in ((-half + 0.45, 0.3 + 0.45 * 0.25 / half), (half - 0.45, 0.8 - 0.45 * 0.25 / half)):
            T.box(*item.at(end), across, 0.4, 0.03, up, up + 0.25, GALVANISED, level=True)
    elif kind == 'springy':
        T.post(e, n, 0.09, 0, 0.4, ANTHRACITE)
        T.plate(e, n, a, [(-0.4, 0.4), (0.35, 0.4), (0.45, 0.85), (0.25, 0.85), (-0.4, 0.62)], 0.2, SIGN_RED)
    elif kind == 'sandpit':
        sandpit(T, item)


def slide(T, item):
    """A steel chute from its top, the first point of a line, to its foot: on a ladder, or down a slope where the ground falls as much."""
    line = shapely.get_coordinates(item.shape) if item.shape is not None and item.shape.geom_type == 'LineString' else (
        np.array([item.at(-(item.length or SLIDE) / 2), item.at((item.length or SLIDE) / 2)]))
    ground = T.ground.heights(line) - T.middle
    if ground[-1] > ground[0] + 0.5:   # drawn upwards
        line, ground = line[::-1], ground[::-1]
    along = lambda points: np.r_[0, np.cumsum(np.hypot(*np.diff(points, axis=0).T))]
    run = along(line)
    height = float(np.clip(run[-1] * 0.5, 1.0, 2.0))
    free = ground[0] - ground[-1] < height * 0.6
    top = ground[0] + (height if free else 0.3)
    straight = lambda run: np.interp(run, (0, max(run[-1] - 0.4, 0.1), run[-1]), (top, ground[-1] + 0.3, ground[-1] + 0.25))
    # over a mound between its ends, in pieces of 1 m
    fine = shapely.get_coordinates(shapely.segmentize(shapely.LineString(line), 1.0))
    under = T.ground.heights(fine) - T.middle + 0.1
    if (under > straight(along(fine))).any():
        line, z = fine, np.maximum(straight(along(fine)), under)
    else:
        z = straight(run)
    for k in range(len(line) - 1):
        p, q = (*line[k], z[k]), (*line[k + 1], z[k + 1])
        T.beam(p, q, 0.45, 0.05, STEEL)
        for side in (-0.24, 0.24):
            T.beam(p, q, 0.04, 0.2, STEEL, shift=side, lift=0.15)
    if free:
        back = (line[0] - line[1]) / np.hypot(*(line[0] - line[1]))
        foot = line[0] + back * 0.7
        for side in (-0.22, 0.22):
            T.beam((*foot, None), (*line[0], top + 0.5), 0.05, 0.2, STEEL, shift=side)
        for step in range(1, 5):
            at = foot + (line[0] - foot) * (step / 5 * top / (top + 0.5))
            up = ground[0] + (top - ground[0]) * step / 5
            T.box(*at, math.atan2(back[1], back[0]) + math.pi / 2, 0.42, 0.1, up - 0.04, up, STEEL, level=True)


def sandpit(T, item):
    """Sand a little over the ground, in pieces that follow it, and a frame round a small one."""
    outline = item.shape if item.shape is not None and item.shape.area else shapely.Polygon([item.at(x, y) for x, y in (
        (-PIT / 2, -PIT / 2), (PIT / 2, -PIT / 2), (PIT / 2, PIT / 2), (-PIT / 2, PIT / 2))])
    def raised(points, up):
        return [(*p, z + up) for p, z in zip(points, T.ground.heights(points))]
    west, south, east, north = outline.bounds
    faces = []
    for x in np.arange(west, east, CELL):
        for y in np.arange(south, north, CELL):
            cell = shapely.intersection(outline, shapely.box(x, y, x + CELL, y + CELL))
            for part in shapely.get_parts(shapely.constrained_delaunay_triangles(cell)) if cell.area > 0.001 else ():
                faces.append(raised(shapely.get_coordinates(shapely.orient_polygons(part))[:3], 0.06))
    rings = [shapely.get_coordinates(shapely.segmentize(part.exterior, CELL * 2)) for part in shapely.get_parts(shapely.orient_polygons(outline))]
    for ring in rings:
        low, high = raised(ring, -0.1), raised(ring, 0.06)
        faces += [[low[k], low[k + 1], high[k + 1], high[k]] for k in range(len(ring) - 1)]
    T.parts.append(([('RoofSurface', face) for face in faces], SAND))
    barrier = item.tags.get('barrier')
    if outline.area <= FRAMED:
        for ring in rings:
            for p, q in zip(ring, ring[1:]):
                middle, way = (p + q) / 2, q - p
                T.middle = T.ground.heights(middle[None])[0]
                T.box(*middle, math.atan2(way[1], way[0]), float(np.hypot(*way)) + 0.15, 0.15, 0, 0.2, STONE if barrier else TIMBER)


def walls_of(buildings):
    """The buildings' walls (shapely areas) as a tree of lines with the building on their left."""
    lines = [shapely.linestrings(np.stack([points[:-1], points[1:]], 1))
             for area in shapely.get_parts(shapely.orient_polygons(np.array(buildings, object)))
             for ring in (area.exterior, *area.interiors) for points in [shapely.get_coordinates(shapely.remove_repeated_points(ring))]]
    return shapely.STRtree(np.concatenate(lines) if lines else [])


def single(items):
    """Of (kind, east, north, whether mapped as a line or outline), the numbers of those to draw: not a thing mapped twice, of
    which the one with an outline stays."""
    kept, places = [], {}
    for k in sorted(range(len(items)), key=lambda k: (not items[k][3], items[k][:3])):
        kind, e, n, _ = items[k]
        near = places.setdefault(kind, [])
        if all(math.dist((e, n), at) >= SAME.get(kind, 0.5) for at in near):
            near.append((e, n))
            kept.append(k)
    return sorted(kept)


def measured():
    """What the scan measures of the items, by their OpenStreetMap ids."""
    return {row['id']: row for row in json.loads(FOUND.read_text())}
