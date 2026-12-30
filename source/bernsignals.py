"""The traffic signals of the city, into tiles/signals.json: a line for each mast with where it stands, its arm over
the street, its heads and its request box. signals.py puts them on the ground.

    nix develop -c python3 source/bernsignals.py

OpenStreetMap knows which crossings have lights (nearly all) and where vehicles stop for one, as points on the road,
but not where the masts are. The city's register does (Werkkataster Lichtsignalanlagen), but isn't open. So the city's
manual (Handbuch Lichtsignalanlagen V 2.1, Tiefbau Stadt Bern, 2025; "HB") says where a mast belongs, and the laser
scan where it stands:

1. A crossing with lights (its stripes from tiles/crossings, else OpenStreetMap's line) has a mast at either end, on
   its axis and KERB behind the kerb (HB 11.2), and one on each island it crosses, or two on a deep one (ISLAND_DEEP).
   Each has a head for those who walk towards it (HB 12.3), and a request box where OpenStreetMap has one.
2. Within SNAP of there, the scan's points that are nothing else (class 1), narrow and as high as a head, are the
   mast: its place is theirs, 0.4 m from the manual's (median). Where the scan has
   none (half of them: a mast is thinner than the scan's 20 cm between points) the mast is where the manual says.
3. An arm over the street is a straight, level row of such points ARM_UP over the ground, from beside the carriageway
   out over it, square to a road with a signal: its place, direction, length and height are the scan's. One over an
   island and both its carriageways is two, of the mast on the island. The tram wires' brackets look the same, so over
   a track only one right at a signal is taken; three or more side by side are a building site's. Its head hangs at its
   end (300 mm and with a backing board, HB 12.2), a second one where it reaches over two lanes.
4. A vehicle's signal: the main head on the right (HB 12.2), on the mast that stands there, else on one of its own; a
   repeater over the street where the scan shows an arm; without one, on the main roads, on the island or the mast to
   the left. OpenStreetMap's `traffic_signals:direction` says for which way, else it is the way to the junction. A
   tram's or bus's own signal has one field (five points), one on a cycle path the small head (HB 12.4).
5. A junction's signals (JOINED) share a cycle; a head's `road` is 0 on the street that most of them are on, 1 on
   the one across it, so that the viewer can give them green by turns. What the real program is, isn't known."""
import json, math, sys
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely
from scipy.sparse import coo_array
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

import osm
from city_ground import Ground
from scan import las_points, scan_item
from signals import turn
from streetfurniture import ROADS, read_osm
from survey import SOURCE as SURVEY, objects as survey_objects
from swissdata import CACHE, MADE, TILES, check_made, fetch, write_index, write_rows

OUT = TILES / 'signals.json'
KERB = 0.85          # m from the kerb to a mast's middle (HB 11.2)
ISLAND = 1.0         # m of an island along the axis for a mast to stand on it
ISLAND_DEEP = 4.0    # m: from here on one at either side
SNAP = 1.1           # m from where the manual has a mast to the scan's
HEAD_UP = 2.4        # m over the ground: a mast's points reach at least this
MAST_UP = (1.0, 4.6) # m over the ground: a mast's points
NARROW = 0.9         # m: wider than this it isn't a mast (a van, a hedge)
LINK = 0.4           # m between points of one mast
ARM_UP = (4.6, 7.4)  # m over the ground: an arm's points
ARM_LINK = 0.75      # m between points of one arm
ARM_LENGTH = (2.0, 12.0)
ARM_POINTS = 6       # at least
ARM_THIN = 0.27      # m: the points' median distance from the arm's line, at most (a head hangs beside it)
ARM_LEVEL = 0.8      # m: the arm's points (the middle 80%) are within this in height
ARM_SQUARE = 35      # degrees from square to the road, at most
ARM_BESIDE = 15      # m: with two more alongside this near it is no signal's
ARM_REACH = (-14, 24)       # m from where a signal is mapped to its arm, in the direction of travel
ARM_REACH_TRACK = (-6, 12)  # over a tram's track
ARM_ROOT = 2.5       # m from the root to what isn't carriageway
ARM_SERVES = 2.6     # m from an arm's mast to where a crossing's is expected
LANE = 3.2           # m
TWO_LANES = 6.8      # m: an arm longer than this has a head for each of two lanes
TRACK = 2.0          # m from the middle of a track to a mast beside it
SETBACK = 12.0       # m from the middle of a junction to where vehicles stop, without a crossing there (a guess)
STOP = 3.5           # m from the middle of a crossing to the line vehicles stop at
JOINED = 38          # m between the signals of one junction
MAIN = {'primary', 'secondary', 'tertiary', 'primary_link', 'secondary_link', 'trunk'}
OTHER = 1            # the scan's class for what is nothing else
SOURCES = {
    'OpenStreetMap (which crossings and stops have lights)': {'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    'swissSURFACE3D (where the masts and arms are)': {'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d', 'licence': '© swisstopo'},
    'Cadastral survey, land cover (the kerbs and islands)': SURVEY,
    'City of Bern, Handbuch Lichtsignalanlagen V 2.1 (where a mast belongs)': {
        'url': 'https://www.bern.ch/themen/planen-und-bauen/bern-baut/arbeitshilfen/handbuch-lichtsignalanlagen', 'licence': 'Rules and sizes only'},
}
FILTER = ['n/highway=traffic_signals', 'n/crossing=traffic_signals', 'n/crossing:signals=yes',
          'w/highway=' + ','.join(sorted(ROADS | {'footway', 'path', 'cycleway', 'pedestrian'})),
          'w/railway=tram,light_rail']


def unit(v):
    return np.asarray(v) / max(math.hypot(*v), 1e-9)


def right_of(d):
    return np.array([d[1], -d[0]])


def scanned(square):
    """The scan's points of class OTHER in a square, (east, north, height); kept, as reading the scan takes its time."""
    item, url = scan_item(square)
    kept = CACHE / f'{item}-class{OTHER}.npy'
    if not kept.exists():
        points = [np.column_stack([e[c == OTHER], n[c == OTHER], h[c == OTHER]])
                  for e, n, h, c in las_points(fetch(url, f'{item}.las.zip'))]
        with kept.with_suffix('.part').open('wb') as f:
            np.save(f, np.round(np.concatenate(points) - (square[0] * 1000, square[1] * 1000, 0), 2).astype(np.float32))
        kept.with_suffix('.part').replace(kept)
    return np.load(kept).astype(float) + (square[0] * 1000, square[1] * 1000, 0)


def linked(points, link):
    """A label for each point, the same for points no further than `link` from the next."""
    pairs = cKDTree(points).query_pairs(link, output_type='ndarray')
    n = len(points)
    return connected_components(coo_array((np.ones(len(pairs)), pairs.T), (n, n)), directed=False)[1]


def clusters(points, link):
    """The points' numbers in each group of points no further than `link` from the next (in plan)."""
    if not len(points):
        return []
    label = linked(points[:, :2], link)
    order = np.argsort(label, kind='stable')
    return np.split(order, np.flatnonzero(np.diff(label[order])) + 1)


def scanned_near(places, reach, ground):
    """The scan's points of class OTHER within `reach` of the places, (east, north, m over the ground)."""
    squares = sorted({(math.floor((e + a) / 1000), math.floor((n + b) / 1000))
                      for e, n in places for a in (-reach, reach) for b in (-reach, reach)} & set(ground.squares))
    with ProcessPoolExecutor(3) as pool:
        points = np.concatenate(list(pool.map(scanned, squares)))
    points = points[cKDTree(places).query(points[:, :2], distance_upper_bound=reach)[0] < reach]
    points[:, 2] -= ground.heights(points[:, :2])
    return points


class Scan:
    """What the scan has round the signals: points (east, north, over the ground)."""

    def __init__(self, places, reach, ground):
        points = scanned_near(places, reach, ground)
        self.low = points[(points[:, 2] > MAST_UP[0]) & (points[:, 2] < MAST_UP[1])]
        self.high = points[(points[:, 2] > ARM_UP[0]) & (points[:, 2] < ARM_UP[1])]
        self.tree = cKDTree(self.low[:, :2])

    def mast(self, at, within=SNAP):
        """The mast nearest `at`, or None."""
        near = self.low[self.tree.query_ball_point(at, within + NARROW)]
        best = None
        for group in clusters(near, LINK):
            p = near[group]
            middle = np.median(p[:, :2], 0)
            d = math.dist(middle, at)
            if (d <= within and p[:, 2].max() >= HEAD_UP and np.ptp(p[:, 0]) < NARROW and np.ptp(p[:, 1]) < NARROW
                    and (best is None or d < best[0])):
                best = d, middle
        return best and best[1]


def arms(scan, streets):
    """The arms over the carriageway: [(root, tip, height over the ground)]."""
    found = []
    for group in clusters(scan.high, ARM_LINK):
        p = scan.high[group]
        if len(p) < ARM_POINTS:
            continue
        middle = np.median(p[:, :2], 0)
        along = np.linalg.svd(p[:, :2] - middle, full_matrices=False)[2][0]
        s, off = (p[:, :2] - middle) @ along, np.abs((p[:, :2] - middle) @ right_of(along))
        low, high = np.percentile(p[:, 2], [10, 90])
        if not ARM_LENGTH[0] <= np.ptp(s) <= ARM_LENGTH[1] or np.median(off) > ARM_THIN or high - low > ARM_LEVEL:
            continue
        ends = [middle + along * s.min(), middle + along * s.max()]
        # its root is the end beside the carriageway, the other is over it
        beside = [streets.beside(q) for q in ends]
        up = float(np.median(p[:, 2]))
        if min(beside) > 1 and (spans := streets.islands_on(*ends)):
            mast = ends[0] + along * sum(spans[0]) / 2
            if min(math.dist(mast, q) for q in ends) > 1.2:
                found += [(mast, q, up) for q in ends]
                continue
        root = int(beside[1] < beside[0])
        if beside[root] > ARM_ROOT or not streets.over(ends[1 - root]) or beside[1 - root] < 1.0:
            continue
        # the mast is beside the carriageway, though the scan may see the arm only from further out
        back = ends[root] + unit(ends[root] - ends[1 - root]) * (beside[root] + 0.4)
        found.append((ends[root] if streets.over(back) or not beside[root] else back, ends[1 - root], up))

    def alongside(a, b):
        """Whether two arms are parallel and next to each other, rather than end to end."""
        d, off = unit(a[1] - a[0]), (b[0] + b[1] - a[0] - a[1]) / 2
        return (abs(d @ unit(b[1] - b[0])) > 0.985 and 2 < abs(off @ right_of(d)) < ARM_BESIDE
                and abs(off @ d) < ARM_LENGTH[1] / 2)
    return [a for a in found if sum(alongside(a, b) for b in found) < 2]


class Streets:
    """The survey's carriageways, sidewalks and islands round a place."""

    def __init__(self, places, reach=40):
        places = np.array(places)
        shapes = defaultdict(list)
        for kind, rings in survey_objects((*(places.min(0) - reach), *(places.max(0) + reach)), 'LCSF'):
            if kind in ('Strasse_Weg', 'Verkehrsinsel') and len(rings[0]) >= 4:
                shapes[kind].append(shapely.make_valid(shapely.Polygon(rings[0], [r for r in rings[1:] if len(r) >= 4])))
        self.roads, self.islands = shapes['Strasse_Weg'], shapes['Verkehrsinsel']
        self.road_tree, self.island_tree = shapely.STRtree(self.roads), shapely.STRtree(self.islands)

    def road(self, shape):
        """The carriageway that meets a shape, as one; seams between its areas closed."""
        return shapely.union_all([self.roads[k] for k in self.road_tree.query(shape)]).buffer(0.03)

    def over(self, p):
        return self.road(shapely.Point(p)).covers(shapely.Point(p))

    def beside(self, p):
        """How far p is from what isn't carriageway."""
        q = shapely.Point(p)
        room = self.road(q.buffer(20))
        return q.distance(room.boundary) if room.covers(q) else 0.0

    def kerb(self, p, d, most):
        """How far it is from p, on the carriageway or no more than 1 m off it, along d to the kerb; None if over `most`."""
        ray = shapely.LineString([p, p + d * most])
        inside = [g for g in shapely.get_parts(ray.intersection(self.road(ray.buffer(1)))) if g.length > 0.3]
        near = min(inside, key=lambda g: g.distance(shapely.Point(p)), default=None)
        if near is None or near.distance(shapely.Point(p)) > 1:
            return None
        far = max(math.dist(p, c) for c in near.coords)
        return far if far < most - 0.05 else None

    def islands_on(self, a, b):
        """The stretches of the line from a to b on islands, as (from, to) in m from a."""
        line = shapely.LineString([a, b])
        spans = []
        for k in self.island_tree.query(line):
            for part in shapely.get_parts(line.intersection(self.islands[k])):
                if part.length >= ISLAND:
                    spans.append(tuple(sorted(math.dist(a, c) for c in (part.coords[0], part.coords[-1]))))
        return sorted(spans)


def painted(squares):
    """The painted crossings: [(middle, axis, half the length)]."""
    out = []
    for square in squares:
        path = TILES / 'crossings' / '{}-{}.json'.format(*square)
        for c in json.loads(path.read_text()) if path.exists() else ():
            middles = np.array([np.mean(s[0][:4], 0) for s in c['stripes']])
            if len(middles) < 3:
                continue
            axis = np.linalg.svd(middles - middles.mean(0), full_matrices=False)[2][0]
            s = (middles - middles.mean(0)) @ axis
            out.append((middles.mean(0) + axis * (s.min() + s.max()) / 2, axis, np.ptp(s) / 2))
    return out


class Roads:
    """OpenStreetMap's ways through each node."""

    def __init__(self, nodes, ways):
        self.nodes, self.through = nodes, defaultdict(list)
        self.ways = ways
        for w, (tags, ids) in enumerate(ways):
            for k, i in enumerate(ids):
                self.through[i].append((w, k))
        # where roads meet
        self.meet = {i for i, at in self.through.items() if sum(1 if k in (0, len(ways[w][1]) - 1) else 2 for w, k in at
                                                              if ways[w][0].get('highway') in ROADS) > 2}

    def direction(self, w, k):
        ids = self.ways[w][1]
        a, b = (self.nodes[ids[j]][:2] for j in (max(k - 1, 0), min(k + 1, len(ids) - 1)))
        return unit((b[0] - a[0], b[1] - a[1]))

    def tracks(self):
        """The trams' tracks, as one shape."""
        return shapely.MultiLineString([[self.nodes[i][:2] for i in ids] for tags, ids in self.ways if 'railway' in tags and len(ids) > 1])

    def outward(self, w, k, step):
        """The nodes of a way from its k-th on, in its direction (step 1) or against it (-1): (id, how far), and on
        along the next way where one simply goes on."""
        far, here = 0.0, self.ways[w][1][k]
        while far < 80:
            ids = self.ways[w][1]
            if not 0 <= k + step < len(ids):
                on = [(v, j) for v, j in self.through[here] if v != w and self.ways[v][0].get('highway') in ROADS]
                if len(on) != 1 or on[0][1] not in (0, len(self.ways[on[0][0]][1]) - 1):
                    return
                w, k = on[0]
                step = 1 if k == 0 else -1
                continue
            k += step
            far += math.dist(self.nodes[here][:2], self.nodes[ids[k]][:2])
            here = ids[k]
            yield here, far, self.direction(w, k) * step

    def goes(self, way, step):
        """Whether a way's traffic goes in its direction (step 1), or against it (-1)."""
        one = way.get('oneway')
        return step == (-1 if one == '-1' else 1) if one in ('yes', '1', '-1') or way.get('junction') == 'roundabout' else True

    def approaches(self, i, tags):
        """The stops a signal at a node is for: [(place, direction of travel, the way's tags)]."""
        found = []
        middle = np.array(self.nodes[i][:2])
        roads = [(w, k) for w, k in self.through[i] if self.ways[w][0].get('highway') in ROADS | {'cycleway'}]
        rails = [(w, k) for w, k in self.through[i] if 'railway' in self.ways[w][0]]

        def add(at, d, way):
            # not twice where the way is cut at the node
            if all(np.dot(d, e) < 0.9 or math.dist(at, p) > 5 for p, e, _ in found):
                found.append((at, d, way))
        # where cars and trams share a node, a signal is the cars' unless it says otherwise
        for w, k in rails if rails and (not roads or tags.get('traffic_signals') == 'tram_priority') else roads:
            way = self.ways[w][0]
            if i in self.meet:
                # mapped in the middle of a junction: each street into it stops before its crossing,
                # or SETBACK from the middle
                for step in (1, -1):
                    if not self.goes(way, -step) or 'railway' in way:
                        continue
                    before, first = None, True
                    for node, far, d in self.outward(w, k, step):
                        kind = self.nodes[node][2].get('highway')
                        if first:
                            before, first = (middle + d * SETBACK, -d), False
                        # that has its own, or is part of the same junction
                        if kind == 'traffic_signals' or node in self.meet and far < 1.5 * SETBACK:
                            before = None
                            break
                        if far > 40:
                            break
                        if kind == 'crossing':
                            before = np.array(self.nodes[node][:2]) + d * STOP, -d
                            break
                    if before:
                        add(*before, way)
                continue
            d = self.direction(w, k)
            said = tags.get('traffic_signals:direction') or tags.get('direction')
            steps = [step for step in (1, -1) if self.goes(way, step)]
            if len(steps) < 2 or said == 'both':
                pass
            elif said in ('forward', 'backward'):
                steps = [1 if said == 'forward' else -1]
            else:
                ahead, back = (next((far for node, far, _ in self.outward(w, k, step) if node in self.meet), 99) for step in (1, -1))
                if abs(ahead - back) > 5:
                    steps = [1 if ahead < back else -1]
            for step in steps:
                add(middle, step * d, way)
        return found


class Masts:
    """The masts found so far, one within a metre and a half."""

    def __init__(self, scan):
        self.scan, self.all = scan, []

    def nearest(self, at, within):
        best = min(self.all, key=lambda m: math.dist(m['at'], at), default=None)
        return best if best and math.dist(best['at'], at) <= within else None

    def beside(self, at, d, side, longest, junction):
        """The mast nearest a stop on one side of it, or None."""
        near = []
        for k, m in enumerate(self.all):
            off = np.array(m['at']) - at
            if m['junction'] == junction and -4 < off @ d < 10 and 0.8 < off @ side < longest:
                near.append((abs(off @ d - 1.5) + off @ side / 2, k))
        return self.all[min(near)[1]] if near else None

    def stand(self, at, junction):
        if (mast := self.nearest(at, 1.5)):
            return mast
        # the mast of an arm serves the crossing beside it
        if (mast := self.nearest(at, ARM_SERVES)) and mast['arms']:
            return mast
        seen = self.scan.mast(at)
        if seen is not None and (mast := self.nearest(seen, 1.0)):
            return mast
        self.all.append({'at': tuple(seen if seen is not None else at), 'seen': seen is not None, 'junction': junction,
                         'expected': tuple(at), 'heads': [], 'boxes': [], 'arms': [], 'deck': False})
        return self.all[-1]


def on_bridge(way):
    """Half the width of a road's carriageway on a bridge, where the survey has none; 0 for what is on the ground."""
    if way.get('bridge', 'no') == 'no' or way.get('highway') not in ROADS:
        return 0
    lanes = way.get('lanes', '')
    return (int(lanes) if lanes.isdigit() else 1 if way.get('oneway') == 'yes' else 2) * LANE / 2


def bearing(d):
    """Degrees from east to north."""
    return round(math.degrees(math.atan2(d[1], d[0]))) % 360


def head(mast, kind, facing, road, **where):
    """A head on a mast, or `out` m along its `arm`; not two of a kind in one place that look the same way."""
    for h in mast['heads']:
        if h['kind'] == kind and all(h.get(k) == where.get(k) for k in ('arm', 'out')) and turn(h['facing'], bearing(facing)) < 25:
            return
    mast['heads'].append({'kind': kind, 'facing': bearing(facing), 'road': road, **where})


def junctions(places, directions):
    """Each signal's junction and a function (junction, direction of a road) -> 0 or 1."""
    label = linked(places, JOINED)
    main = {}
    for j in range(label.max() + 1):
        # the direction most are on, two ways alike: the angles doubled
        double = [2 * math.atan2(d[1], d[0]) for d in (directions[k] for k in np.flatnonzero(label == j))]
        main[j] = max(double, key=lambda a: sum(math.cos(a - b) > 0 for b in double), default=0.0)
    return label, lambda j, d: int(math.cos(2 * math.atan2(d[1], d[0]) - main[j]) < 0)


def find():
    ground = Ground(MADE / 'ground')
    nodes, ways = read_osm(osm.only('signals', *FILTER))
    roads = Roads(nodes, ways)
    stripes = painted(ground.squares)
    counts = Counter()
    crossings, stops = [], []   # (tags, middle, axis, half) and (tags, place, direction, the way's tags)
    for i, (e, n, tags) in nodes.items():
        if not ground.inside(e, n):
            continue
        if tags.get('crossing') == 'traffic_signals' or tags.get('crossing:signals') == 'yes':
            known = min((c for c in stripes if math.dist(c[0], (e, n)) < 6), key=lambda c: math.dist(c[0], (e, n)), default=None)
            if known is None:   # no stripes: square to the road
                d = next((roads.direction(w, k) for w, k in roads.through[i] if ways[w][0].get('highway') in ROADS), None)
                if d is None:
                    continue
                known = np.array([e, n]), right_of(d), 0.0
            bridge = max((on_bridge(ways[w][0]) for w, _ in roads.through[i]), default=0)
            crossings.append(({**tags, 'bridge': bridge}, *known))
        if tags.get('highway') == 'traffic_signals':
            to = roads.approaches(i, tags)
            stops += [(tags, *stop) for stop in to]
            counts['signals on no street, or without a stop'] += not to
    places = np.array([c[1] for c in crossings] + [s[1] for s in stops])
    directions = [right_of(c[2]) for c in crossings] + [s[2] for s in stops]
    label, road_of = junctions(places, directions)
    streets = Streets(places)
    scan = Scan(places, 28, ground)
    masts = Masts(scan)

    # 3, before the crossings, whose masts they may be: the arms, each for the nearest stop it is square to
    held = defaultdict(list)
    tracks = roads.tracks()
    shapely.prepare(tracks)
    for root, tip, up in arms(scan, streets):
        reaches = ARM_REACH_TRACK if tracks.intersects(shapely.LineString([root, tip])) else ARM_REACH
        reach, best = unit(tip - root), None
        for s, (tags, at, d, way) in enumerate(stops):
            ahead, aside = (tip - at) @ d, abs((tip - at) @ right_of(d))
            if abs(reach @ d) > math.sin(math.radians(ARM_SQUARE)) or not reaches[0] < ahead < reaches[1] or aside > 9:
                continue
            # it comes from the right, but for one on an island or the far side
            cost = abs(ahead - 2) + aside + (0 if reach @ right_of(d) < 0 else 4)
            if best is None or cost < best[0]:
                best = cost, s
        if best is None:
            counts['arms that are no signal\'s'] += 1
            continue
        mast = masts.stand(root, int(label[len(crossings) + best[1]]))
        towards = bearing(tip - np.array(mast['at']))
        if all(turn(arm['towards'], towards) > 60 for arm in mast['arms']):
            mast['arms'].append({'towards': towards, 'length': round(math.dist(mast['at'], tip), 2), 'up': round(up, 2)})
            mast['seen'] = True
            held[best[1]].append((mast, len(mast['arms']) - 1))
    # 1, 2: the crossings
    for (tags, middle, axis, half), j in zip(crossings, label):
        kerbs, stands = [], []    # (place, the ways its heads look)
        for side in (-1, 1):
            start = middle + axis * side * max(half - 0.3, 0)
            far = streets.kerb(start, axis * side, 12)
            if far is None and tags['bridge']:   # the survey has no carriageway there
                start, far = middle, max(half, tags['bridge'])
            if far is None:
                counts['ends of crossings without a kerb'] += 1
                continue
            kerbs.append(start + axis * side * far)
            stands.append((kerbs[-1] + axis * side * KERB, (-side * axis,)))
        road = road_of(j, right_of(axis))
        if len(kerbs) == 2:
            for a, b in streets.islands_on(*kerbs):
                if b - a >= ISLAND_DEEP:
                    stands += [(kerbs[0] + axis * (a + KERB), (-axis,)), (kerbs[0] + axis * (b - KERB), (axis,))]
                else:
                    stands.append((kerbs[0] + axis * (a + b) / 2, (axis, -axis)))
        for at, looks in stands:
            mast = masts.stand(at, int(j))
            mast['deck'] |= tags['bridge'] > 0
            for look in looks:
                head(mast, 'foot', look, road)
            box = bearing(-looks[0] if len(looks) == 1 else right_of(axis))
            if tags.get('button_operated') == 'yes' and all(turn(box, b) > 60 for b in mast['boxes']):
                mast['boxes'].append(box)

    # 4: the vehicles
    for s, ((tags, at, d, way), j) in enumerate(zip(stops, label[len(crossings):])):
        road, side = road_of(j, d), right_of(d)
        own = tags.get('traffic_signals') in ('tram_priority', 'bus_priority') or 'railway' in way
        kind = 'tram' if own else 'bike' if way.get('highway') == 'cycleway' else 'car'
        for mast, arm in held[s]:
            length = mast['arms'][arm]['length']
            head(mast, 'over', -d, road, arm=arm, out=round(length - 0.3, 2))
            if length > TWO_LANES:
                head(mast, 'over', -d, road, arm=arm, out=round(length - 0.3 - LANE, 2))

        mast = masts.beside(at, d, side, 11, j)
        if mast is None:
            far = streets.kerb(at, side, 14)
            # a tram's stands beside its track where no kerb is near
            out = far + KERB if far is not None else TRACK if own else on_bridge(way) + KERB if on_bridge(way) else None
            if out is not None:
                mast = masts.stand(at + side * out + d * 0.5, int(j))
        if mast is None:
            counts['stops without a mast to the right'] += 1
        else:
            head(mast, kind, -d, road)
            mast['deck'] |= on_bridge(way) > 0
        if kind == 'car' and not held[s] and way.get('highway') in MAIN and (left := masts.beside(at, d, -side, 8, j)):
            head(left, kind, -d, road)
    for name, n in counts.items():
        print(f'{n} {name}', file=sys.stderr)
    return [m for m in masts.all if m['heads']]


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    check_made('ground')
    masts = find()
    if not masts:
        sys.exit('no signals found')
    heads = Counter(h['kind'] for m in masts for h in m['heads'])
    off = np.array([math.dist(m['at'], m['expected']) for m in masts if m['seen'] and not m['arms']])
    seen, arms = sum(m['seen'] for m in masts), sum(len(m['arms']) for m in masts)
    print(f'{len(masts)} masts with {arms} arms, heads: {dict(heads)}, {sum(len(m["boxes"]) for m in masts)} request boxes; '
          f'{seen} masts at the scan\'s place', file=sys.stderr)
    if len(off):
        print(f'those without an arm {np.median(off):.2f} m (median) and {np.percentile(off, 90):.2f} m (90%) from the manual\'s', file=sys.stderr)
    write_rows(OUT, [{'at': [round(float(v), 2) for v in m['at']], 'seen': m['seen'], 'junction': m['junction'], 'heads': m['heads'],
                      **{k: m[k] for k in ('arms', 'boxes', 'deck') if m[k]}} for m in masts])
    write_index('signal-masts', {'all': {'masts': len(masts), 'seen': seen, 'arms': arms, 'heads': sum(heads.values())}},
                {'sources': SOURCES}, replace=True)


if __name__ == '__main__':
    main()
