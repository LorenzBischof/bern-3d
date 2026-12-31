"""The power lines' towers and poles and how their wires hang, the radio masts, the floodlights' masts and the railways' signals and
buffer stops, into tiles/masts.json, for source/masts.py to draw.

    nix develop -c python3 source/swissmasts.py

What there is, by the best source for each kind:
- Power lines: OpenStreetMap, with every tower and pole and how they are joined. swissTLM3D has only the high-voltage lines, the
  survey some of their towers.
- Radio masts: swissTLM3D's antennas. Their height is their top's, within some 0.3 m of what the laser scan has, on a roof as
  well as on the ground. OpenStreetMap's within SAME of one are the same mast; the others come from there. The survey's masts
  that neither has are gone: of eighteen, the scan has two.
- Floodlights: OpenStreetMap (tower:type=lighting).
- Railway signals and buffer stops: OpenStreetMap, no other source has them. It has them on the track: a signal is put SIGNAL_OFF to its left as
  the train comes, where Swiss railways have them, unless it says right.

Where and how high is measured in the laser scan (its unclassified points, bernsignals.scanned()), which sees towers, their arms
and also the wires: a tower's middle, its top, its arms with how far they reach to either side, how wide it is; and how far the
wires between two towers sag. What the scan doesn't show has masts.py's usual size.

A row for each: `kind` ('tower', 'pole', 'radio', 'light', 'signal', 'buffer', or 'line'), its place `at` in LV95 m, its `top` in m above the sea (if known),
`along` (a tower's or a pole's: the direction of its line, a light's: where it shines; a signal's or a buffer stop's: where the train goes; degrees from east to north), a tower's `arms` ([m above
the sea, m to the left, m to the right], the highest first) and `width` (m, near its foot); for a radio mast `roof` where
OpenStreetMap has it on one, and `plain` where it has none of the mobile phones' panels; `bridge` for what stands
on one. A 'line' has the numbers of its towers or poles in the file (`through`) and the wires' sag (m) in the middle
of each stretch (`sags`), null where it wasn't measured."""
import json, math, sys
from collections import Counter

import numpy as np
import shapely
from scipy.spatial import cKDTree

import osm
from bernsignals import linked, scanned
from city_ground import Ground
from streetfurniture import read_osm
from swissdata import MADE, TILES, check_made, write_index
from swissstairs import RELEASE, fetch

FILE = TILES / 'masts.json'
RAILWAYS = ('rail', 'narrow_gauge', 'light_rail')
LAYER = 'TLM_BAUTEN/swissTLM3D_TLM_VERSORGUNGSBAUTE_PKT.shp'
FILTER = ['w/power=line,minor_line', 'n/power=tower,pole,portal', 'n/man_made=mast,antenna,communications_tower', 'w/leisure=pitch',
          'n/railway=signal,buffer_stop', 'w/railway=' + ','.join(RAILWAYS)]
SOURCES = {
    f'swissTLM3D {RELEASE}, Bauten (Antennen)': {
        'url': 'https://www.swisstopo.admin.ch/en/landscape-model-swisstlm3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'OpenStreetMap (power lines, masts)': {'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    'swissSURFACE3D (places, heights and shapes)': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'}}
YARD = ('busbar', 'bay')     # line=*: a substation's own
SAME = 20.0          # m between OpenStreetMap's radio mast and swissTLM3D's
TOGETHER = 3.0       # m between two points of OpenStreetMap that are one mast
REACH = 10.0         # m round a mast that is looked at
TOWER = 15.0         # m: the scan's points this high show a tower
SHAFT = 1.6          # m along the line from a tower's middle that its points may be: further off they are the wires'
BIN = 0.5            # m of height in which a tower's points are taken together
ARM = 1.6            # m from the middle: what reaches further is an arm
ARM_POINTS = 4
ARMS_APART = 2.6     # m of height between two arms, and from one with two sides to one with one: nearer, that is a wire's loop
ONE_SIDED = 4.5
ARM_UP = 0.45        # of a tower's height that its arms are over its foot at least
LANE = 0.8           # m to the side of a wire's line that its points may be
SAG = 2.5e-4, 1.0    # of a stretch's length squared (1/m), and m more, that its wires sag at most
CLEAR = 9.0          # m over the ground: what is lower isn't a high-voltage wire but a street lamp, a tree or a railway's wire
SPREAD = 7, 5        # equal parts of a stretch's middle, and in how many of them a wire's points are at least
SAG_POINTS = 10
WITHIN = 0.4         # m from a wire to its points
SLIM = 1.0           # m from its middle to a mast's points
SIGNAL_OFF = 2.2     # m from the middle of the track (a guess: a mast has to be 1.9 m or more from it)
FLOOD = 60.0         # m from a floodlight to the pitch it shines on


class Scan:
    """The scan's unclassified points of the city, a square at a time."""

    def __init__(self, ground):
        self.ground, self.kept = ground, {}

    def near(self, e, n, reach):
        """The points (east, north, m above the sea) in the box `reach` round (e, n)."""
        found = [np.zeros((0, 3))]
        for square in sorted({(math.floor((e + a) / 1000), math.floor((n + b) / 1000)) for a in (-reach, reach) for b in (-reach, reach)}):
            if square not in self.ground.squares:
                continue
            if square not in self.kept:
                if len(self.kept) > 8:
                    self.kept.pop(next(iter(self.kept)))
                points = scanned(square)
                self.kept[square] = points[np.argsort(points[:, 0])]
            points = self.kept[square]
            points = points[slice(*np.searchsorted(points[:, 0], (e - reach, e + reach)))]
            found.append(points[abs(points[:, 1] - n) <= reach])
        return np.concatenate(found)


def frame(points, at, along):
    """Points as (m along the direction, m to its left, height)."""
    c, s = math.cos(along), math.sin(along)
    d = points[:, :2] - at
    return np.column_stack([d @ (c, s), d @ (-s, c), points[:, 2]])


def tower(points, at, along, foot):
    """What the scan's points tell of a tower that is mapped `at`: its middle, its top, its arms and its width, or None."""
    p = frame(points, at, along)
    p = p[(p[:, 2] > foot + 2) & (np.hypot(p[:, 0], p[:, 1]) < REACH)]
    body = p[(np.hypot(p[:, 0], p[:, 1]) < 4)]
    if len(body) < 8 or body[:, 2].max() < foot + TOWER:
        return None
    # its middle: of its points in the upper half, all but the wires', which are few near it
    upper = body[body[:, 2] > (foot + body[:, 2].max()) / 2]
    s, o = np.median(upper[:, :2], 0)
    for _ in range(3):   # the shaft's, as an arm to one side would pull it there
        close = upper[(abs(upper[:, 0] - s) < SHAFT) & (abs(upper[:, 1] - o) < ARM)]
        if len(close) >= 5:
            s, o = (close[:, :2].min(0) + close[:, :2].max(0)) / 2 if len(close) < 12 else (np.percentile(close[:, :2], 10, 0) + np.percentile(close[:, :2], 90, 0)) / 2
    p[:, :2] -= (s, o)
    p = p[abs(p[:, 0]) < SHAFT + 1.4]
    top = float(p[abs(p[:, 1]) < ARM, 2].max(initial=-math.inf))
    if top < foot + TOWER:
        return None
    far = p[(abs(p[:, 0]) < SHAFT) & (abs(p[:, 1]) > ARM) & (p[:, 2] > foot + ARM_UP * (top - foot))]
    # the heights at which most points are out on an arm, the fullest first
    arms, left = [], far
    while len(left) >= ARM_POINTS:
        order = np.sort(left[:, 2])
        counts = np.searchsorted(order, order + BIN, 'right') - np.arange(len(order))
        k = int(counts.argmax())
        if counts[k] < ARM_POINTS:
            break
        z = float(np.median(order[k:k + counts[k]]))
        level = left[abs(left[:, 2] - z) < BIN]
        reach = [float(np.percentile(side, 95)) if len(side) > 1 else 0.0 for side in (level[level[:, 1] > 0, 1], -level[level[:, 1] < 0, 1])]
        if max(reach) > ARM + 0.4 and all(abs(z - other[0]) >= ARMS_APART for other in arms):
            arms.append([z, *reach])
        left = left[abs(left[:, 2] - z) >= BIN]
    both = [z for z, *reach in arms if min(reach) > ARM]
    arms = [arm for arm in arms if min(arm[1:]) > ARM or all(abs(arm[0] - z) > ONE_SIDED for z in both)]
    low = p[(p[:, 2] < foot + 0.35 * (top - foot)) & (abs(p[:, 1]) < 5)]
    width = float(np.percentile(abs(low[:, :2]).max(1), 90) * 2) if len(low) >= 8 else None
    c, sn = math.cos(along), math.sin(along)
    return {'at': (at[0] + c * s - sn * o, at[1] + sn * s + c * o), 'top': top, 'arms': sorted(arms, reverse=True), 'width': width}


def slim(points, at, foot, least, within=2.5):
    """The middle and the top of the mast nearest to a place, of the scan's points: a group of them that is narrow and reaches `least` m over
    its `foot`; or None."""
    p = points[(points[:, 2] > foot + 1.5) & (np.hypot(*(points[:, :2] - at).T) < within + SLIM)]
    if len(p) < 3:
        return None
    label, best = linked(p * (1, 1, 0.25), 0.9), None   # 3.6 m from one of a thin mast's points up to the next
    for k in np.unique(label):
        group = p[label == k]
        middle = np.median(group[:, :2], 0)
        close = group[np.hypot(*(group[:, :2] - middle).T) < SLIM]
        far = math.dist(middle, at)
        if len(close) >= 3 and far < within and len(close) > 0.6 * len(group) and close[:, 2].max() > foot + least and (best is None or far < best[0]):
            best = far, middle, float(close[:, 2].max())
    return best and best[1:]


def sag(points, ends):
    """How far the wires between two towers hang under the straight line between their `ends` ([(from, to)], points east, north,
    height), in the middle, or None where the scan has too few points of them. It is the one with which most points lie on one of the
    wires, all hanging as far: one wire's points alone could as well be those of the wire over it, hanging lower."""
    if not ends:
        return None
    length = math.dist(ends[0][0][:2], ends[0][1][:2])
    tried = np.arange(0, SAG[0] * length ** 2 + SAG[1], 0.1)
    on, part = np.zeros((len(points), len(tried)), bool), np.zeros(len(points))
    for p, q in ends:
        way = q - p
        c, s = way[:2] / math.hypot(*way[:2])
        d = points[:, :2] - p[:2]
        t, off = d @ (c, s) / math.hypot(*way[:2]), abs(d @ (-s, c))
        near = (t > 0.15) & (t < 0.85) & (off < LANE)
        under = p[2] + t[near] * way[2] - points[near, 2]
        part[near] = (t[near] - 0.15) / 0.7 * SPREAD[0]
        on[near] |= abs(under[:, None] - 4 * t[near, None] * (1 - t[near, None]) * tried) < WITHIN
    # not where a few things stand under the wires
    spread = sum(on[part.astype(int) == k].any(0) for k in range(SPREAD[0]))
    count = np.where(spread >= SPREAD[1], on.sum(0), 0)
    # the middle of those that are as good as the best
    return float(np.median(tried[count == count.max()])) if count.max(initial=0) >= SAG_POINTS else None


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    check_made('ground')
    ground = Ground(MADE / 'ground')
    scan = Scan(ground)
    nodes, ways = read_osm(osm.only('masts', *FILTER))
    foot_of = lambda e, n: float(ground.heights(np.array([(e, n)]))[0])
    rows, count = [], Counter()

    # the lines, each with a stretch beyond the city's squares at its ends, and each tower's direction
    lines = [(tags['power'], [i for i in ids if i in nodes]) for tags, ids in ways
             if tags.get('power') in ('line', 'minor_line') and tags.get('line') not in YARD and tags.get('location') != 'underground']
    ways_at = {}
    for power, ids in lines:
        for a, b in zip(ids, ids[1:]):
            d = np.subtract(nodes[b][:2], nodes[a][:2])
            for i in (a, b):
                ways_at.setdefault(i, []).append(d / max(np.hypot(*d), 1e-6))
    number = {}

    def stand(i, power):
        """The number of the row of a tower or a pole, None for one that isn't in the city's squares or none at all."""
        if i in number:
            return number[i]
        e, n, tags = nodes[i]
        number[i] = None
        if not ground.inside(e, n):
            return None
        kind = {'tower': 'tower', 'portal': 'tower', 'pole': 'pole'}.get(tags.get('power'))
        # the lines' directions there without their sense, halfway between them: square to its arms
        twice = sum(complex(*d) ** 2 for d in ways_at[i])
        along = (math.atan2(twice.imag, twice.real) / 2 if abs(twice) > 1e-6 else math.atan2(*ways_at[i][0][::-1])) % math.pi
        foot, points = foot_of(e, n), scan.near(e, n, REACH + 2)
        row = {'at': (e, n), 'along': math.degrees(along)}
        found = tower(points, np.array([e, n]), along, foot) if power == 'line' else None
        if found:
            kind = 'tower'
            row |= found
        elif kind == 'pole' and (thin := slim(points, (e, n), foot, 5, 2.0)) and thin[1] < foot + 16:
            row |= {'at': thin[0], 'top': thin[1]}
        if kind is None:
            return None
        count[kind, 'scan' if 'top' in row else 'map'] += 1
        number[i] = len(rows)
        rows.append({'kind': kind, **row})
        return number[i]

    stretches = []
    for power, ids in lines:
        part = []
        for i in [*ids, None]:
            k = stand(i, power) if i else None
            if k is None:
                if len(part) > 1:
                    stretches.append((power, part))
                part = []
            else:
                part.append(k)

    for power, part in stretches:
        sags = []
        for a, b in zip(part, part[1:]):
            a, b = rows[a], rows[b]
            hang = None
            if a.get('arms') and b.get('arms'):
                span = scan_along(scan, a['at'], b['at'])
                turned = math.cos(math.radians(a['along'] - b['along'])) < 0   # one's left is the other's right
                ends = []
                for left, right in zip(a['arms'], b['arms']):
                    for side in (1, 2):
                        other = 3 - side if turned else side
                        if left[side] > ARM and right[other] > ARM:
                            ends.append((tip(a, left, side), tip(b, right, other)))
                hang = sag(span, ends)
            sags.append(hang)
            if power == 'line':
                count['stretch', 'measured' if hang else 'not measured'] += 1
        rows.append({'kind': 'line', 'through': part, 'sags': sags})

    # the radio masts
    antennas = [tuple(p) for f in fetch(LAYER, box_of(ground)) for p in [f['geometry']['coordinates']] if ground.inside(p[0], p[1])]
    there = cKDTree(np.array([a[:2] for a in antennas]))
    taken = []
    # OpenStreetMap's antennas that aren't said to be for mobile phones: masts that are antennas themselves
    is_plain = lambda tags: tags.get('man_made') == 'antenna' and 'communication:mobile_phone' not in tags
    plain = [(e, n) for e, n, tags in nodes.values() if is_plain(tags)]
    for e, n, top in antennas:
        rows.append({'kind': 'radio', 'at': (e, n), 'top': top, 'plain': any(math.dist((e, n), p) < 5 for p in plain) or None})
        count['radio', 'swissTLM3D'] += 1
    pitches = [shapely.Polygon(shape) for tags, ids in ways if tags.get('leisure') == 'pitch'
               for shape in [[nodes[i][:2] for i in ids if i in nodes]] if len(shape) > 3]
    fields = shapely.STRtree(pitches)
    for i, (e, n, tags) in sorted(nodes.items()):
        if tags.get('man_made') not in ('mast', 'antenna', 'communications_tower') or not ground.inside(e, n):
            continue
        light = tags.get('tower:type') == 'lighting'
        # a mast that isn't said to be for either can be anything, such as what holds a water slide
        radio = tags['man_made'] != 'mast' or tags.get('tower:type') == 'communication' or any(k.startswith('communication:') for k in tags)
        if not light and (not radio or there.query((e, n))[0] < SAME):
            continue
        if any(math.dist((e, n), other) < TOGETHER for other in taken):
            continue
        taken.append((e, n))
        roof = not light and (tags.get('location') == 'roof' or tags.get('layer', '0') not in ('0', ''))
        thin = None if roof else slim(scan.near(e, n, 6), (e, n), foot_of(e, n), 6)
        row = {'kind': 'light' if light else 'radio', 'at': thin[0] if thin else (e, n)}
        if thin:
            row['top'] = thin[1]
        if roof:
            row['roof'] = True
        if not light and is_plain(tags):
            row['plain'] = True
        if light:
            at = shapely.Point(e, n)
            near = fields.query_nearest(at, max_distance=FLOOD, all_matches=False)
            if len(near):
                # straight over the field from its edge, turned in towards its middle from a corner
                middle = shapely.get_coordinates(pitches[near[0]].centroid)[0]
                foot = shapely.get_coordinates(shapely.shortest_line(at, pitches[near[0]]))[1]
                way = (middle + foot) / 2 - (e, n)
                row['along'] = math.degrees(math.atan2(way[1], way[0])) % 360
        count[row['kind'], 'scan' if thin else 'map'] += 1
        rows.append(row)

    rows += (found := list(railway(nodes, ways, ground)))
    count.update((row['kind'], 'map') for row in found)

    data = ',\n'.join(' ' + json.dumps(short(row), separators=(',', ':')) for row in rows)
    FILE.write_text(f'[\n{data}\n]\n')
    print({f'{kind}, {by}': n for (kind, by), n in sorted(count.items())}, file=sys.stderr)
    write_index('mast-places', {}, {'sources': SOURCES, 'file': FILE.name, 'about': 'power lines, radio masts, floodlights, railway signals and buffer stops: source/swissmasts.py says what a row has'}, replace=True)


def railway(nodes, ways, ground):
    """The rows of the signals and buffer stops, but for those in a tunnel."""
    for tags, ids in ways:
        if tags.get('railway') not in RAILWAYS or tags.get('tunnel', 'no') != 'no' or tags.get('covered', 'no') != 'no':
            continue
        ids = [i for i in ids if i in nodes]
        for k, i in enumerate(ids):
            e, n, about = nodes[i]
            kind = {'signal': 'signal', 'buffer_stop': 'buffer'}.get(about.get('railway'))
            # a signal where one way goes on into the next has its direction from the way it is the first of
            if not kind or len(ids) < 2 or not ground.inside(e, n) or about.get('level', '0').startswith('-') or kind == 'signal' and k == len(ids) - 1:
                continue
            a, b = (ids[k - 1], i) if k == len(ids) - 1 else (i, ids[k + 1])
            way = np.subtract(nodes[b][:2], nodes[a][:2])
            if kind == 'buffer' and k == 0 or about.get('railway:signal:direction') == 'backward':
                way = -way
            if kind == 'signal':
                left = np.array([-way[1], way[0]]) / np.hypot(*way) * SIGNAL_OFF
                e, n = (e, n) + left * (-1 if about.get('railway:signal:position') == 'right' else 1)
            yield {'kind': kind, 'at': (e, n), 'along': math.degrees(math.atan2(way[1], way[0])) % 360,
                   'bridge': tags.get('bridge', 'no') != 'no' or None}


def box_of(ground):
    corners = np.array(list(ground.squares)) * 1000
    return (*corners.min(0).tolist(), *(corners.max(0) + 1000).tolist())


def tip(row, arm, side):
    """The end of a tower's arm on its left (side 1) or its right (2): east, north and height."""
    a, off = math.radians(row['along']), arm[side] * (1 if side == 1 else -1)
    return np.array([row['at'][0] - math.sin(a) * off, row['at'][1] + math.cos(a) * off, arm[0]])


def scan_along(scan, a, b):
    """The scan's points round a stretch that are CLEAR of the ground."""
    a, b = np.array(a), np.array(b)
    steps = max(1, math.ceil(math.dist(a, b) / 40))
    found = [scan.near(*(a + (b - a) * (k + 0.5) / steps), 22 + 20 / steps) for k in range(steps)]
    points = np.unique(np.concatenate(found), axis=0)
    return points[points[:, 2] > scan.ground.heights(points[:, :2]) + CLEAR]


def short(value):
    """The row with its numbers to the cm."""
    if isinstance(value, dict):
        return {k: short(v) for k, v in value.items() if v is not None}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [short(v) for v in value]
    return round(float(value), 2) if isinstance(value, (float, np.floating)) else value


if __name__ == '__main__':
    main()
