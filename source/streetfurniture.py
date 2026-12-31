"""What stands in the city's streets, from OpenStreetMap, and its lamps, from ewb (bernlamps.py), on the
city's ground (tiles/made/ground, so build that first): tiles/made/furniture/, one file a square of 1 km in the buildings' format
(pack.py), each part of a thing with EGID 0 and its colour on all its faces; and
tiles/made/lamps.bin, the street lamps, which the viewer draws itself (viewer/lamps.js), so that they
glow at night.

    nix develop -c python3 source/streetfurniture.py

Benches, bins, post boxes, fire hydrants,
recycling points, bike stands and picnic tables, as plain shapes of usual sizes. Those mapped as a point are turned to
the nearest road (a bench to a road or path), and moved out of a photo scan's foot (tiles/sculptures, a statue's stair wall, say) to CLEAR in front of it,
as the scan measured the wall and the map's point is rough.

What the map says of a bench is followed (bench()): whether it has a backrest, the way a sitter faces (at a point), its colour or else
its material's, and its length or seats. Without the tag it has a backrest, faces the nearest road or path (an assumption), is BENCH_LENGTH
long and has the city's GREEN: as most without a colour or material have in SWISSIMAGE. A bench mapped as a line is drawn along it, the line in its middle; its back is on the side
away from the road or path, and inside a ring, as round a tree; without the tags it is concrete, as most of them show there.

Bike stands are drawn only for bicycle_parking=stands or wide_stands, not for wheel loops, racks, bollards,
sheds, mere floor and so on (kind_of()): one for two bikes of the capacity. At a point they stand in one row
along the road, ROW_STANDS at most, also without a type, and STANDS of them without a capacity. In a mapped outline they
stand in rows along it, but without a type none do: of the outlines with one, three in four are something else. Benches
and bike stands mapped as underground are left out.

The street lamps stand on a bridge's deck where their street is on it, facing the street or path they stand at (bernlamps.py). ewb doesn't say how high they are: the laser scan shows it of some
(scanlamps.py), and those near them that are held the same way over the same kind of street are as high
(bernlamps.likely). Under a low bridge, a shelter's roof or another roof (tiles/made/buildings) a lamp is fixed to that, without a pole. The sizes that aren't
tagged are a likeness, not measured, and the same everywhere in the city. Bollards, signs, playground things and other small
items are street_items.py's. Toboggan runs and towers come from
attractions.py, the railings of the bridges that the scan has and the city's model lacks from bridges.py. Fences, walls and
hedges are not drawn (yet).

tiles/made/lamps.bin: b'CLMP', uint32 version, uint32 count; then for each lamp east and north from
ORIGIN, the height of its foot and the lamp's height, in cm, the direction square to its street, towards
it, or for a lamp on a wire the wire's, in hundredths of a degree from east to north (-1 without a street within
LAMP_STREET), how far the street's middle is that way, in cm (negative the other way), and for a lamp on a wire how far
the wire goes that way and the other, in cm, negative to a mast and positive to a wall or the next lamp, 0 where it is drawn
from the lamp on that side; 0 that way and the arm's length the other for one on an arm, from its mast or a wall; 0 and 0
for a lamp on top of its own pole, and FIXED on both sides for one under a roof; and its share of a
lamp's usual light, in hundredths (all int32)."""
import functools, hashlib, json, math, re, struct, sys
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict

import numpy as np
import shapely
import shapely.ops
from scipy.spatial import cKDTree

import attractions
import bernlamps
from bernlamps import hung
import stair_handrails
import street_items
from street_items import number
from city_ground import ORIGIN, Ground
from ground_walls import surveyed as survey_walls
import bridges as bridge_parts
from pack import pack
import osm
import pitch_equipment
import pitch_markings
import under_bridges
from transit import Decks
from scan import BRIDGE, STEP as SCAN_STEP, scan_ground
from survey import SOURCE as SURVEY, objects as survey_objects
from swissdata import MADE, TILES, to_lv95, write_index
from sculpture_file import read_ground as scanned_ground

MAGIC, VERSION = b'CLMP', 4
HEADS = TILES / 'street-lamps.json'   # scanlamps.py's
SEEN_LAMP = 1.5      # m in plan from a lamp to the head the scan shows of it, at most
LAMP_UP = 3.0, 13.0  # m a head is over the lamp's foot
DECK = 60.0          # m from the ground up to a bridge's deck, at most
CORNER = 2.0         # m: a lamp at a corner lights the main street rather than a service road this much nearer
LAMP_STREET = 15     # m from a lamp to the middle of the street it lights, at most; else of a path
MOTORWAY = 12        # m from the line of a motorway's bridge that it reaches at most (a guess)
SEEN = 1.0           # m between a structure's height and the scan's of a bridge that is the same
DECK_THICK = 1.3     # m from a deck's top to a lamp's head under it (a guess, as source/bernstructures.py's DECK_DEPTH)
LOWEST = 2.5         # m: nor is a lamp under a deck made lower than this
LOW_ROOF = 2.0       # m over a lamp's foot: a roof lower than this isn't over a lamp but beside it
ROOF_THICK = 0.3     # m from a roof's top to a lamp's head under it (a guess)
ROOF_WIDE = 0.7      # m: a roof is over a lamp if it is this far round it too, on half of the sides
FIXED = 0.01         # m of wire on both sides of a lamp without a pole or a wire to be seen
STEP = 0.5           # m: a corner this far off the ground at the middle is over a wall or an edge
SINK = 0.2           # m a thing reaches into the ground, so that none stands in the air on a slope
CLEAR = 0.5          # m from a scan's foot to a thing's middle: half a bench's depth, with its back
ROADS = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
         'living_street', 'service', 'primary_link', 'secondary_link', 'tertiary_link'}
# the federal roads office's, which ewb's lamps don't light: those beside or under one are another street's
FEDERAL = {'motorway'}
# what a lamp lights where no road is near
PATHS = {'footway', 'path', 'cycleway', 'steps', 'track'}
BENCH_LENGTH = 1.8   # m
SEAT = 0.45          # m of a bench for each seat: a BENCH_LENGTH for four, the most common number
BENCH_DEPTH = 0.45   # m
PIECE = 3.0          # m of a long bench that follow the ground as one, at most
STANDS = 5           # at a point without a capacity
STAND_GAP = 0.8      # m from one bike stand to the next, where an outline doesn't say otherwise
ROW = 1.8            # m across an outline that a row of stands takes at least, a bike's length (a guess)
ROW_STANDS = 25      # at a point, at most: a larger parking isn't one row, and how it lies the point doesn't tell
# colours, sRGB
METAL, DARK = (138, 141, 143), (62, 66, 70)
WOOD = (150, 129, 106)   # between a new bench's boards and weathered ones, in photos and SWISSIMAGE
YELLOW, RED, BIN = (242, 194, 0), (184, 72, 58), (93, 106, 95)
STONE = (161, 159, 153)   # as source/swissfountains.py's
MATERIALS = {'wood': WOOD, 'lacquered_wood': WOOD, 'varnished_wood': WOOD, 'metal': METAL, 'steel': METAL,
             'concrete': attractions.CONCRETE, 'stone': STONE, 'granite': STONE}   # a plastic one can have any colour
# the names in colour=* that Bern's benches have, as paints rather than CSS's pure colours: green is the city's own bench in
# two street photos (Panoramax, of the benches with a panoramax tag), blue, red, brown and petrol are what SWISSIMAGE shows
# of benches with that tag, the rest are by hand or, the greys and pale ones, about CSS's
GREEN = (115, 145, 130)
COLOURS = {
    'green': GREEN, 'darkgreen': (62, 90, 80), 'darkseagreen': (143, 188, 143), 'petrol': (65, 105, 115), 'teal': (65, 120, 120),
    'blue': (75, 98, 178), 'cyan': (95, 185, 200), 'paleturquoise': (175, 238, 238),
    'red': (214, 95, 75), 'maroon': (105, 50, 45), 'pink': (255, 192, 203), 'yellow': YELLOW,
    'brown': (118, 104, 86), 'braun': (118, 104, 86), 'lightbrown': WOOD,
    'black': (40, 41, 43), 'darkslategrey': (47, 79, 79), 'gray': (128, 128, 128), 'grey': (128, 128, 128),
    'silver': (192, 192, 192), 'lightgray': (211, 211, 211), 'white': (240, 240, 236)}
COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
FILTER = ['n/highway=street_lamp', 'w/wikidata=Q1515399',
          'nw/amenity=bench,bicycle_parking', 'n/amenity=waste_basket,post_box,recycling', 'n/emergency=fire_hydrant',
          'n/leisure=picnic_table', 'w/highway=' + ','.join(sorted(ROADS | PATHS | {'pedestrian'})), *attractions.FILTER, *street_items.FILTER]
SOURCES = {
    'swissTLM3D, OpenStreetMap (where sports pitches\' goals and nets stand)': {
        'url': 'tiles/sports.json (source/swisssports.py)',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices; © OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    'OpenStreetMap (street furniture)': {'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    'swissSURFACE3D (where the scan has them, places and sizes)': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}
LAMP_SOURCES = {
    'Energie Wasser Bern (street lamps)': bernlamps.SOURCE,
    'OpenStreetMap (street lamps ewb has not, and the streets)': SOURCES['OpenStreetMap (street furniture)'],
    'Cadastral survey (what holds a lamp, and the bridges)': SURVEY,
    'SWISSIMAGE (the lamps over the Wankdorfplatz)': {
        'url': 'https://www.swisstopo.admin.ch/en/orthoimage-swissimage-10',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'swissSURFACE3D (which streets are on a bridge, how high the lamps are)': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'heights': 'the city\'s ground, bridges and roofs (tiles/made/ground, tiles/made/structures, tiles/made/buildings, tiles/shelters)',
}


def read_osm(path):
    """OpenStreetMap's XML: the nodes as {id: (east, north, tags)} and the ways as [(tags, [node id,
    ...])]."""
    root = ET.parse(path).getroot()
    if root.tag != 'osm':
        raise ValueError(f'{path} is not an OSM XML extract')
    tags = lambda el: {t.get('k'): t.get('v') for t in el.findall('tag')}
    nodes = {nd.get('id'): (*to_lv95(float(nd.get('lat')), float(nd.get('lon'))), tags(nd)) for nd in root.iter('node')}
    ways = [(tags(way), [r.get('ref') for r in way.findall('nd')]) for way in root.iter('way')]
    return nodes, ways


class Things:
    """The parts of the things of a square: (surfaces, colour), each surface ('RoofSurface', its
    corners (east, north, height)), all faces 'RoofSurface' so that they take the part's colour."""

    def __init__(self, ground):
        self.ground, self.parts = ground, []
        self.middle = math.nan   # the ground's height at the middle of the thing being added

    def standing(self, ring, base, top, colour, level=False):
        """A prism on the ring (counter-clockwise from above) from `base` to `top` m above the
        ground under each corner (but where that is a STEP away, as beside a wall, under the thing's
        middle, or everywhere if it is to be `level`), reaching SINK into it where it stands on it."""
        g = [self.middle if level or abs(h - self.middle) > STEP else h for h in self.ground.heights(np.array(ring))]
        low = [h + base - (SINK if base == 0 else 0) for h in g]
        high = [h + top for h in g]
        n = len(ring)
        surfaces = [('RoofSurface', [(*ring[k], low[k]), (*ring[(k + 1) % n], low[(k + 1) % n]),
                                     (*ring[(k + 1) % n], high[(k + 1) % n]), (*ring[k], high[k])]) for k in range(n)]
        surfaces.append(('RoofSurface', [(*p, h) for p, h in zip(ring, high)]))
        self.parts.append((surfaces, colour))

    def box(self, e, n, along, length, width, base, top, colour, level=False):
        """A box `length` along the direction `along` (radians from east)."""
        c, s = math.cos(along), math.sin(along)
        ring = [(e + c * dl - s * dw, n + s * dl + c * dw) for dl, dw in
                ((-length / 2, -width / 2), (length / 2, -width / 2), (length / 2, width / 2), (-length / 2, width / 2))]
        self.standing(ring, base, top, colour, level)

    def post(self, e, n, r, base, top, colour, sides=8, level=False):
        self.standing([(e + r * math.cos(k * 2 * math.pi / sides), n + r * math.sin(k * 2 * math.pi / sides))
                       for k in range(sides)], base, top, colour, level)

    def plate(self, e, n, along, outline, thick, colour):
        """An upright plate of a convex outline, counter-clockwise as (m along the direction `along`, m over the ground at the
        thing's middle), seen from the right of that direction."""
        c, s = math.cos(along), math.sin(along)
        front, back = ([(e + c * x + s * off, n + s * x - c * off, self.middle + up) for x, up in outline] for off in (thick / 2, -thick / 2))
        k = len(outline)
        self.parts.append(([('RoofSurface', face) for face in (
            front, back[::-1], *([front[i], back[i], back[(i + 1) % k], front[(i + 1) % k]] for i in range(k)))], colour))

    def beam(self, p, q, width, thick, colour, shift=0.0, lift=0.0):
        """A sloping bar between two points (east, north, m over the ground at the thing's middle, or None to stand on the ground
        there), `width` across and `thick` in height, moved `shift` to its left and `lift` up."""
        ends = [self.ground.heights(np.array([(x, y)]))[0] - SINK if z is None else self.middle + z for x, y, z in (p, q)]
        length = math.dist(p[:2], q[:2])
        left = np.array([p[1] - q[1], q[0] - p[0]]) / length
        ring = lambda up: [(*(np.array(at[:2]) + left * (shift + side * width / 2)), z + lift + up)
                           for at, z, side in ((p, ends[0], -1), (q, ends[1], -1), (q, ends[1], 1), (p, ends[0], 1))]
        self.parts.append((attractions.solid(ring(-thick / 2), ring(thick / 2)), colour))


def bearing(text):
    """direction=*, degrees or a compass point, in degrees clockwise from north, or None: also for a range."""
    text = (text or '').strip().upper()
    if text in COMPASS:
        return COMPASS.index(text) * 22.5
    return float(text) % 360 if re.fullmatch(r'\d+(\.\d+)?', text) else None


def colour(tags, line=False):
    """A bench's colour: the tagged one, else its material's, that of its surface first, else GREEN, or for a line concrete."""
    text = re.sub('[ _-]', '', tags.get('colour', '').lower())
    if found := re.fullmatch('#([0-9a-f]{3}|[0-9a-f]{6})', text):
        digits = found[1] if len(found[1]) == 6 else ''.join(d * 2 for d in found[1])
        return tuple(bytes.fromhex(digits))
    if text in COLOURS:
        return COLOURS[text]
    named = [m.strip() for key in ('surface', 'material') for m in tags.get(key, '').split(';')]
    return next((MATERIALS[m] for m in named if m in MATERIALS), attractions.CONCRETE if line else GREEN)


def bench(tags, line=False):
    """What a bench's tags say: its length in m, whether it has a back of its own (not with backrest=wall), the bearing
    a sitter faces or None, and its colour."""
    seats = number(tags.get('seats'))
    length = number(tags.get('length')) or (seats * SEAT if seats else BENCH_LENGTH)
    return length, tags.get('backrest', 'yes') not in ('no', 'wall'), bearing(tags.get('direction')), colour(tags, line)


def hidden(tags):
    """Whether it is mapped as underground."""
    return any(tags.get(key, '').startswith('-') for key in ('layer', 'level'))


def bench_along(T, line, a, back, colour):
    """A bench along a line (shapely), its back inside a ring, or on the right of the direction `a`."""
    points = shapely.get_coordinates(shapely.segmentize(shapely.remove_repeated_points(line), PIECE))
    ring = line.is_ring
    steps = np.diff(points, axis=0)
    left = np.column_stack([-steps[:, 1], steps[:, 0]]) / np.hypot(*steps.T)[:, None]
    before, after = np.vstack([left[-1] if ring else left[0], left]), np.vstack([left, left[0] if ring else left[-1]])
    # at a corner the pieces meet on the line that halves it, but not far out at a sharp one
    joint = (before + after) / np.maximum(1 + (before * after).sum(1), 0.5)[:, None]
    if ring:
        side = 1 if shapely.is_ccw(line) else -1
    else:
        side = 1 if (points[-1] - points[0]) @ (math.cos(a), math.sin(a)) < 0 else -1

    def strip(inner, outer, base, top):
        for k in range(len(steps)):
            corners = [points[k] + joint[k] * inner, points[k + 1] + joint[k + 1] * inner,
                       points[k + 1] + joint[k + 1] * outer, points[k] + joint[k] * outer]
            T.middle = T.ground.heights(points[k:k + 2].mean(0, keepdims=True))[0]
            T.standing(corners, base, top, colour)
    strip(-BENCH_DEPTH / 2, BENCH_DEPTH / 2, 0.42, 0.47)
    if back:
        strip(side * 0.22 - 0.025, side * 0.22 + 0.025, 0.5, 0.85)


def rows_in(outline, count):
    """The places of `count` bike stands in an outline (a shapely polygon), or of as many as fit a row STAND_GAP apart if it
    is None, as (east, north), and the direction of their rows (radians from east): along its longer side, in as few
    rows as have room for them."""
    corner, across, along = street_items.sides(outline)
    for rows in range(1, max(1, int(np.hypot(*across) / ROW)) + 1):
        starts = [corner + across * (k + 0.5) / rows for k in range(rows)]
        inside = shapely.intersection(outline, shapely.MultiLineString([(p, p + along) for p in starts]))
        # not where a row only touches a corner
        inside = shapely.MultiLineString([part for part in shapely.get_parts(inside) if part.length])
        if count is None or inside.length >= count * STAND_GAP:
            break
    count = count or int(inside.length / STAND_GAP)
    places = shapely.line_interpolate_point(inside, (np.arange(count) + 0.5) / count, normalized=True)
    return shapely.get_coordinates(places), math.atan2(along[1], along[0])


def thing(T, kind, e, n, a, tags, shape=None):
    """One thing at (e, n), turned to `a` (radians from east, along the nearest road; a bench's sitter faces a quarter turn
    left of it), or in its mapped shape (shapely)."""
    if kind == 'bench':
        length, back, faces, paint = bench(tags, shape is not None)
        if shape is not None:
            return bench_along(T, shape, a, back, paint)
        if faces is not None:
            a = -math.radians(faces)
        T.box(e, n, a, length, BENCH_DEPTH, 0.42, 0.47, paint)
        if back:
            c, s = math.cos(a + math.pi / 2), math.sin(a + math.pi / 2)
            T.box(e - c * 0.22, n - s * 0.22, a, length, 0.05, 0.5, 0.85, paint)
    elif kind == 'picnic_table':
        c, s = math.cos(a + math.pi / 2), math.sin(a + math.pi / 2)
        T.box(e, n, a, 1.8, 0.75, 0.71, 0.76, WOOD)
        for side in (-0.7, 0.7):
            T.box(e + c * side, n + s * side, a, 1.8, 0.28, 0.41, 0.46, WOOD)
        for end in (-0.65, 0.65):
            T.box(e + math.cos(a) * end, n + math.sin(a) * end, a, 0.08, 1.5, 0.0, 0.41, WOOD)
            T.box(e + math.cos(a) * end, n + math.sin(a) * end, a, 0.08, 0.6, 0.41, 0.71, WOOD)
    elif kind == 'waste_basket':
        T.post(e, n, 0.2, 0, 0.9, BIN)
    elif kind == 'post_box':
        T.post(e, n, 0.05, 0, 0.7, DARK, 6)
        T.box(e, n, a, 0.45, 0.35, 0.7, 1.3, YELLOW)
    elif kind == 'fire_hydrant':
        T.post(e, n, 0.11, 0, 0.8, RED)
    elif kind == 'recycling':
        T.box(e, n, a, 1.5, 1.5, 0, 1.6, BIN)
    elif kind == 'bicycle_parking':
        capacity = number(tags.get('capacity'))
        count = math.ceil(capacity / 2) if capacity else None
        if shape is not None:
            places, a = rows_in(shape, count)
        else:
            on = np.arange(min(count or STANDS, ROW_STANDS)) * STAND_GAP
            places = (e, n) + np.outer(on - on.mean(), (math.cos(a), math.sin(a)))
        ground = T.ground.heights(places)
        for k, p in enumerate(places):
            if shape is not None or count:   # these reach further, over a slope: the height of those next to it, past a dent
                T.middle = np.median(ground[max(k - 2, 0):k + 3])
            T.box(*p, a + math.pi / 2, 0.7, 0.05, 0, 0.75, METAL)


def clear_of(feet, e, n):
    """(e, n), or the point CLEAR outside the feet (one shapely geometry) nearest it, if it is closer."""
    if feet.is_empty or feet.distance(shapely.Point(e, n)) >= CLEAR:
        return e, n
    room = shapely.boundary(shapely.buffer(feet, CLEAR, quad_segs=4))
    q = shapely.ops.nearest_points(room, shapely.Point(e, n))[0]
    return q.x, q.y


def placed(T, e, n, draw, *args):
    """Adds a thing at (e, n) by draw(T, *args), and whether it did: not where a corner of it is off the ground."""
    before = len(T.parts)
    T.middle = T.ground.heights(np.array([(e, n)]))[0]
    draw(T, *args)
    if all(math.isfinite(z) for surfaces, _ in T.parts[before:] for _, ring in surfaces for _, _, z in ring):
        return True
    del T.parts[before:]
    return False


def kind_of(tags, outline=False):
    """What to draw of what is mapped as a point, or as a line or an outline; or None."""
    kind = tags.get('amenity')
    if kind in ('bench', 'bicycle_parking') and hidden(tags):
        return None
    if kind == 'bicycle_parking' and tags.get('bicycle_parking', None if outline else 'stands') not in ('stands', 'wide_stands'):
        return None
    if kind in ('bench', 'waste_basket', 'post_box', 'recycling', 'bicycle_parking'):
        return kind
    if tags.get('leisure') == 'picnic_table':
        return 'picnic_table'
    if tags.get('emergency') == 'fire_hydrant':
        return 'fire_hydrant'
    return None


def roof_over(roofs, e, n, z, height):
    """The height of a roof over a lamp of this height, or NaN: not of what is narrow, as a wall's top is."""
    over = lambda e, n: roofs.height(e, n, z + (LOW_ROOF + height) / 2, (height - LOW_ROOF) / 2)
    roof = over(e, n)
    if not math.isfinite(roof):
        return math.nan
    round_it = (over(e + ROOF_WIDE * math.cos(a), n + ROOF_WIDE * math.sin(a)) for a in np.arange(8) * math.pi / 4)
    return roof if sum(map(math.isfinite, round_it)) >= 4 else math.nan


def small_items(nodes, ways, ground, seated, lamps):
    """street_items.py's things, by square, and counters of what is known of them: those inside a building left out, those
    mapped twice drawn once, signs on the wall they hang on and signposts on their lamp (of the places `lamps`)."""
    found = []
    for i, (e, n, tags) in nodes.items():
        if tags and ground.inside(e, n) and (kind := street_items.kind_of(tags)):
            found.append((kind, e, n, tags, None, f'n{i}'))
    for tags, ids in ways:
        points = [nodes[i][:2] for i in ids if i in nodes]
        if len(set(points)) < 2 or not (kind := street_items.kind_of(tags)) or kind == 'bollard':
            continue
        shape = under_bridges.area([points]) if points[0] == points[-1] and len(points) > 3 else shapely.LineString(points)
        if shape.is_empty:
            continue
        e, n = shape.centroid.coords[0]
        if ground.inside(e, n):
            found.append((kind, e, n, tags, shape, None))
    found = [found[k] for k in street_items.single([(kind, e, n, shape is not None) for kind, e, n, _, shape, _ in found])]
    found.sort(key=lambda row: row[:3])
    items, how = defaultdict(list), defaultdict(Counter)
    if not found:
        return items, how

    at = shapely.points([row[1:3] for row in found])
    buildings = under_bridges.areas_of(survey_objects(shapely.total_bounds(at) + (-9, -9, 9, 9), 'LCSF'), 'Gebaeude')
    walls = street_items.walls_of(buildings)
    indoors = set(shapely.STRtree(shapely.buffer(buildings, -street_items.INDOORS)).query(at, 'within')[0].tolist())
    poles, scans = cKDTree(lamps), street_items.measured()
    for k, (kind, e, n, tags, shape, ident) in enumerate(found):
        if k in indoors:
            how[kind]['left out: in a building'] += 1
            continue
        item = street_items.Item(kind, e, n, seated(e, n), tags, shape, scans.get(ident), bearing(tags.get('direction')))
        if kind in street_items.SIGNS:
            street_items.hang(item, walls)
        elif kind == 'guidepost':
            far, lamp = poles.query((e, n))
            if far < (1.5 if tags.get('support') == 'street_lamp' else 0.4):
                (item.e, item.n), item.on_lamp = lamps[lamp], True
        items[math.floor(item.e / 1000), math.floor(item.n / 1000)].append(item)
    return items, how


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    ground = Ground(MADE / 'ground')
    if not ground.squares:
        sys.exit('no ground in tiles/made/ground: make it first (docs/updating-data.md)')
    nodes, ways = read_osm(osm.only('furniture', *FILTER))

    # the roads' segments, for the direction a thing is turned to
    def segments_of(kinds, bridge=False, tunnel=False):
        lines = []
        for tags, ids in ways:
            if tags.get('highway') in kinds and (not bridge or tags.get('bridge', 'no') != 'no') and (
                    not tunnel or tags.get('tunnel', 'no') != 'no'):
                pts = [nodes[i][:2] for i in ids if i in nodes]
                lines += [shapely.LineString((a, b)) for a, b in zip(pts, pts[1:]) if a != b]
        return lines
    segments = segments_of(ROADS)
    roads = shapely.STRtree(segments)

    def angle(e, n):
        if not segments:
            return 0.0
        (a, b) = shapely.get_coordinates(segments[roads.nearest(shapely.Point(e, n))])
        return math.atan2(b[1] - a[1], b[0] - a[0])

    tier = lambda lines: (shapely.STRtree(lines), lines)
    lit = tier(segments_of(ROADS - FEDERAL | {'pedestrian'})), tier(segments_of(PATHS))
    main_streets, all_lit = tier(segments_of(ROADS - FEDERAL - {'service'})), tier(lit[0][1] + lit[1][1])
    bridges = {line.wkb for line in segments_of(ROADS | PATHS | {'pedestrian'}, bridge=True)}
    tunnels = {line.wkb for line in segments_of(ROADS | PATHS | {'pedestrian'}, tunnel=True)}

    walks = [line for line in segments_of(ROADS - FEDERAL | PATHS - {'steps'} | {'pedestrian'}) if line.wkb not in tunnels]
    walked_by = shapely.STRtree(walks)

    def seated(e, n):
        """What thing() turns a bench to, so that it faces the nearest point of a road or path."""
        at = shapely.Point(e, n)
        way = walks[walked_by.nearest(at)]
        _, (to_e, to_n) = shapely.get_coordinates(shapely.shortest_line(at, way))
        if (to_e, to_n) == (e, n):   # a point of the way itself: along it
            (from_e, from_n), (to_e, to_n) = shapely.get_coordinates(way)
            return math.atan2(to_n - from_n, to_e - from_e)
        return math.atan2(to_n - n, to_e - e) - math.pi / 2

    motorways = shapely.STRtree(segments_of(FEDERAL, bridge=True))

    corners = np.array(list(ground.squares)) * 1000
    surveyed = shapely.STRtree(under_bridges.outlines((*corners.min(0), *(corners.max(0) + 1000)), under_bridges.BRIDGE))
    scans = functools.cache(lambda e, n: scan_ground((e, n), BRIDGE)[1])

    def scanned_deck(e, n):
        """The laser scan's height of a bridge at the point, or NaN."""
        km = math.floor(e / 1000), math.floor(n / 1000)
        j, i = int((n - km[1] * 1000) / SCAN_STEP), int((e - km[0] * 1000) / SCAN_STEP)
        # with the cells round it, as a railing or a tree can hide the edge
        near = scans(*km)[max(j - 1, 0):j + 2, max(i - 1, 0):i + 2]
        return np.median(near[np.isfinite(near)]) if np.isfinite(near).any() else math.nan

    def facing(e, n, tiers=lit):
        """The direction square to the street a lamp lights, towards it, a unit vector or None without one, how far
        the street's middle is, and whether it is on a bridge: True or False as it is mapped, or None if
        that doesn't tell, as neither OpenStreetMap nor the survey has a bridge there. The nearest line of
        the first of the `tiers` that has one in reach: a path only where there is no street."""
        for tree, lines in tiers:
            near = tree.query_nearest(shapely.Point(e, n), max_distance=LAMP_STREET, all_matches=False)
            if len(near):
                line = lines[near[0]]
                (ae, an), (be, bn) = shapely.get_coordinates(line)
                length = math.dist((ae, an), (be, bn))
                # square to the street, on the side its line is on
                de, dn = (an - bn) / length, (be - ae) / length
                off = (ae - e) * de + (an - n) * dn
                if off < 0:
                    de, dn, off = -de, -dn, -off
                return (de, dn), off, line.wkb in bridges or (
                    None if line.wkb not in tunnels and not len(surveyed.query(shapely.Point(e, n), 'intersects')) else False)
        return None, 0, False

    _, feet = scanned_ground((-math.inf, -math.inf, math.inf, math.inf))
    things, lamps, cleared = defaultdict(list), [], 0
    along = {i for tags, ids in ways if kind_of(tags, outline=True) == 'bench' for i in ids}
    for i, (e, n, tags) in nodes.items():
        square = (math.floor(e / 1000), math.floor(n / 1000))
        if square not in ground.squares:
            continue
        if tags.get('highway') == 'street_lamp':
            try:
                height = float(tags['height'])
            except (KeyError, ValueError):
                height = math.nan
            lamps.append((e, n, height))
        kind = kind_of(tags)
        if kind and not (kind == 'bench' and i in along):   # a line's own point is the same bench
            if (e, n) != (moved := clear_of(feet, e, n)):
                cleared += 1
            things[square].append((kind, *moved, tags, None))
    for tags, ids in ways:
        if tags.get('amenity') not in ('bench', 'bicycle_parking') or not (kind := kind_of(tags, outline=True)):
            continue
        points = [nodes[i][:2] for i in ids if i in nodes]
        if len(set(points)) < (2 if kind == 'bench' else 3):
            continue
        shape = shapely.LineString(points) if kind == 'bench' else shapely.make_valid(shapely.Polygon(points))
        if kind != 'bench' and not shape.area:
            continue
        e, n = shape.centroid.coords[0]
        square = (math.floor(e / 1000), math.floor(n / 1000))
        if square in ground.squares:
            things[square].append((kind, e, n, tags, shape))
    print(f'{sum(map(len, things.values()))} things, '
          f'{cleared} moved out of a scan\'s foot', file=sys.stderr)

    decks = Decks(MADE / 'structures')
    sights = defaultdict(list)
    for kind, (e, n), parts in attractions.attractions(nodes, ways, ground, decks):
        if parts:
            sights[math.floor(e / 1000), math.floor(n / 1000)].append((kind, parts))
    for field in pitch_markings.read_fields():
        for at, boxes in pitch_equipment.equipment(field):
            T = Things(ground)
            T.middle = ground.heights(at[None])[0]
            for box in boxes:
                T.box(*box)
            if all(math.isfinite(z) for surfaces, _ in T.parts for _, ring in surfaces for _, _, z in ring):
                sights[math.floor(at[0] / 1000), math.floor(at[1] / 1000)].append((f'{field[0]} equipment', T.parts))
    for (e, n), parts in stair_handrails.handrails(nodes, ways, ground):
        sights[math.floor(e / 1000), math.floor(n / 1000)].append(('handrail', parts))
    for (e, n), kind, faces, colour in bridge_parts.things(bridge_parts.found()):
        sights[math.floor(e / 1000), math.floor(n / 1000)].append((kind, [(faces, colour)]))

    lights, numbers = bernlamps.lights()
    keep = np.array([ground.inside(e, n) for e, n in lights])
    lights, numbers = lights[keep], numbers[keep]
    # of each its place, height, wire, row (bernlamps.places), and the bridge's deck it is on with the streets on that (False:
    # known to be on none)
    lamps = [(e, n, h, None, None, None) for e, n, h in bernlamps.missing(lamps, lights)]
    print(f'{len(lamps)} lamps that only OpenStreetMap has', file=sys.stderr)
    # those in an underpass, but where it is drawn, under a deck
    every = np.vstack([lights, *(lamp[:2] for lamp in lamps)])
    box = (*(every.min(0) - 100), *(every.max(0) + 100))
    walked = all_lit[1]
    sunk = bernlamps.below(lights, numbers, under_bridges.outlines(box, under_bridges.TUNNEL),
                           [line for line in walked if line.wkb in tunnels], [line for line in walked if line.wkb not in tunnels])
    sunk[sunk] = [not any(deck > z + LOWEST for deck in decks.levels(e, n, z, DECK))
                  for (e, n), z in zip(lights[sunk], ground.heights(lights[sunk]))]
    print(f'{sunk.sum()} lights in an underpass that is not drawn', file=sys.stderr)
    lights, numbers = lights[~sunk], numbers[~sunk]
    streets = bernlamps.Streets(list(survey_objects(box, 'LCSF')), [wall for wall, _ in survey_walls(survey_objects(box, 'SOSF'), survey_objects(box, 'SOLI'))])
    outlines = under_bridges.outlines(box, under_bridges.BRIDGE)
    on, decked = bernlamps.on_deck(lights, numbers, outlines, [line for line in walked if line.wkb in bridges],
                                   [line for line in walked if line.wkb not in bridges])
    crossed = shapely.STRtree([outlines[k] for k in decked])
    for k in np.unique(on).tolist():
        here, which = lights[on == k], numbers[on == k]
        surface, tiers = streets, lit
        if k >= 0:
            surface, tiers = bernlamps.Deck(outlines[k], decked[k]), (tier(decked[k]),)
            here = np.array([surface.onto(p) for p in here.tolist()])
        lamps += [(e, n, math.nan, wire, None if row is None else (k, row),
                   (surface, tiers) if k >= 0 else False if len(crossed.query(shapely.Point(e, n), 'intersects')) else None)
                  for e, n, wire, row in bernlamps.places(here, which, surface, lambda e, n: facing(e, n, tiers)[0])]
    lamps += [(e, n, math.nan, wire, row, None) for e, n, wire, row in bernlamps.net()]
    print(f'{len(lights)} lights of ewb, {(on >= 0).sum()} on a bridge\'s deck; '
          f'{len(lamps)} lamps, {sum(hung(lamp[3]) for lamp in lamps)} of them hung, '
          f'{len({lamp[4] for lamp in lamps} - {None})} wires with more than one', file=sys.stderr)
    roofs = Decks(MADE / 'buildings'), Decks(TILES / 'shelters')
    at = np.array([lamp[:2] for lamp in lamps])
    arms = np.array([bool(wire) and not hung(wire) for _, _, _, wire, *_ in lamps])
    # where their poles stand: those on an arm beside the street
    feet = np.array([(e - wire[0][0] * wire[2][0], n - wire[0][1] * wire[2][0]) if arm else (e, n)
                     for (e, n, _, wire, *_), arm in zip(lamps, arms)])
    places, over = [], 0
    for (*head, _, wire, _, on_bridge), arm, (e, n), z, under_head in zip(
            lamps, arms, feet.tolist(), ground.heights(feet), ground.heights(at)):
        surface, tiers = on_bridge or (None, lit)
        way, off, bridge = facing(e, n, tiers)
        if arm:
            way, off = wire[0], max(0, (surface or streets).ahead(head, wire[0]))
        elif surface and not wire:
            way, off = surface.towards((e, n)) or (way, off)
        elif not wire:
            main, middle, _ = facing(e, n, (main_streets,))
            street, near, _ = facing(e, n, lit[:1])
            streetward = [(main, middle)] * bool(main and middle < near + CORNER) + [(street, near)] * bool(street)
            way, off = (next((to for to in streetward if streets.reaches((e, n), *to)), None)
                        or streets.towards((e, n)) or facing(e, n, (all_lit,))[:2])
        # up to the deck only from a street on it: other lamps stand under the bridge. A street that only the scan
        # has on a bridge is over an underpass (a roof over the street isn't a bridge for it)
        levels = decks.levels(e, n, z, DECK)
        if surface:
            bridge = True
            if way and not levels:   # the drawn deck can be narrower than the survey's
                levels = next(filter(None, (decks.levels(e + way[0] * step, n + way[1] * step, z, DECK) for step in (0.5, 1, 1.5, 2))), [])
        elif on_bridge is False:
            bridge = False
        elif bridge is None:
            bridge = bool(levels and abs(levels[-1] - scanned_deck(e, n)) < SEEN)
        # of two under a motorway's bridge the lower
        under = len(levels) > 1 and len(motorways.query(shapely.Point(e, n), 'dwithin', MOTORWAY)) > 0
        deck = levels[-2 if under else -1] if bridge and levels else decks.height(e, n, z, STEP)
        # an arm's pole can stand on a slope or a wall. A lamp is as high over the street under it: if the pole stands higher,
        # its foot is taken to be down there too, if lower, it is longer by the `rise`
        rise = under_head - z if arm and math.isfinite(under_head) and not levels and not decks.levels(*head, under_head, DECK) else 0
        if rise < 0:
            z, rise = under_head, 0
        if math.isfinite(deck):
            over += bridge
            z = max(z, deck)
        places.append((way, off, z, rise))

    # how high: as the scan shows, or as those near it on the same kind of street that are held the same way
    foot = np.array([z for _, _, z, _ in places])
    heads = np.array([(*row['at'], row['top']) for row in json.loads(HEADS.read_text())])
    far, nearest = cKDTree(heads[:, :2]).query(at)
    heights = np.array([lamp[2] for lamp in lamps])
    top = heads[nearest, 2] - foot
    scanned = ~np.isfinite(heights) & (far < SEEN_LAMP) & (top > LAMP_UP[0]) & (top < LAMP_UP[1])
    heights[scanned] = top[scanned]
    # beside paths they are lower
    kinds = np.array(['on a wire' if hung(wire) else 'beside a path' if not facing(e, n, lit[:1])[0] else 'on an arm' if arm else 'on a pole'
                      for (e, n, _, wire, *_), arm in zip(lamps, arms)])
    rises = np.array([rise for *_, rise in places])
    heights = bernlamps.likely(at, kinds, heights - rises) + rises
    print(f'{scanned.sum()} lamps as high as the scan has them; ' + ', '.join(
        f'{kind}: {(kinds == kind).sum()}, {np.median(heights[kinds == kind]):.1f} m' for kind in np.unique(kinds)), file=sys.stderr)

    rows, lowered, roofed, on_wire = [], 0, 0, defaultdict(list)
    for (e, n, _, wire, row, _), arm, (way, off, z, _), height, seen, share in zip(
            lamps, arms, places, heights.tolist(), scanned, bernlamps.shares(at, heights)):
        if not math.isfinite(z):
            continue
        # what is still over it: a deck, or a roof of this height or lower, which holds the lamp
        above = [max(deck - DECK_THICK, z + LOWEST) for deck in decks.levels(e, n, z, height + DECK_THICK) if deck > z + LOWEST]
        lowered += bool(above)
        under_roof = [] if seen else [roof - ROOF_THICK for r in roofs if math.isfinite(roof := roof_over(r, e, n, z, height))]
        roofed += bool(under_roof)
        if above := above + under_roof:
            height, wire, row = min(above) - z, (way or (1, 0), (FIXED, False), (FIXED, False)), None
        ahead = behind = 0
        if hung(wire):
            # the street's middle along the wire, no further than its light can be aimed
            off = float(np.clip(off * (way[0] * wire[0][0] + way[1] * wire[0][1]), -height, height)) if way else 0
            way = wire[0]
            ahead, behind = (-m if mast else m for m, mast in wire[1:])
        elif wire:
            length, stands = wire[2]
            behind = -length if stands else length
        heading = round(math.degrees(math.atan2(way[1], way[0])) * 100) % 36000 if way else -1
        cm = [round(v * 100) for v in (e - ORIGIN[0], n - ORIGIN[1], z, height, off, ahead, behind, share)]
        if row is not None:
            on_wire[row].append(len(rows))
        rows.append([*cm[:4], heading, *cm[4:]])
    if len(rows) < len(lamps):
        print(f'{len(lamps) - len(rows)} lamps left out where the ground has no height', file=sys.stderr)
    rows = np.array(rows, '<i4')
    # a wire is level: its lamps' heads at the height of the highest, also over a carriageway that dips under a crossing.
    # From higher up a lamp lights the ground less
    for row in on_wire.values():
        height = (rows[row, 2] + rows[row, 3]).max() - rows[row, 2]
        rows[row, 8] = np.round(rows[row, 8] * (rows[row, 3] / height) ** 2)
        rows[row, 3] = height
    print(f'{(rows[:, 4] < 0).sum()} lamps without a street or path within {LAMP_STREET} m, {over} on a bridge, {lowered} under one, {roofed} under a roof', file=sys.stderr)
    data = MAGIC + struct.pack('<II', VERSION, len(rows)) + rows.tobytes()
    (MADE / 'lamps.bin').write_bytes(data)
    write_index('lamps', {'all': {'lamps': len(rows), 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}},
                {'sources': LAMP_SOURCES}, replace=True, folder=MADE)
    print(f'tiles/made/lamps.bin: {len(rows)} lamps, {len(data) // 1024} KB', file=sys.stderr)

    items, how = small_items(nodes, ways, ground, seated, feet)

    folder = MADE / 'furniture'
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob('*.bin'):
        old.unlink()
    done, off = {}, 0
    for square in sorted(set(things) | set(sights) | set(items)):
        T = Things(ground)
        counts = defaultdict(int)
        for kind, e, n, tags, shape in sorted(things[square], key=lambda row: row[:3]):
            if placed(T, e, n, thing, kind, e, n, (seated if kind == 'bench' else angle)(e, n), tags, shape):
                counts[kind] += 1
            else:
                off += 1
        for item in items[square]:
            if placed(T, item.e, item.n, street_items.draw, item):
                counts[item.kind] += 1
                how[item.kind]['size: ' + item.sized] += 1
                how[item.kind]['turned: ' + item.turned] += 1
            else:
                off += 1
        for kind, parts in sights[square]:
            T.parts += parts
            counts[kind] += 1
        if not T.parts:
            continue
        name = '{}-{}'.format(*square)
        data = pack([(0, surfaces, colour) for surfaces, colour in T.parts], (square[0] * 1000, square[1] * 1000))
        (folder / f'{name}.bin').write_bytes(data)
        done[name] = {**dict(sorted(counts.items())), 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
        print(f'{name}: {dict(counts)}', file=sys.stderr)
    for kind, by in sorted(how.items()):
        print(f'{kind}: {dict(sorted(by.items()))}', file=sys.stderr)
    if off:
        print(f'{off} things left out where the ground has no height', file=sys.stderr)
    write_index('furniture', done, {'sources': SOURCES}, replace=True, folder=MADE)


if __name__ == '__main__':
    main()
