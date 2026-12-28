"""The zebra crossings of the city, into tiles/crossings/: one file for each square of 1 km with the
stripes of the crossings whose middle is in it (written by `write_square`), and its line in
tiles/index.json. swissground.py paints them onto the ground as a cover of their own, so build them
first.

    nix develop -c python3 source/swisscrossings.py --bfs 351
    nix develop -c python3 source/swisscrossings.py 2600-1200 2601-1201

A crossing belongs to the square its middle (for a point alone, the point) is in; two of
OpenStreetMap's crossings on one painted crossing are found to be one (rule 2) only within a square.

The same rules for every crossing in the city, from the Swiss signal ordinance (SSV art. 77, signal
6.17) and what the aerial photo shows of Bern's crossings:

1. Which: OpenStreetMap's crossings that are marked (`crossing:markings` zebra or yes; without that
   tag, `crossing` uncontrolled, zebra, marked or traffic_signals: crossings with lights are
   striped too here), as a footway across the street or as a point on the road alone. Not the
   unmarked ones, nor other markings.
2. Two of OpenStreetMap's crossings on one painted crossing are one: a stripe that overlaps one
   already placed is left out, and a crossing left with fewer than two stripes. Where two rows
   collide, discard a guessed row if the photo shows bare road over almost every stripe.
3. Yellow stripes 50 cm wide, usually 50 cm apart, so one every metre; some crossings have wider
   gaps, up to one stripe every 1.6 m: the photo's rhythm.
4. The stripes run with the road the crossing crosses, not square to OpenStreetMap's line.
5. All stripes of a crossing are as long, 3 m or more (4 m is the usual; where many cross, longer:
   up to 14 m on a square), and their ends lie on two straight lines through the whole crossing,
   across refuge islands too: on a skewed crossing the stripes are parallelograms, not steps.
6. From kerb to kerb with no gap but at islands: the outermost stripe on either side may reach onto
   the sidewalk, which cuts it. Paint worn away in the photo is no gap. A crossing that is a point
   alone crosses its own road only, as far as the street is nearer that road than any other; on a
   junction of roads in different directions, the one the photo shows it across, else it is left
   out.
7. The aerial photo places the crossing, but never sets its look: OpenStreetMap's line is up to 3 m
   off, so a row of stripes seen in the photo (swisstopo's SWISSIMAGE, 10 cm a pixel) gives where
   the crossing is, its rhythm and its course. The row is the largest set of yellow patches that
   lie a whole number of periods apart on one straight line; patches off that line (another
   crossing's, a lane's marks) are left out of it, and pieces of one stripe (cut by tram rails)
   are one. Past the row's outermost stripe, bare sunlit asphalt in the photo ends the crossing
   before the kerb (where the street opens into a junction or a square).
8. With no row seen: the road's direction, 4 m, and OpenStreetMap's line.

The photo's yellow patches are found in the sun by their colour and in a building's shadow by being
yellower and lighter than the asphalt round them.

OpenStreetMap is read from osm.py's extract;
the streets and sidewalks are the cadastral survey's, as for the ground. Downloads are kept in
~/.cache/bern-3d/downloads."""
import argparse, hashlib, math, os, sys
import xml.etree.ElementTree as ET
from concurrent.futures import ProcessPoolExecutor, as_completed

import numpy as np
import shapely
from scipy import ndimage

from scipy.sparse.csgraph import connected_components

import osm
from survey import SOURCE as SURVEY, objects as survey_objects
from swissdata import TILES, fetch, read_png, squares_asked, to_lv95, union, write_index, write_rows

MARGIN = 40    # m of survey round a square, as the ground's
# painted as zebras where no `crossing:markings` says otherwise
ZEBRA = {'uncontrolled', 'zebra', 'marked', 'traffic_signals'}
ROADS = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
         'living_street', 'service', 'busway', 'motorway_link', 'trunk_link', 'primary_link',
         'secondary_link', 'tertiary_link'}
STRIPE = 0.5              # m: a stripe's width and the gap between two
LENGTH = 4                # m: a stripe's length where none is seen
REACH = 15                # m of a crossing that is a point alone, either side of it
LEVELS = (0.18, 0.24, 0.30, 0.36)   # of yellow (its share of the brightest channel) that is paint
PX = 0.1                  # m a pixel of the photo
PHOTO = ('https://wms.geo.admin.ch/?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=ch.swisstopo.swissimage'
         '&STYLES=&CRS=EPSG:2056&BBOX={},{},{},{}&WIDTH={w}&HEIGHT={h}&FORMAT=image/png')
SOURCES = {
    'OpenStreetMap': {'url': 'https://www.openstreetmap.org/copyright',
                      'licence': '© OpenStreetMap contributors, ODbL'},
    'SWISSIMAGE 10 cm (WMS of geo.admin.ch)': {
        'url': 'https://www.swisstopo.admin.ch/en/orthoimage-swissimage-10',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'Cadastral survey, land cover (amtliche Vermessung)': SURVEY,
}


# ---- OpenStreetMap -------------------------------------------------------------------------------

def read_highways():
    """OpenStreetMap's roads and footways: nodes {id: (east, north)}, the tags of the nodes that
    have any {id: tags}, and ways [(id, tags, [node id, ...])]."""
    nodes, tagged, ways = {}, {}, []
    for _, el in ET.iterparse(osm.only('highways', 'w/highway')):
        if el.tag == 'node':
            i = int(el.get('id'))
            nodes[i] = to_lv95(float(el.get('lat')), float(el.get('lon')))
            if tags := {t.get('k'): t.get('v') for t in el.iter('tag')}:
                tagged[i] = tags
        elif el.tag == 'way':
            ways.append((int(el.get('id')), {t.get('k'): t.get('v') for t in el.iter('tag')},
                         [int(n.get('ref')) for n in el.iter('nd')]))
        if el.tag in ('node', 'way', 'relation'):
            el.clear()
    return nodes, tagged, ways


def marked(tags):
    """Whether a crossing with these tags is painted as a zebra (rule 1); None if they don't say."""
    if 'crossing:markings' in tags:
        return bool({'zebra', 'yes'} & set(tags['crossing:markings'].split(';')))
    if 'crossing' in tags or 'crossing_ref' in tags:
        kinds = set(tags.get('crossing', '').split(';'))
        return 'unmarked' not in kinds and (bool(ZEBRA & kinds) or tags.get('crossing_ref') == 'zebra')
    return None


def crossings(nodes, tagged, ways):
    """The zebra crossings as (name, line of (east, north), [(point, road direction in degrees from
    east mod 180)] where the line meets a road, and for a crossing that is a point alone, the point)."""
    # node: the roads through it, as (their number in road_lines, their direction there)
    road_lines, roads_of = [], {}
    for _, tags, ids in ways:
        if tags.get('highway') not in ROADS or tags.get('tunnel') in ('yes', 'building_passage'):
            continue
        if len(line := [nodes[i] for i in ids if i in nodes]) < 2:
            continue
        for k, i in enumerate(ids):
            a, b = nodes.get(ids[max(k - 1, 0)]), nodes.get(ids[min(k + 1, len(ids) - 1)])
            if i in nodes and a and b:
                roads_of.setdefault(i, []).append((len(road_lines), math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) % 180))
        road_lines.append(shapely.LineString(line))
    road_at = lambda i: [a for _, a in roads_of.get(i, [])]
    out, on_ways = [], set()
    for wid, tags, ids in ways:
        if tags.get('footway') != 'crossing' and tags.get('cycleway') != 'crossing' and not (
                tags.get('highway') in ('footway', 'path', 'cycleway') and 'crossing' in tags):
            continue
        on_ways.update(ids)
        paint = marked(tags)
        if paint is None:   # the way doesn't say: its points on the road do
            paint = any(marked(tagged.get(i, {})) for i in ids)
        line = [nodes[i] for i in ids if i in nodes]
        if paint and len(line) >= 2:
            out.append((f'way/{wid}', line, [(nodes[i], d) for i in ids if i in nodes for d in road_at(i)], None))
    tree = shapely.STRtree(road_lines)
    for i, tags in tagged.items():
        if tags.get('highway') != 'crossing' or i in on_ways or not marked(tags) or not road_at(i):
            continue
        # a point alone: across the road through it, as far as the street is nearer that road than
        # any other (at a junction the next road's street begins there). On a junction of roads in
        # different directions, one candidate for each: the photo decides (build_square)
        directions = []
        for a in road_at(i):
            if not any(same(a, b, 20) for b in directions):
                directions.append(a)
        for a in directions:
            out.append((f'node/{i}', point_line(i, a, nodes, roads_of, road_lines, tree), [(nodes[i], a)], nodes[i]))
    return out


def point_line(i, direction, nodes, roads_of, road_lines, tree):
    """The line of a crossing that is the point `i` alone, across the road in `direction`."""
    d = np.array([-math.sin(math.radians(direction)), math.cos(math.radians(direction))])
    t = np.arange(-REACH, REACH + 0.01, 0.25)
    samples = shapely.points(np.array(nodes[i]) + t[:, None] * d)
    own = {k for k, a in roads_of.get(i, []) if same(a, direction, 20)}
    near = tree.query(shapely.buffer(shapely.Point(nodes[i]), REACH))
    dist = lambda ks: np.min([shapely.distance(samples, road_lines[k]) for k in ks], 0) if ks else np.full(len(t), np.inf)
    mine = dist(sorted(own)) <= dist([k for k in near if k not in own])
    lo = hi = len(t) // 2
    while lo > 0 and mine[lo - 1]:
        lo -= 1
    while hi < len(t) - 1 and mine[hi + 1]:
        hi += 1
    return [tuple(np.array(nodes[i]) + t[lo] * d), tuple(np.array(nodes[i]) + t[hi] * d)]


# ---- the aerial photo ----------------------------------------------------------------------------

class Photo:
    """The aerial photo round a line, with each pixel's paint (yellow) and bare (sunlit asphalt)."""

    def __init__(self, line):
        lo, hi = np.min(line, 0) - 8, np.max(line, 0) + 8
        self.e0, self.n0 = math.floor(lo[0]), math.floor(lo[1])
        w, h = round((math.ceil(hi[0]) - self.e0) / PX), round((math.ceil(hi[1]) - self.n0) / PX)
        path = fetch(PHOTO.format(self.e0, self.n0, self.e0 + w * PX, self.n0 + h * PX, w=w, h=h),
                     f'swissimage-{self.e0}-{self.n0}-{w}x{h}.png')
        W, H, rows = read_png(path)
        img = np.frombuffer(b''.join(bytes(r) for r in rows), np.uint8).reshape(H, W, 3).astype(float)
        self.rgb = img
        r, g, b = img[..., 0], img[..., 1], img[..., 2]
        top, bright, yellow = img.max(-1) + 1, img.mean(-1), (r + g) / 2 - b
        self.hue = (r - g < 0.25 * top) & (g > 0.6 * r) & (top > 40)
        self.yellow = yellow / top
        # in a shadow the paint is a dull olive on a bluish grey
        around = lambda v: ndimage.median_filter(v, 21)
        self.shade = (around(bright) < 70) & (yellow - around(yellow) > 7) & (bright - around(bright) > 5) & (r - g < 15)
        self.paint = self.paint_at(LEVELS[0])
        self.bare = ~self.paint & (bright > 75) & (bright < 200) & (top - img.min(-1) < 30)
        self.top = self.n0 + H * PX

    def paint_at(self, level):
        return (self.hue & (self.yellow > level)) | self.shade

    def pixels(self, points):
        """Rows and columns of LV95 points, those outside the photo left out."""
        x = ((points[:, 0] - self.e0) / PX).astype(int)
        y = ((self.top - points[:, 1]) / PX).astype(int)
        ok = (x >= 0) & (y >= 0) & (x < self.paint.shape[1]) & (y < self.paint.shape[0])
        return y[ok], x[ok]

    def is_bare(self, stripe):
        """Whether the photo shows sunlit asphalt and no paint over a stripe's place."""
        x0, y0, x1, y1 = stripe.bounds
        grid = np.mgrid[x0:x1:PX, y0:y1:PX].reshape(2, -1).T
        inside = grid[shapely.contains_xy(stripe, grid[:, 0], grid[:, 1])]
        ys, xs = self.pixels(inside) if len(inside) else ([], [])
        return len(ys) > 20 and self.paint[ys, xs].mean() < 0.1 and self.bare[ys, xs].mean() > 0.6

    def stripes(self, line):
        """The yellow patches the size of a stripe within 6 m of the line: (middle, direction in
        degrees from east mod 180, length), from 1.4 m long (part of a stripe whose rest is hidden or
        runs into other paint) to 15 m. Found at several levels of yellow, from faint to strong:
        on asphalt warm in the sun the stripes run together at the faint ones, and the fullest patch
        of the shape of a stripe is kept. Pieces of one stripe (cut by a tram's rails, a crack) are
        one: in line with each other, at most 1.5 m apart."""
        found = []
        for level in LEVELS:
            labels, _ = ndimage.label(ndimage.binary_opening(self.paint_at(level), np.ones((2, 2))))
            for k, sl in enumerate(ndimage.find_objects(labels)):
                ys, xs = np.nonzero(labels[sl] == k + 1)
                if not 25 <= len(ys) <= 3000:
                    continue
                P = np.stack([self.e0 + (xs + sl[1].start + 0.5) * PX, self.top - (ys + sl[0].start + 0.5) * PX], 1)
                c, d, length, width = shape(P)
                if 0.5 < length < 15 and 0.25 < width < 0.85 and len(P) * PX * PX > 0.6 * length * width:
                    found.append((P, c, d, length, width))
        pieces = []
        for P, c, d, length, width in sorted(found, key=lambda f: -len(f[0])):
            if not any(abs((c - q[1]) @ axes(q[2])[0]) < q[4] / 2 and abs((c - q[1]) @ axes(q[2])[1]) < q[3] / 2
                       for q in pieces):
                pieces.append((P, c, d, length, width))
        joined = np.zeros((len(pieces), len(pieces)), bool)
        for i in range(len(pieces)):
            for j in range(i):
                # along the longer piece's axis (a short one's own direction tells little)
                (_, c, d, length, _), (_, c2, d2, length2, _) = sorted((pieces[i], pieces[j]), key=lambda p: -p[3])
                u, v = axes(d)
                gap = c2 - c
                joined[i, j] = ((length2 < 1.5 or same(d, d2, 15)) and abs(gap @ u) < 0.3
                                and abs(gap @ v) < (length + length2) / 2 + 1.5)
        groups, label = connected_components(joined, directed=False) if pieces else (0, [])
        near, out = shapely.LineString(line), []
        for g in range(groups):
            P = np.concatenate([p[0] for p, k in zip(pieces, label) if k == g])
            c, d, length, width = shape(P)
            along = P @ axes(d)[1]
            length = max(length, along.max() - along.min())   # across the gaps
            if 1.4 < length < 15 and near.distance(shapely.Point(c)) < 6:
                out.append((c, d, length))
        return out


def shape(P):
    """The middle, direction (degrees from east mod 180), length and width of a patch of pixels."""
    c = P.mean(0)
    val, vec = np.linalg.eigh(np.cov((P - c).T))
    return c, math.degrees(math.atan2(vec[1, 1], vec[0, 1])) % 180, math.sqrt(12 * val[1]), math.sqrt(12 * val[0])


# ---- the rules -----------------------------------------------------------------------------------

def axes(direction):
    """v along the stripes, u across them (along the crossing)."""
    v = np.array([math.cos(math.radians(direction)), math.sin(math.radians(direction))])
    return np.array([v[1], -v[0]]), v


def same(a, b, within=10):
    """Whether two directions (degrees, mod 180) agree."""
    return abs((a - b + 90) % 180 - 90) < within


def mean_direction(directions):
    a = np.radians(directions) * 2
    return math.degrees(math.atan2(np.sin(a).sum(), np.cos(a).sum()) / 2) % 180


def row(patches, part):
    """The row of stripes among the patches (rule 7): the most that lie on one straight line (their
    middles within 40 cm of it, skewed by at most 2.5 m to the side per metre along the crossing),
    a whole number of periods apart (0.9 to 1.6 m: one every metre is the usual) and at most 3.5 m from
    the next (some may be hidden). Of rows as large, the one with the usual period, then the one
    nearest the part of OpenStreetMap's line. At least two, else None. Returns (the row, a point on
    the line through its middles, the line's direction, the period)."""
    if len(patches) < 2:
        return None
    u, v = axes(mean_direction([p[1] for p in patches]))
    middles = np.array([p[0] for p in patches])
    origin = middles.mean(0)
    x, y = (middles - origin) @ u, (middles - origin) @ v
    best, key = None, None
    for i in range(len(patches)):
        for j in range(len(patches)):
            dx = x[j] - x[i]
            if dx < 0.85 or abs(y[j] - y[i]) > 2.5 * dx:
                continue
            b = (y[j] - y[i]) / dx
            for period in {dx / k for k in (1, 2, 3) if 0.9 <= dx / k <= 1.6}:
                on = ((np.abs(y - (y[i] + b * (x - x[i]))) < 0.4)
                      & (np.abs((x - x[i] + period / 2) % period - period / 2) < 0.2))
                members = np.nonzero(on)[0]
                members = members[np.argsort(x[members])]
                # the stretch through i without a gap over 3.5 m
                runs = np.split(members, np.nonzero(np.diff(x[members]) > 3.5)[0] + 1)
                run = next(r for r in runs if i in r)
                if len(run) < 2:
                    continue
                # the period that fits them all
                steps = np.round((x[run] - x[i]) / period)
                period = float(np.polyfit(steps, x[run], 1)[0]) if len(set(steps)) > 1 else period
                score = (len(run), -round(abs(period - 1), 1),
                         -float(np.median([part.distance(shapely.Point(middles[m])) for m in run])))
                if key is None or score > key:
                    slope, at = np.polyfit(x[run], y[run], 1) if len(run) >= 3 else (b, y[i] - b * x[i])
                    course = u + slope * v
                    best, key = ([patches[m] for m in run], origin + at * v, course / np.linalg.norm(course), period), score
    return best


def length_of(stripes):
    """A crossing's stripe length (rule 5): the row's longer stripes (only the sidewalk's edge cuts
    one shorter), to the half metre: the photo's blur adds or takes a few centimetres."""
    seen = float(np.percentile([s[2] for s in stripes], 75))
    return max(round(seen * 2) / 2, 3)


def rectangle(patch):
    """A patch seen in the photo as a stripe-wide rectangle."""
    u, v = axes(patch[1])
    return parallelogram(patch[0], u * STRIPE / 2, v * patch[2] / 2)


def parallelogram(p, side, tip):
    return shapely.Polygon([p - side - tip, p + side - tip, p + side + tip, p - side + tip])


def place(line, roads, room, photo, point):
    """The stripes of a crossing (rules 3 to 8) as polygons, cut to the street (`room`: the
    street, sidewalks and islands taken out), and whether the photo showed a row; None if none is
    placed. A crossing that is a `point` alone crosses only the street there."""
    on_street = shapely.intersection(shapely.LineString(line), room)
    parts = [p for p in shapely.get_parts(shapely.line_merge(on_street)) if p.length >= 1]
    if point is not None:
        parts = [p for p in parts if p.distance(shapely.Point(point)) < 1][:1]
    if not parts:
        return None
    seen = photo.stripes(line)
    sections = []
    for part in parts:
        a, b = np.array(part.coords[0]), np.array(part.coords[-1])
        mid, w = (a + b) / 2, (b - a) / np.linalg.norm(b - a)
        # the road this part crosses: its direction where the crossing's point lies on it (where roads
        # meet there, the one the photo's stripes run with)
        on = sorted((part.distance(shapely.Point(p)), d) for p, d in roads)
        here = [d for dist, d in on if dist < 3 and dist < on[0][0] + 0.5]
        near = [s for s in seen if part.distance(shapely.Point(s[0])) < 4]
        found = None
        for road in here or [None]:
            found = row([s for s in near if road is None or same(s[1], road, 20)], part)
            if found:
                break
        road = road if found or not here else here[0]
        sections.append([part, mid, w, road, found])
    # a part on no road and with nothing seen takes the direction of a part that has a row
    rows = [s[4] for s in sections if s[4]]
    out, placed = [], []
    for section in sections:
        part, mid, w, road, found = section
        if found:
            stripes, through, course, period = found
            # parts of stripes give the rhythm; only near-full stripes (not cut by a car, tree or
            # kerb) give the direction, course and where the crossing lies along the road
            whole = [s for s in stripes if s[2] >= 2]
            length = length_of(whole) if whole else LENGTH
            full = [s for s in whole if s[2] >= 0.8 * length]
            u, v = axes(mean_direction([s[1] for s in (full or whole or stripes)]))
            if full:
                through = np.mean([s[0] for s in full], 0)
            elif whole:
                through = np.mean([s[0] for s in whole], 0)
            # where along the crossing the stripes' middles lie, from its middle, as an angle
            across = 2 * math.pi * ((np.array([s[0] for s in stripes]) - mid) @ u) / period
            phase = math.atan2(np.sin(across).sum(), np.cos(across).sum()) / (2 * math.pi) * period
            if len(full) >= 4:   # the course through unclipped stripes only
                mids = np.array([s[0] for s in full])
                fx = (mids - through) @ u
                if fx.max() - fx.min() >= 2.5:
                    slope = float(np.polyfit(fx, (mids - through) @ v, 1)[0])
                    course = u + slope * v
                    w = course / np.linalg.norm(course)
            if whole:   # through the row (with fewer than four full stripes only shifted: OSM's course)
                cross = lambda p, q: p[0] * q[1] - p[1] * q[0]
                if abs(cross(v, w)) > 1e-6:
                    mid = mid + cross(through - mid, w) / cross(v, w) * v
            full_count = len(full)
        else:
            if road is not None:
                u, v = axes(road)
            elif rows:
                u, v = axes(mean_direction([s[1] for s in max(rows, key=lambda r: len(r[0]))[0]]))
            else:
                u, v = w, np.array([-w[1], w[0]])
            length, phase, period, full_count = LENGTH, 0.0, 2 * STRIPE, 0
        if abs(w @ u) < 0.3:
            continue   # a row along its own stripes: not a crossing
        placed.append((part, mid, w, u, v, length, phase, period, found, full_count))
    if not placed:
        return None
    # rule 5: sections of one straight crossing across refuge islands share both edges, set by the
    # best-seen section; sections across a differently angled road (slip lane, fork) or staggered /
    # bent across an island keep their own band
    seen_in = lambda s: len(s[8][0]) if s[8] else 0
    dir_of = lambda vec: math.degrees(math.atan2(vec[1], vec[0])) % 180
    order = sorted(range(len(placed)), key=lambda i: (placed[i][9], seen_in(placed[i]), placed[i][0].length), reverse=True)
    used, bands = set(), []
    for i in order:
        if i in used:
            continue
        leader = placed[i]
        _, edge_mid, edge_dir, _, edge_v, edge_length, *_ = leader
        edge_normal = np.array([-edge_dir[1], edge_dir[0]])
        edge_vdir = dir_of(edge_v)
        group = [leader]
        used.add(i)
        for j in order:
            if j in used:
                continue
            sec = placed[j]
            _, smid, sw, _, sv, _, _, _, sfound, sfull = sec
            if not same(dir_of(sv), edge_vdir, 15) or abs(sv @ edge_normal) < 0.3:
                continue
            off = abs(float((smid - edge_mid) @ edge_normal))
            ang_w = math.degrees(math.acos(min(abs(float(sw @ edge_dir)), 1.0)))
            if sfound:
                if off >= 1.0 or ang_w >= (15 if sfull >= 4 else 22):
                    continue
            else:
                if off >= 1.5 or ang_w >= 25:
                    continue
            group.append(sec)
            used.add(j)
        bands.append((leader, group))
    for leader, group in bands:
        _, edge_mid, edge_dir, _, edge_v, edge_length, *_ = leader
        edge_normal = np.array([-edge_dir[1], edge_dir[0]])
        half = abs(edge_v @ edge_normal) * edge_length / 2
        for part, mid, w, u, v, _, phase, period, found, _ in group:
            if abs(v @ edge_normal) < 0.3:
                continue   # these marks run across the shared band, not along the road
            mid = mid - ((mid - edge_mid) @ edge_normal) / (v @ edge_normal) * v
            w = edge_dir
            span = shapely.intersection(shapely.LineString([mid - 40 * w, mid + 40 * w]), room)
            pieces = [p for p in shapely.get_parts(span) if p.length > 0]
            if not pieces:
                continue
            piece = min(pieces, key=lambda p: p.distance(part))
            ends = sorted((np.array(piece.coords[k]) - mid) @ u for k in (0, -1))
            # no further than 2 m past OpenStreetMap's line, which ends at the kerbs: across a square
            # the street goes on where the paint doesn't
            mapped = sorted((np.array(part.coords[k]) - mid) @ u for k in (0, -1))
            ends = [max(ends[0], mapped[0] - 2), min(ends[1], mapped[1] + 2)]
            # rule 6: every slot from kerb to kerb. Along u the stripes' middles lie a whole number of
            # periods plus `phase` from the middle; the last either side may reach onto the sidewalk
            first = phase + math.ceil((ends[0] - STRIPE - phase) / period) * period
            side = w * (STRIPE / 2) / (w @ u)
            tip = v * half / abs(v @ edge_normal)
            # another crossing's stripes, seen: patches of another direction than the row's own
            direction = math.degrees(math.atan2(v[1], v[0])) % 180
            others = [rectangle(s) for s in seen if not same(s[1], direction, 20) and not (found and any(s is t for t in found[0]))]
            slots = [parallelogram(mid + s / (w @ u) * w, side, tip) for s in np.arange(first, ends[1] + STRIPE, period)]
            if found:
                # where a row is seen, the crossing ends where the photo shows bare asphalt past its
                # outermost stripe (the street goes on into a junction or a square); within it, paint
                # worn away is no gap
                seen_at = [k for k, slot in enumerate(slots) if any(slot.contains(shapely.Point(s[0])) for s in found[0])]
                if seen_at:
                    lo, hi = min(seen_at), max(seen_at)
                    while lo > 0 and not photo.is_bare(slots[lo - 1]):
                        lo -= 1
                    while hi < len(slots) - 1 and not photo.is_bare(slots[hi + 1]):
                        hi += 1
                    slots = slots[lo:hi + 1]
            for stripe in slots:
                if any(stripe.intersects(o) for o in others):
                    continue
                painted = shapely.intersection(stripe, room)
                if painted.area > 0.1:
                    out.append(painted)
    return (out, any(seen_in(s) for s in placed)) if out else None


# ---- the squares ---------------------------------------------------------------------------------

def street_room(box):
    """The street with sidewalks and islands taken out, in the box."""
    survey = list(survey_objects(box, 'LCSF'))
    return shapely.difference(union([r for k, r in survey if k == 'Strasse_Weg']),
                              union([r for k, r in survey if k in ('Trottoir', 'Verkehrsinsel')]))


def build_square(square, found):
    """The square's crossings: [{osm, photo, stripes: [[outline, holes...] in LV95 m]}]."""
    e, n = square
    room = street_room((e * 1000 - MARGIN, n * 1000 - MARGIN, e * 1000 + 1000 + MARGIN, n * 1000 + 1000 + MARGIN))
    shapely.prepare(room)
    out, placed = [], []
    rows = []
    candidates = {}
    for c in found:
        candidates.setdefault(c[0], []).append(c)
    for name, these in sorted(candidates.items()):
        results = []
        for _, line, roads, point in these:
            local = shapely.intersection(room, shapely.LineString(line).envelope.buffer(25))
            image = Photo(line)
            if result := place(line, roads, local, image, point):
                results.append(result)
        if len(these) > 1:
            # a point on a junction: across the road the photo shows it on, else unknown
            results = sorted([r for r in results if r[1]], key=lambda r: -len(r[0]))
        if not results:
            continue
        stripes, photo = results[0]
        # Only single candidates can reach here without photographic evidence.
        # Check for bare road before deduplication, so that a guessed row
        # cannot suppress one seen in the photo. A lone mapped crossing may
        # postdate the imagery.
        bare = not photo and sum(image.is_bare(g) for g in stripes) >= .9 * len(stripes)
        rows.append((name, stripes, photo, bare))
    rows.sort(key=lambda r: r[3])   # non-bare rows first so bare fallbacks never suppress them
    non_bare_footprints = []
    for name, stripes, photo, bare in rows:
        if bare and non_bare_footprints:
            fp = shapely.union_all(stripes)
            if any(fp.intersects(other) for other in non_bare_footprints):
                continue
        # rule 2: a stripe over one already placed is a second way on the same crossing
        # A refuge island can split a single way into sections that both
        # extend the last few slots onto the same piece of carriageway.
        keep = []
        for stripe in stripes:
            if not any(stripe.intersection(q).area > .2 * stripe.area for q in placed + keep if q.intersects(stripe)):
                keep.append(stripe)
        if len(keep) < 2:
            continue   # what is left beside another crossing's stripes: no crossing of its own
        placed += keep
        if not bare:
            non_bare_footprints.append(shapely.union_all(keep))
        ring = lambda r: [[round(x, 3), round(y, 3)] for x, y in r.coords[:-1]]
        out.append({'osm': name, 'photo': photo, 'stripes': [[ring(p.exterior)] + [ring(h) for h in p.interiors]
                                                             for s in keep for p in shapely.get_parts(s)]})
    return out


def write_square(square, found):
    items = build_square(square, found)
    name = '{}-{}'.format(*square)
    data = write_rows(TILES / 'crossings' / f'{name}.json', items)
    return name, {'crossings': len(items), 'from photo': sum(c['photo'] for c in items),
                  'stripes': sum(len(c['stripes']) for c in items), 'bytes': len(data),
                  'sha256': hashlib.sha256(data).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--jobs', type=int, default=2 * os.cpu_count(), help='squares at once (mostly waiting on the photo)')
    args, chosen, whole = squares_asked(parser)
    every = crossings(*read_highways())
    by_square = {}
    for c in every:
        # a point's candidates (rule 6) all go where the point is, to be decided together
        x, y = c[3] or shapely.LineString(c[1]).interpolate(0.5, normalized=True).coords[0]
        by_square.setdefault((math.floor(x / 1000), math.floor(y / 1000)), []).append(c)
    (TILES / 'crossings').mkdir(parents=True, exist_ok=True)
    if whole:
        for old in (TILES / 'crossings').glob('*.json'):
            if tuple(map(int, old.stem.split('-'))) not in chosen:
                old.unlink()
    done = {}
    with ProcessPoolExecutor(args.jobs) as pool:
        pending = [pool.submit(write_square, s, by_square.get(s, [])) for s in sorted(chosen)]
        for job in as_completed(pending):
            name, entry = job.result()
            done[name] = entry
            print(f'{name}: {entry["crossings"]} crossings, {entry["from photo"]} from the photo', file=sys.stderr)
    write_index('crossings', done, {'sources': SOURCES}, replace=whole)
    total = sum(d['crossings'] for d in done.values())
    print(f'{total} crossings, {sum(d["from photo"] for d in done.values())} placed from the photo', file=sys.stderr)
    # the ground paints the stripes into its triangles, its own square's and those reaching in
    print('now make the ground of these squares again (source/swissground.py) and of those round them '
          'that the changed crossings reach into', file=sys.stderr)


if __name__ == '__main__':
    main()
