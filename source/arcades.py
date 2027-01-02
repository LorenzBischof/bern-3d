"""The arcades ("Lauben") and the passages through houses as they were surveyed and scanned, into tiles/arcades.json: a line for each
house's part of one, which the build puts in place of the ground floor of the house over it (build/arcades.mjs).

    nix develop -c python3 source/arcades.py

- The cadastral survey (source/survey) has the arcades' outlines among its Tunnel_Unterfuehrung_Galerie, with the shops' set-back
  doors and the passages to the back; OpenStreetMap's ways under arcades (covered=arcade) say which of those are
  arcades. The others mostly under houses are passages (the rest is tunnel_outlines.py's). The survey's houses (Gebaeude) divide
  them, and its pillars (Pfeiler) stand in their fronts.
- The laser scan (swissSURFACE3D) sees the fronts and, through the openings, the first metre or two of the floor. Each opening's arch
  is fitted to the scan's points round it (`arches`), a passage's as a level lintel. Each part's floor slopes as the street before it does, as far over it as the scan's ground points inside are.
- The survey's stairs (wichtige_Treppe) at the fronts go down to the cellars, most under two sloping doors that lie between the
  street and the arcade ("Praxisblatt Altstadt: Kellerabgänge", 2025). How steep each is, the scan's points on it say.

A row of an arcade has, in LV95 m and heights above the sea:
  outline   its rings, the outer first, each corner with what its side to the next one is: `front` (open), `wall` (the
            shops' fronts) or `next` (the arcade goes on in the next house)
  openings  those of its fronts between pillars: from [east, north], to [east, north], the arch's crown and rise
  pillars   the outlines of those that stand in it
  ceiling   over its highest crown: the city asks that a ceiling doesn't reach down into the arches
            ("Praxisblatt Altstadt: Lauben und Schaufenster", 2025). Nothing measures it, nor what is further in
  floor     [a, b, c]: a + b (east - E) + c (north - N), from the outline's first corner (E, N)
  hole      the outlines of the open stairs in it (those with their steps surveyed), where it has no floor
  passage   true for a passage's, whose walls have no shops

A row of a cellar's doors has `cellar`, the outline with the doors' height at each corner, and `foot`, the street's before them.

What the scan has too few points of is taken from the nearest opening or floor in the same arcade or passage; of a passage without any,
the floor is the street's and the opening as high over it as most that are measured, or twice as high as it is wide, which is a guess. Arcades without an outline in the survey are left out, and so is one with no opening measured in or next to it. It reads the scan's whole
point clouds, some 120 MB for each of the squares with arcades or passages."""
import math, sys
from concurrent.futures import ProcessPoolExecutor
import xml.etree.ElementTree as ET

import numpy as np
import shapely
from scipy.spatial import cKDTree

import osm
from scan import GROUND, las_points, scan_item
from survey import SOURCE as SURVEY, objects as survey_objects
from swissdata import TILES, fetch, municipality, to_lv95, write_index, write_rows

OUT = TILES / 'arcades.json'
ALONG = 0.125      # of an outline's area in m² (some 4 m of width are twice this), and at most ALONG_MOST m: as much of a
ALONG_MOST = 5     # way under arcades runs through an arcade; less is a passage or an underpass that one crosses
UNDER_HOUSES = 0.5 # of an outline that isn't an arcade's, for a passage
SMALLEST = 1.0     # m², a house's part of an arcade: less is the survey's lines not quite meeting
ON_LINE = 0.02     # m between two outlines' lines that are the same
AT_FRONT = 0.6     # m from a front that a pillar in it stands
NARROWEST = 0.6    # m between two pillars that is an opening
STRAIGHT = 0.15    # m that a front's corners are off a straight line
FACE = 0.35        # m from the front's line that the scan's points on it are
UP = (1.9, 6.5)    # m over the ground in front: an arch's crown
OVER = 1.5         # m of front over the crown that is compared with the opening
THROUGH = 0.07     # of the front's points on a m²: as many in an opening (goods, awnings, people)
FROM = 0.5         # m over the ground in front, where the front's points start to count
TOGETHER = 9       # m between the openings of a house that are fitted together
LEAST = 2.2        # m, a passage's height where nothing measures it: as most, but at most twice its width, and no less than this
SURE = 0.35        # m, a crown's standard error at most
HIGHEST = 2.0      # m, an arch's rise at most: half round on the widest usual opening
BEFORE = 0.8       # m from a front that the street is measured, every metre along it
INSIDE = (0.3, 3)  # m behind the front that the floor's points are
FLOOR_POINTS = 5
STEP = (-0.5, 1.3) # m from the street up to the floor
STEEP = 0.12       # m/m, a street's slope at most
HEADROOM = 2.0     # m from the floor to an arch's crown, at least: lower is an awning or a sign
CORNER = 1.8       # m, the same from the highest corner of a sloping floor to the ceiling
OFF_STREET = 1.5   # m from the street that a floor is anywhere along its fronts: one plane doesn't fit streets at different heights
CLEAR = 0.1        # m, the ceiling over the highest crown
DOORS = (0.2, 1.4)  # m from the street to the upper end of a cellar's doors: flatter ones are left to the ground, more isn't theirs
DOOR_POINTS = 4    # of the scan's on them, over...
UPPER = 0.3        # ...this share of the way up, for their slope; else they are as steep as most
DOWN = -0.4        # m: two points this far under the street, and the doors were open
NEAR = 30          # m: what isn't seen is taken from an opening or a floor this near in the same arcade
SOURCES = {
    'Cadastral survey (the arcades\' and passages\' outlines, the houses, the pillars)': SURVEY,
    'swissSURFACE3D (the arches\' and the floors\' heights)': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'OpenStreetMap (which of the outlines are arcades)': {
        'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
}


def read_arcades():
    """The ways under arcades, each as [[east, north], ...] in LV95 m."""
    nodes, ways = {}, []
    for _, el in ET.iterparse(osm.only('arcades', 'w/covered=arcade')):
        if el.tag == 'node':
            nodes[el.get('id')] = to_lv95(float(el.get('lat')), float(el.get('lon')))
        elif el.tag == 'way':
            ways.append([el2.get('ref') for el2 in el.findall('nd')])
    return [[nodes[r] for r in way if r in nodes] for way in ways]


def parts_of(shape):
    return [p for p in getattr(shape, 'geoms', [shape]) if p.geom_type == 'Polygon']


def surveyed(box, layer, kind):
    return [p for k, rings in survey_objects(box, layer) if k == kind and len(rings[0]) > 3
            for p in parts_of(shapely.make_valid(shapely.Polygon(rings[0], rings[1:])))]


def sides(piece, pieces, tree, houses, house_tree):
    """The rings of a part of an arcade, each as [(east, north, what the side to the next corner is)]. The corners of what it
    meets are corners of its own, so that each side is one thing."""
    rings = []
    corners = shapely.get_coordinates([pieces[i] for i in tree.query(piece, 'dwithin', ON_LINE)]
                                      + [houses[i] for i in house_tree.query(piece, 'dwithin', ON_LINE)])
    points = shapely.points(corners)
    for ring in (piece.exterior, *piece.interiors):
        own = np.array(ring.coords)[:, :2]
        out = []
        for a, b in zip(own, own[1:]):
            length = np.hypot(*(b - a))
            if length < ON_LINE:
                continue
            on = corners[shapely.dwithin(points, shapely.LineString([a, b]), ON_LINE)]
            at = np.sort((on - a) @ (b - a) / length)
            at = at[(at > ON_LINE) & (at < length - ON_LINE)]
            at = np.r_[0, at[np.r_[True, np.diff(at) > ON_LINE][:len(at)]], length]
            normal = np.array([b[1] - a[1], a[0] - b[0]]) / length   # out of the part, as orient_polygons() winds it
            for s, t in zip(at, at[1:]):
                beyond = shapely.Point(a + (b - a) / length * (s + t) / 2 + normal * 3 * ON_LINE)
                kind = ('next' if len(tree.query(beyond, 'within')) else
                        'wall' if len(house_tree.query(beyond, 'within')) else 'front')
                out.append((*(a + (b - a) / length * s), kind))
        rings.append(out)
    return rings


def openings(rings, pillars):
    """The openings of a part's fronts, each as its ends (east, north): the straight runs of `front` less the pillars in them."""
    found = []
    for ring in rings:
        runs, n = [], len(ring)
        start = next((i for i in range(n) if ring[i][2] != 'front'), 0)
        for i in range(start, start + n):
            (*a, kind), (*b, _) = ring[i % n], ring[(i + 1) % n]
            if kind != 'front':
                runs.append([])
            else:
                if not runs or not runs[-1]:
                    runs.append([a])
                runs[-1].append(b)
        for run in runs:
            if len(run) < 2:
                continue
            line = shapely.get_coordinates(shapely.LineString(run).simplify(STRAIGHT))
            for a, b in zip(line, line[1:]):
                length = np.hypot(*(b - a))
                t = (b - a) / length
                taken = []
                for pillar in pillars:
                    r = shapely.get_coordinates(pillar) - a
                    u, off = r @ t, r @ (t[1], -t[0])
                    if u.max() > 0 and u.min() < length and off.min() < AT_FRONT and off.max() > -AT_FRONT:
                        taken.append((u.min(), u.max()))
                at = 0
                for u0, u1 in sorted(taken) + [(length, length)]:
                    if u0 - at > NARROWEST:
                        found.append((a + t * at, a + t * u0))
                    at = max(at, u1)
    return found


def below(x, rise):
    """How far an arch is under its crown at x, from -1 to 1 across it: half an ellipse."""
    return rise * (1 - np.sqrt(1 - np.minimum(np.abs(x), 1) ** 2))


CROWNS = np.arange(UP[0], UP[1], 0.05)
RISES = np.arange(0, 0.5001, 0.05)   # of the opening's width
ACROSS = np.linspace(-0.975, 0.975, 40)


def likely(a, b, points, base, rises):
    """How likely each arch of CROWNS (over `base`) and `rises` makes the scan's points round the opening from a to b, as logarithms:
    the front's points lie evenly over it, with THROUGH as many in the opening. `points` are (east, north, height). """
    width = np.hypot(*(b - a))
    t = (b - a) / width
    r = points[:, :2] - (a + b) / 2
    x, h = 2 * (r @ t) / width, points[:, 2] - base
    on = (np.abs(x) < 1) & (np.abs(r @ (t[1], -t[0])) < FACE) & (h > FROM) & (h < UP[1] + OVER)
    x, h = x[on], h[on]
    if not len(x):   # no arch is likelier than another
        return np.zeros((len(CROWNS), len(rises)))
    wall = (h[:, None, None] > CROWNS[:, None] - below(x[:, None, None], rises * width)).sum(0)
    under = np.maximum(CROWNS[:, None] - below(ACROSS[:, None, None], rises * width), FROM)
    area = width * (UP[1] + OVER - under.mean(0))
    through = THROUGH * (width * (UP[1] + OVER - FROM) - area)
    # the front's points on a m² as each arch has them
    return len(x) * np.log(len(x) / (area + through)) + (len(x) - wall) * math.log(THROUGH)


def arches(found, points, tree, base, rises=RISES):
    """The [crown, rise] of each of a house's openings, the mean of all arches by how likely they are, or None where the crown's
    standard error is over SURE. A house's arches are at one level, as the floor over them is (between two of a house the fitted
    crowns differ by no more than their errors), so each is fitted with those within TOGETHER of it."""
    middles = [(a + b) / 2 for a, b in found]
    each = [likely(a, b, points[tree.query_ball_point(m, np.hypot(*(b - a)) / 2 + 1)], base, rises) for (a, b), m in zip(found, middles)]
    out = []
    for (a, b), m in zip(found, middles):
        total = sum(v for v, other in zip(each, middles) if math.dist(m, other) < TOGETHER)
        p = np.exp(total - total.max())
        p /= p.sum()
        crown = p.sum(1) @ CROWNS
        sure = math.sqrt(p.sum(1) @ (CROWNS - crown) ** 2) <= SURE
        out.append([base + crown, min(HIGHEST, p.sum(0) @ rises * np.hypot(*(b - a)))] if sure else None)
    return out


def plane(points, origin):
    """[a, b, c], as a row's `floor`, of the street through points (east, north, height) before an arcade's fronts: level across a single front."""
    xy, z = points[:, :2] - origin, points[:, 2]
    keep = np.ones(len(z), bool)
    for _ in range(3):   # without what stands out from the rest
        middle = xy[keep].mean(0)
        slope = np.linalg.lstsq(xy[keep] - middle, z[keep] - z[keep].mean(), rcond=0.1)[0]
        slope *= min(1, STEEP / max(np.hypot(*slope), 1e-9))
        level = np.median(z[keep] - (xy[keep] - middle) @ slope)
        off = np.abs(z - level - (xy - middle) @ slope)
        keep = off <= max(0.2, np.median(off) * 2)
    return np.array([level - middle @ slope, *slope])


def cellar(stair, fronts, points, street):
    """The doors over a cellar's stair, sloping up from its side on the street: the share of the way up at each of its corners, and the
    height of their upper end over the street by the scan, or None. `points` are the scan's in it."""
    corners = shapely.get_coordinates(stair.exterior)[:-1]
    middle = shapely.Point(corners.mean(0))
    line = min(shapely.get_parts(fronts), key=lambda f: f.distance(middle))
    (ax, ay), (bx, by) = line.coords[0], line.coords[-1]
    inward = np.array([ay - by, bx - ax]) / math.hypot(bx - ax, by - ay)   # the part is on the left of its sides
    out = corners @ inward
    up = lambda p: (p @ inward - out.min()) / np.ptp(out)
    h = points[:, 2] - street
    if (h < DOWN).sum() >= 2:
        return up(corners), None
    on = (up(points[:, :2]) > UPPER) & (h < DOORS[1])
    top = float(np.median(h[on] / up(points[on, :2]))) if on.sum() >= DOOR_POINTS else math.inf
    return up(corners), top if top < DOORS[1] else None   # higher: what stands on them


def in_sheet(sheet, area):
    """The scan's points of a sheet of 1 km within an area: (east, north, height, class), or None where it has nothing of it."""
    e0, n0 = sheet[0] * 1000, sheet[1] * 1000
    area = area.intersection(shapely.box(e0, n0, e0 + 1000, n0 + 1000))
    if area.is_empty:
        return None
    shapely.prepare(area)
    item, url = scan_item(sheet)
    found = []
    for x, y, z, c in las_points(fetch(url, f'{item}.las.zip')):
        k = shapely.contains_xy(area, x, y)
        found.append(np.column_stack([x[k], y[k], z[k], c[k]]))
    return np.concatenate(found)


def scanned(area):
    """The scan's points within an area, of every sheet that has some of it."""
    sheets = {(int(e // 1000), int(n // 1000)) for part in shapely.get_parts(area) for w, s, e1, n1 in [part.bounds] for e in (w, e1) for n in (s, n1)}
    with ProcessPoolExecutor(4) as pool:
        return np.concatenate([p for p in pool.map(in_sheet, sorted(sheets), [area] * len(sheets)) if p is not None])


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    ways = shapely.union_all([shapely.LineString(line) for line in read_arcades() if len(line) > 1])
    squares = municipality(351)
    (west, east), (south, north) = ((min(v), max(v) + 1) for v in zip(*squares))
    box = west * 1000, south * 1000, east * 1000, north * 1000
    houses, all_stairs = surveyed(box, 'LCSF', 'Gebaeude'), surveyed(box, 'SOSF', 'wichtige_Treppe')
    outlines = surveyed(box, 'SOSF', 'Tunnel_Unterfuehrung_Galerie')
    under = shapely.STRtree(houses)
    arcades = [g for g in outlines if ways.intersection(g).length > min(ALONG_MOST, ALONG * g.area)]
    passages = [g for g in outlines if g not in arcades and shapely.area(g.intersection(shapely.union_all([houses[i] for i in under.query(g)]))) > UNDER_HOUSES * g.area]
    count, arcades = len(arcades), arcades + passages   # from `count` on they are passages
    all_of_it = shapely.union_all(arcades)
    # each arcade's parts: what is under each house, and what is under none
    pieces, arcade = [], []
    for k, g in enumerate(arcades):
        over = [houses[i] for i in under.query(g, 'intersects')]
        for p in (q for h in [*over, None] for q in parts_of(g.intersection(h) if h else g.difference(shapely.union_all(over)))):
            if p.area > SMALLEST:
                pieces.append(shapely.orient_polygons(p))
                arcade.append(k)
    points = scanned(shapely.union_all(pieces).buffer(6))
    ground, front = points[points[:, 3] == GROUND], points[(points[:, 3] == 1) | (points[:, 3] == 6)]
    ground_tree, front_tree = cKDTree(ground[:, :2]), cKDTree(front[:, :2])
    outside = ground[~shapely.contains_xy(all_of_it.union(shapely.union_all(all_stairs)), ground[:, 0], ground[:, 1])]
    outside_tree = cKDTree(outside[:, :2])
    street_at = lambda p: float(np.median(outside[outside_tree.query(p, 9)[1], 2]))
    pillars = surveyed(box, 'SOSF', 'Pfeiler')
    piece_tree, house_tree, pillar_tree = shapely.STRtree(pieces), shapely.STRtree(houses), shapely.STRtree(pillars)
    stairs = [s for s in all_stairs if s.dwithin(all_of_it, ON_LINE)]
    nosings = [shapely.LineString(rings[0]) for kind, rings in survey_objects(box, 'SOLI') if kind == 'wichtige_Treppe']
    nosing_tree = shapely.STRtree(nosings)
    open_stairs = [s for s in stairs if sum(nosings[j].intersection(s.buffer(ON_LINE)).length > 0.6 * nosings[j].length
                                            for j in nosing_tree.query(s, 'intersects')) > 1]
    steps = shapely.union_all(stairs).buffer(0.2)
    shapely.prepare(steps)

    rows, all_fronts, spread = [], [], []
    for piece, k in zip(pieces, arcade):
        rings = sides(piece, pieces, piece_tree, houses, house_tree)
        near = [pillars[j] for j in sorted(pillar_tree.query(piece, 'dwithin', AT_FRONT))]
        origin = np.array(rings[0][0][:2])
        fronts = [(np.array(ring[j][:2]), np.array(ring[(j + 1) % len(ring)][:2])) for ring in rings for j in range(len(ring)) if ring[j][2] == 'front']
        lines = shapely.union_all([shapely.LineString(f) for f in fronts])
        if k < count:   # only the arcades have cellars' doors before them
            all_fronts.append(lines)
        # the street before the fronts, and how far over it the ground points behind them are, off the stairs
        before = [a + (b - a) * (t + 0.5) / n + np.array([b[1] - a[1], a[0] - b[0]]) / math.dist(a, b) * BEFORE
                  for a, b in fronts for n in [math.ceil(math.dist(a, b))] for t in range(n)]
        before = np.array([[*p, street_at(p)] for p in before])
        street = plane(before, origin) if len(before) else None
        step = None
        if street is not None:
            west, south, east, north = piece.bounds
            g = ground[ground_tree.query_ball_point(((west + east) / 2, (south + north) / 2), math.hypot(east - west, north - south) / 2 + 1)]
            g = g[shapely.contains_xy(piece, g[:, 0], g[:, 1]) & ~shapely.contains_xy(steps, g[:, 0], g[:, 1])]
            away = shapely.distance(shapely.points(g[:, :2]), lines)
            g = g[(away > INSIDE[0]) & (away < INSIDE[1])]
            if len(g) >= FLOOR_POINTS:
                over = g[:, 2] - street[0] - (g[:, :2] - origin) @ street[1:]
                if STEP[0] < np.median(over) < STEP[1]:
                    step = float(np.median(over))
                    spread += np.abs(over - step).tolist()
        ends = openings(rings, near)
        fits = arches(ends, front[:, :3], front_tree, float(np.median([street_at((a + b) / 2) for a, b in ends])), RISES[:1] if k >= count else RISES) if ends else []
        rows.append({'arcade': k, 'passage': k >= count, 'rings': rings, 'origin': origin, 'openings': [[a, b, fit] for (a, b), fit in zip(ends, fits)], 'street': street, 'before': before, 'step': step,
                     'pillars': near, 'middle': np.array(piece.centroid.coords[0]),
                     'hole': [q for s in open_stairs for q in parts_of(s.intersection(piece)) if q.area > 0.1]})

    # what the scan doesn't show, from what it shows next to it in the same arcade
    def nearest(among, k, at):
        near = min(((math.dist(p, at), n) for n, (a, p, _) in enumerate(among) if a == k), default=(NEAR, None))
        return among[near[1]][2] if near[0] < NEAR else None

    floors = [(r['arcade'], r['middle'], r) for r in rows if r['step'] is not None]
    measured_floors, floor_at = len(floors), lambda r, p: r['floor'][0] + float(r['floor'][1:] @ (p - r['origin']))
    for r in rows:
        other = r if r['step'] is not None else nearest(floors, r['arcade'], r['middle'])
        if other is None:   # a passage's is the street's then
            r['floor'] = r['street'] if r['passage'] else None
        elif r['street'] is not None:
            r['floor'] = r['street'] + [other['step'], 0, 0]
        else:   # it has no front: the floor beside it goes on
            r['floor'] = other['street'] + [other['step'] + float(other['street'][1:] @ (r['origin'] - other['origin'])), 0, 0]
        for o in r['openings']:
            if r['floor'] is None or (o[2] and o[2][0] - floor_at(r, (o[0] + o[1]) / 2) < HEADROOM):
                o[2] = None
    seen = [(r['arcade'], (o[0] + o[1]) / 2, (o[2][0] - floor_at(r, (o[0] + o[1]) / 2), o[2][1] / math.dist(o[0], o[1])))
            for r in rows for o in r['openings'] if o[2]]
    cm = lambda *v: [round(float(c), 2) for c in v]
    mm = lambda ring: [[round(float(c), 3) for c in p[:2]] for p in ring]
    out, drawn, left = [], set(), []
    usual = np.median([np.median([high for k, _, (high, _) in seen if k == p]) for p in {k for k, *_ in seen if k >= count}])
    guessed, in_scan = 0, len(seen)
    for r in rows:
        if r['passage'] and r['floor'] is not None and not nearest(seen, r['arcade'], r['middle']):   # one without a measure
            guessed += 1
            wide = max((math.dist(*o[:2]) for o in r['openings']), default=usual)
            seen.append((r['arcade'], r['middle'], (min(usual, max(2 * wide, LEAST)), 0)))
        if r['floor'] is None or not (other := nearest(seen, r['arcade'], r['middle'])):
            left.append(r)
            continue
        for o in r['openings']:
            if not o[2]:   # as high over the floor as the nearest
                middle, width = (o[0] + o[1]) / 2, math.dist(o[0], o[1])
                high, share = nearest(seen, r['arcade'], middle) or other
                o[2] = [floor_at(r, middle) + high, min(HIGHEST, share * width)]
        ceiling = max([o[2][0] for o in r['openings']] or [floor_at(r, r['middle']) + other[0]]) + CLEAR
        if ceiling - max(floor_at(r, np.array(c[:2])) for c in r['rings'][0]) < CORNER or any(
                abs(floor_at(r, p[:2]) - p[2]) > OFF_STREET for p in r['before']):
            left.append(r)
            continue
        own = [j for j in r['pillars'] if id(j) not in drawn]
        drawn.update(id(j) for j in own)
        out.append({'outline': [[[*p, c[2]] for p, c in zip(mm(ring), ring)] for ring in r['rings']],
                    'openings': [[*mm(o[:2]), *cm(*o[2])] for o in r['openings']],
                    'pillars': [mm(shapely.get_coordinates(p.exterior)[:-1]) for p in own],
                    'ceiling': round(ceiling, 2), 'floor': [round(float(r['floor'][0]), 2), *(round(float(v), 4) for v in r['floor'][1:])],
                    **({'passage': True} if r['passage'] else {}),
                    'hole': [mm(shapely.get_coordinates(q.exterior)[:-1]) for q in r['hole']]})
    # the cellars' doors
    fronts, doors = shapely.union_all(all_fronts), []
    scan_tree = cKDTree(points[:, :2])
    for s in stairs:
        if s in open_stairs or s.distance(fronts) > AT_FRONT:
            continue
        at = np.array(s.centroid.coords[0])
        p = points[scan_tree.query_ball_point(at, 4)]
        street = street_at(at)
        doors.append((s, street, *cellar(s, fronts, p[shapely.contains_xy(s.buffer(-0.1), p[:, 0], p[:, 1])], street)))
    measured = [d[3] for d in doors if d[3] is not None]
    steep = float(np.median(measured))
    lids = 0
    for s, street, up, top in doors:
        top = steep if top is None else top
        if top >= DOORS[0]:
            lids += 1
            out.append({'cellar': [cm(*c, street + u * top) for c, u in zip(shapely.get_coordinates(s.exterior)[:-1], up)], 'foot': round(street, 2)})
    print(f'{len(stairs)} stairs to the cellars: {len(open_stairs)} open, {len(doors)} with doors, {len(measured)} of them measured '
          f'({", ".join(f"{v:.2f}" for v in np.percentile(measured, (10, 50, 90)))} m high), {lids} drawn', file=sys.stderr)
    total = sum(len(r['openings']) for r in rows)
    print(f'{sum("passage" in r for r in out)} parts of {len(passages)} passages, {guessed} without a measure, as high as most ({usual:.2f} m); '
          f'left out: {[tuple(round(float(v)) for v in r["middle"]) for r in left if r["passage"]]}', file=sys.stderr)
    print(f'{len(rows) - len(left)} parts of {count} arcades and the passages, {len(left)} left out (up to {max((shapely.Polygon([c[:2] for c in r["rings"][0]]).area for r in left), default=0):.0f} m²); '
          f'{in_scan} of {total} openings and {measured_floors} floors measured, half of the ground points inside within {np.median(spread):.2f} m of them and nine in ten '
          f'within {np.percentile(spread, 90):.2f} m; {len(drawn)} pillars; {ways.intersection(all_of_it).length:.0f} of {ways.length:.0f} m of ways under arcades', file=sys.stderr)
    write_rows(OUT, out)
    write_index('arcades', {'all': {'parts': len(rows) - len(left), 'cellars': lids, 'openings': total, 'measured': in_scan, 'floors': measured_floors, 'pillars': len(drawn)}},
                {'sources': SOURCES}, replace=True)


if __name__ == '__main__':
    main()
