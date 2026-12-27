"""What stands in the city's streets, from OpenStreetMap, and its lamps, from ewb (bernlamps.py), on the
city's ground (tiles/made/ground, so build that first): tiles/made/furniture/, one file a square of 1 km in the buildings' format
(pack.py), each part of a thing with EGID 0 and its colour on all its faces; and
tiles/made/lamps.bin, the street lamps, which the viewer draws itself (viewer/lamps.js), so that they
glow at night.

    nix develop -c python3 source/streetfurniture.py

Benches, bins, post boxes, fire hydrants,
recycling points, bike stands and picnic tables (nodes), as plain shapes of usual sizes turned to the nearest
road, and moved out of a photo scan's foot (tiles/sculptures, a statue's stair wall, say) to CLEAR in front of it,
as the scan measured the wall and the map's point is rough; traffic signals, moved from the road, where OpenStreetMap has them, to the nearest edge of a
sidewalk or island (the cadastral survey's) within SIGNAL_REACH, one at each corner; and the street
lamps, on a bridge's deck where there is one, facing the street or path they stand at. ewb doesn't say how high they
are: LAMP_HEIGHT, or HUNG_HEIGHT on a wire. The sizes are a likeness, not measured,
and the same everywhere in the city. Toboggan runs and towers come from attractions.py. Fences, walls and hedges are not drawn (yet).

tiles/made/lamps.bin: b'CLMP', uint32 version, uint32 count; then for each lamp east and north from
ORIGIN, the height of its foot and the lamp's height, in cm, the direction square to its street, towards
it, in hundredths of a degree from east to north (-1 without a street within LAMP_STREET), how far
the street's middle is that way, in cm, and for a lamp on a wire how far the wire goes that way and the
other, in cm, negative to a mast and positive to a wall; 0 and 0 for a lamp on its own pole; and its share of a
lamp's usual light, in hundredths (all int32)."""
import hashlib, math, struct, sys
import xml.etree.ElementTree as ET
from collections import defaultdict

import numpy as np
import shapely
import shapely.ops

import attractions
import bernlamps
from city_ground import ORIGIN, Ground
from pack import pack
import osm
from transit import Decks
from survey import SOURCE as SURVEY, objects as survey_objects
from swissdata import MADE, to_lv95, write_index
from sculpture_file import read_ground as scanned_ground

MAGIC, VERSION = b'CLMP', 3
LAMP_HEIGHT = 6.0    # m: what ewb names for its lamps in side streets
HUNG_HEIGHT = 7.0    # m, a guess: over the trams' wires
DECK = 60.0          # m from the ground up to a bridge's deck, at most
LAMP_STREET = 15     # m from a lamp to the middle of the street it lights, at most; else of a path
SIGNAL_REACH = 15    # m from where OpenStreetMap has a signal to the sidewalk's edge it stands on
SIGNAL_APART = 4     # m: one signal at a corner
STEP = 0.5           # m: a corner this far off the ground at the middle is over a wall or an edge
SINK = 0.2           # m a thing reaches into the ground, so that none stands in the air on a slope
CLEAR = 0.5          # m from a scan's foot to a thing's middle: half a bench's depth, with its back
ROADS = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
         'living_street', 'service', 'primary_link', 'secondary_link', 'tertiary_link'}
# what a lamp lights where no road is near
PATHS = {'footway', 'path', 'cycleway', 'steps', 'track'}
# colours, sRGB
METAL, DARK, WOOD = (138, 141, 143), (62, 66, 70), (156, 123, 91)
YELLOW, RED, BIN = (242, 194, 0), (184, 72, 58), (93, 106, 95)
FILTER = ['n/highway=street_lamp,traffic_signals', 'n/crossing=traffic_signals',
          'n/amenity=bench,waste_basket,post_box,recycling,bicycle_parking', 'n/emergency=fire_hydrant',
          'n/leisure=picnic_table', 'w/highway=' + ','.join(sorted(ROADS | PATHS | {'pedestrian'})), *attractions.FILTER]
SOURCES = {
    'OpenStreetMap (street furniture)': {'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    'Cadastral survey, land cover (the sidewalks, for the signals)': SURVEY,
}
LAMP_SOURCES = {
    'Energie Wasser Bern (street lamps)': bernlamps.SOURCE,
    'OpenStreetMap (street lamps ewb has not, and the streets)': SOURCES['OpenStreetMap (street furniture)'],
    'Cadastral survey, land cover (what holds a lamp)': SURVEY,
    'heights': 'the city\'s ground and bridges (tiles/made/ground, tiles/made/structures)',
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

    def standing(self, ring, base, top, colour):
        """A prism on the ring (counter-clockwise from above) from `base` to `top` m above the
        ground under each corner (but where that is a STEP away, as beside a wall, under the thing's
        middle), reaching SINK into it where it stands on it."""
        g = [self.middle if abs(h - self.middle) > STEP else h for h in self.ground.heights(np.array(ring))]
        low = [h + base - (SINK if base == 0 else 0) for h in g]
        high = [h + top for h in g]
        n = len(ring)
        surfaces = [('RoofSurface', [(*ring[k], low[k]), (*ring[(k + 1) % n], low[(k + 1) % n]),
                                     (*ring[(k + 1) % n], high[(k + 1) % n]), (*ring[k], high[k])]) for k in range(n)]
        surfaces.append(('RoofSurface', [(*p, h) for p, h in zip(ring, high)]))
        self.parts.append((surfaces, colour))

    def box(self, e, n, along, length, width, base, top, colour):
        """A box `length` along the direction `along` (radians from east)."""
        c, s = math.cos(along), math.sin(along)
        ring = [(e + c * dl - s * dw, n + s * dl + c * dw) for dl, dw in
                ((-length / 2, -width / 2), (length / 2, -width / 2), (length / 2, width / 2), (-length / 2, width / 2))]
        self.standing(ring, base, top, colour)

    def post(self, e, n, r, base, top, colour, sides=8):
        self.standing([(e + r * math.cos(k * 2 * math.pi / sides), n + r * math.sin(k * 2 * math.pi / sides))
                       for k in range(sides)], base, top, colour)


def thing(T, kind, e, n, a):
    """One thing at (e, n), turned to `a` (radians from east, along the nearest road)."""
    if kind == 'bench':
        T.box(e, n, a, 1.8, 0.45, 0.42, 0.47, WOOD)
        c, s = math.cos(a + math.pi / 2), math.sin(a + math.pi / 2)
        T.box(e - c * 0.22, n - s * 0.22, a, 1.8, 0.05, 0.5, 0.85, WOOD)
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
        c, s = math.cos(a), math.sin(a)
        for k in range(-2, 3):
            T.box(e + c * k * 0.8, n + s * k * 0.8, a + math.pi / 2, 0.7, 0.05, 0, 0.75, METAL)
    elif kind == 'traffic_signals':
        T.post(e, n, 0.06, 0, 3.0, DARK, 6)
        T.box(e, n, a, 0.3, 0.25, 2.1, 3.0, DARK)


def clear_of(feet, e, n):
    """(e, n), or the point CLEAR outside the feet (one shapely geometry) nearest it, if it is closer."""
    if feet.is_empty or feet.distance(shapely.Point(e, n)) >= CLEAR:
        return e, n
    room = shapely.boundary(shapely.buffer(feet, CLEAR, quad_segs=4))
    q = shapely.ops.nearest_points(room, shapely.Point(e, n))[0]
    return q.x, q.y


def placed(T, kind, e, n, a):
    """Adds a thing as thing() does, and whether it did: not where a corner of it is off the ground."""
    before = len(T.parts)
    T.middle = T.ground.heights(np.array([(e, n)]))[0]
    thing(T, kind, e, n, a)
    if all(math.isfinite(z) for surfaces, _ in T.parts[before:] for _, ring in surfaces for _, _, z in ring):
        return True
    del T.parts[before:]
    return False


def kind_of(tags):
    if tags.get('amenity') in ('bench', 'waste_basket', 'post_box', 'recycling', 'bicycle_parking'):
        return tags['amenity']
    if tags.get('leisure') == 'picnic_table':
        return 'picnic_table'
    if tags.get('emergency') == 'fire_hydrant':
        return 'fire_hydrant'
    if tags.get('highway') == 'traffic_signals' or tags.get('crossing') == 'traffic_signals':
        return 'traffic_signals'
    return None


def signal_places(signals, square):
    """The signals of a square at the nearest sidewalk or island edge within SIGNAL_REACH, one at
    a corner (SIGNAL_APART)."""
    e, n = square
    box = (e * 1000 - SIGNAL_REACH, n * 1000 - SIGNAL_REACH, e * 1000 + 1000 + SIGNAL_REACH, n * 1000 + 1000 + SIGNAL_REACH)
    edges = [shapely.LinearRing(rings[0]) for kind, rings in survey_objects(box, 'LCSF')
             if kind in ('Trottoir', 'Verkehrsinsel') and len(rings[0]) >= 4]
    if not edges:
        return []
    tree, placed = shapely.STRtree(edges), []
    for p in signals:
        point = shapely.Point(p)
        i = tree.nearest(point)
        if edges[i].distance(point) > SIGNAL_REACH:
            continue
        at = shapely.get_coordinates(shapely.shortest_line(point, edges[i]))[1]
        if all(math.dist(at, q) > SIGNAL_APART for q in placed):
            placed.append(tuple(at))
    return placed


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    ground = Ground(MADE / 'ground')
    if not ground.squares:
        sys.exit('no ground in tiles/made/ground: make it first (docs/updating-data.md)')
    nodes, ways = read_osm(osm.only('furniture', *FILTER))

    # the roads' segments, for the direction a thing is turned to
    def segments_of(kinds, bridge=False):
        lines = []
        for tags, ids in ways:
            if tags.get('highway') in kinds and (not bridge or tags.get('bridge', 'no') != 'no'):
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

    lit = [(shapely.STRtree(lines), lines) for lines in (segments_of(ROADS | {'pedestrian'}), segments_of(PATHS))]
    bridges = {line.wkb for line in segments_of(ROADS | PATHS | {'pedestrian'}, bridge=True)}

    def facing(e, n):
        """The direction square to the street a lamp lights, towards it, a unit vector or None without one, how far
        the street's middle is, and whether it is on a bridge."""
        for tree, lines in lit:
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
                return (de, dn), off, line.wkb in bridges
        return None, 0, False

    _, feet = scanned_ground((-math.inf, -math.inf, math.inf, math.inf))
    things, signals, lamps, cleared = defaultdict(list), defaultdict(list), [], 0
    for e, n, tags in nodes.values():
        square = (math.floor(e / 1000), math.floor(n / 1000))
        if square not in ground.squares:
            continue
        if tags.get('highway') == 'street_lamp':
            try:
                height = float(tags['height'])
            except (KeyError, ValueError):
                height = LAMP_HEIGHT
            lamps.append((e, n, height))
        kind = kind_of(tags)
        if kind == 'traffic_signals':
            signals[square].append((e, n))
        elif kind:
            if (e, n) != (moved := clear_of(feet, e, n)):
                cleared += 1
            things[square].append((kind, *moved))
    print(f'{sum(map(len, things.values()))} things, '
          f'{sum(map(len, signals.values()))} signals, {cleared} moved out of a scan\'s foot', file=sys.stderr)

    decks = Decks(MADE / 'structures')
    sights = defaultdict(list)
    for kind, (e, n), parts in attractions.attractions(nodes, ways, ground, decks):
        if parts:
            sights[math.floor(e / 1000), math.floor(n / 1000)].append((kind, parts))

    folder = MADE / 'furniture'
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob('*.bin'):
        old.unlink()
    done, off = {}, 0
    for square in sorted(set(things) | set(signals) | set(sights)):
        T = Things(ground)
        counts = defaultdict(int)
        for kind, e, n in sorted(things[square]):
            if placed(T, kind, e, n, angle(e, n)):
                counts[kind] += 1
            else:
                off += 1
        for e, n in signal_places(sorted(signals[square]), square):
            # a signal placed beyond its square stays in the square OpenStreetMap has it in
            if placed(T, 'traffic_signals', e, n, angle(e, n)):
                counts['traffic_signals'] += 1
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
    if off:
        print(f'{off} things and signals left out where the ground has no height', file=sys.stderr)
    write_index('furniture', done, {'sources': SOURCES}, replace=True)

    lights = bernlamps.lights()
    lights = lights[[ground.inside(e, n) for e, n in lights]]
    lamps = [(e, n, h, None) for e, n, h in bernlamps.missing(lamps, lights)]
    print(f'{len(lamps)} lamps that only OpenStreetMap has', file=sys.stderr)
    streets = bernlamps.Streets(list(survey_objects((*(lights.min(0) - 100), *(lights.max(0) + 100)), 'LCSF')))
    lamps += [(e, n, HUNG_HEIGHT if wire else LAMP_HEIGHT, wire)
              for e, n, wire in bernlamps.places(lights, streets, lambda e, n: facing(e, n)[0])]
    at = np.array([lamp[:2] for lamp in lamps])
    rows, over = [], 0
    for (e, n, height, wire), z, share in zip(lamps, ground.heights(at), bernlamps.shares(at)):
        if not math.isfinite(z):
            continue
        way, off, bridge = facing(e, n)
        # up to the deck only from a street on it: other lamps stand under the bridge
        deck = decks.height(e, n, z, DECK if bridge else STEP)
        if math.isfinite(deck):
            over += bridge
            z = max(z, deck)
        ahead = behind = 0
        if wire:
            if wire[0] != way:   # it doesn't go square to the street
                way, off = wire[0], 0
            ahead, behind = (-m if mast else m for m, mast in wire[1:])
        angle = round(math.degrees(math.atan2(way[1], way[0])) * 100) % 36000 if way else -1
        cm = [round(v * 100) for v in (e - ORIGIN[0], n - ORIGIN[1], z, height, off, ahead, behind, share)]
        rows.append([*cm[:4], angle, *cm[4:]])
    if len(rows) < len(lamps):
        print(f'{len(lamps) - len(rows)} lamps left out where the ground has no height', file=sys.stderr)
    rows = np.array(rows, '<i4')
    print(f'{(rows[:, 4] < 0).sum()} lamps without a street or path within {LAMP_STREET} m, {over} on a bridge', file=sys.stderr)
    data = MAGIC + struct.pack('<II', VERSION, len(rows)) + rows.tobytes()
    (MADE / 'lamps.bin').write_bytes(data)
    write_index('lamps', {'all': {'lamps': len(rows), 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}},
                {'sources': LAMP_SOURCES}, replace=True)
    print(f'tiles/made/lamps.bin: {len(rows)} lamps, {len(data) // 1024} KB', file=sys.stderr)


if __name__ == '__main__':
    main()
