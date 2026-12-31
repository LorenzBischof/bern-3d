"""The street lamps' places: ewb's, the city's utility, which runs them.

ewb's map for reporting a broken lamp has a point for each light, to the metre, and a number, AO_P11863_L02: the lights
with the same P are on one mast or, in a line across the street, on one wire, as the aerial photo shows on the
Papiermuehlestrasse. Not what holds it, nor how high it is. That is told from where it is over the street:

- further than HUNG inside the carriageway's edge (the cadastral survey's) it hangs from a wire. Of OpenStreetMap's
  lamps in the city, all but a few of the 74 tagged as suspended are, and none of the 61 on a mast. In a street with
  buildings on both sides, no more than NARROW apart, one further than BETWEEN inside does too, as two lights on a
  wire do in the old town. The wire goes square to the street, on each side to the first building within WIRE, else
  to a mast at the carriageway's edge. Where nothing holds it that way (over a junction) it goes the shortest way
  that is held; where none is (on a square) the lamp stands where it is. It goes over a median narrower than
  MEDIAN;
- less far inside, it is the head of an arm on a mast beside the carriageway (`foot`), or on a building that stands there;
- in a building it lights an arcade or a passage from a ceiling nobody measured, and is left out, but for
  one less than AT_WALL inside, which is on the wall;
- in an underpass it is on what goes through (`below`), and is left out where only the street on top is drawn.

On a street's bridge (`on_deck`) the survey's land cover is that of what lies below, so there the bridge's outline
stands for the carriageway (`Deck`): a light over its middle hangs between masts at its sides, as the wires over the
Monbijoubruecke and the Lorrainebruecke do in the aerial photo, and one at its side is on a mast there.

Lamps with numbers of their own hang on one wire too where theirs would be next to each other, as over the old
town's streets. A mast's head reaches square over the street it stands at (`Streets.reaches`), but where
that has no carriageway that way, as OpenStreetMap's line is off or another street's, over the nearest one (`Streets.towards`).

No source says where a mast stands. The city's rule for the traffic signals' (Handbuch Lichtsignalanlagen V 2.1, 11.2): FRONT
from the kerb where 2 m stay free to walk behind it, else at the sidewalk's back. A lamp's pole is too thin for the scan
to show most of them, but over all lamps together its unclassified points 2 to 5.5 m up, less those 4 m further along the
street, show that this is so for the lamps too: at the back of the sidewalks up to BROAD, some FRONT from the kerb of
wider ones, though the masts of wires are at the back of these too. Without a sidewalk they are MAST from the edge, and
right under a light less than UPRIGHT inside, as under those beside the carriageway. None stands in one of the survey's
walls: it is CLEAR in front of it.

The channels of the old town's stream, narrower than CHANNEL, are part of the carriageway they run in. Lamps
closer than APART, or those with the same P than HEADS, are one with more than one head."""
import json, math, re, sys
from collections import defaultdict

import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from swissdata import fetch

URL = 'https://www.ewb.ch/global/wGlobal/scripts/beleuchtungen-stoerungen/data/leuchten.json'
PAGE = 'https://www.ewb.ch/angebot/aues-fuer-baern/oeffentliche-beleuchtung/defekte-beleuchtung-melden.php'
SOURCE = {'url': PAGE, 'licence': '© Energie Wasser Bern (ewb): the lights on its map for reporting a broken one, for which it '
                                  'names no terms of use'}
FEWEST = 10000    # lights: with fewer the file isn't what it was (it has 17,500)
APART = 2.0       # m
HEADS = 3.0       # m
HUNG = 2.7        # m
BETWEEN = 2.0     # m
NARROW = 20.0     # m
AT_WALL = 1.0     # m
WIRE = 20.0       # m from the light to what holds the wire, at most
MAST = 0.6        # m from the carriageway's edge to a mast where there is no sidewalk
SIDE = 0.4        # m from a bridge's side to a mast on it
WALK = 1.0        # m: what is narrower is no sidewalk
FAR_WALK = 9.0    # m: nor is a mast looked for further back
BROAD = 2.8       # m: on a sidewalk no wider than this a mast is at the back
FRONT = 0.85      # m from the kerb to a mast on a wider one
UPRIGHT = 0.7     # m
BACK = 0.2        # m from a sidewalk's back to a mast
CHANNEL = 1.5     # m
MEDIAN = 4.0      # m
ACROSS = 0.8      # the cosine between a wire over several lamps and the direction square to the street, at least
BESIDE = 2.0      # m a lamp is from the line of the others on its wire, at most
ALIKE = 0.9       # the cosine between the wires of two lamps that hang on one, at least
FACES = 4.0       # m from a mast to the carriageway it lights, at most: a sidewalk's width
ON = 1.0          # m of carriageway between a mast and the middle of the street it lights, at least
EDGE = 1.0        # m round a bridge's outline that a light on it can be, as the lights are to the metre
ALONG = 0.7       # the cosine between a bridge's side and its street, at least: its ends lie across
CLEAR = 0.3       # m from a wall to a lamp's pole
CROWD = 4.2       # times a lamp's height: the lamps nearer than this share the light
STREET = 150.0    # m along which lamps are as high as each other
ALIKE_LAMPS = 5   # the nearest ones that tell a lamp's height
ALONE = 1.3       # what they add up to, by nearness, at most at full light
SHED = 40.0       # m²: no wire is fixed to a smaller building
# Over the Wankdorfplatz ewb's map has only the lights of the roundabout under it. The aerial photo (SWISSIMAGE) shows a net of
# wires with 21 square lamps, in 5 rows of 5 without the corners: the middle one and the steps along a row and to the next, m
NET = (2602243.8, 1201534.9), (10.18, -5.36), (-5.18, -10.21)
KNOWN = 10.0      # m from one of OpenStreetMap's lamps to ewb's light that is the same


def lights():
    """ewb's lights, (n, 2) in LV95, and the P of each, or a number of its own where it has none."""
    data = json.loads(fetch(URL, 'ewb-leuchten.json').read_text(encoding='utf-8-sig'))
    if data['crs']['properties']['name'] != 'EPSG:2056' or len(data['features']) < FEWEST:
        sys.exit(f'{URL}: not the lights as they were, look what has changed')
    found = [re.search(r'P(\d+)', f['properties']['NUMMER']) for f in data['features']]
    return (np.array([f['geometry']['coordinates'][:2] for f in data['features']], float),
            np.array([int(m[1]) if m else -2 * i - 1 for i, m in enumerate(found)]))


def below(points, numbers, covers, tunnels, streets):
    """Which lights are in an underpass: under one of the `covers` (the survey's outlines of tunnels) those nearer to one
    of the `tunnels` (lines) than to one of the `streets` on top. The numbers of an underpass's lights follow each other,
    so a series under one cover is below if at least half of it is."""
    found = np.zeros(len(points), bool)
    if not (len(tunnels) and len(streets)):
        return found
    at = shapely.points(points)
    far = lambda lines: shapely.STRtree(lines).query_nearest(at, return_distance=True, all_matches=False)[1]
    under, tree = far(tunnels) < far(streets), shapely.STRtree(at)
    for cover in covers:
        inside = tree.query(cover, 'intersects')
        inside = inside[np.argsort(numbers[inside])]
        for series in np.split(inside, np.flatnonzero(np.diff(numbers[inside]) > 1) + 1):
            if 2 * under[series].sum() >= len(series):
                found[series] = True
    return found


def on_deck(points, numbers, outlines, decked, others):
    """Which lights are on a street's bridge: the number of its outline for each, or -1. A line of the streets on bridges
    (`decked`) belongs to the outline it is longest in, the first of those alike. Of the lights in one, those nearer to
    its lines than to one of the `others` are on it, a series of numbers at a time as in `below`: at a bridge's side a path
    below is often nearer than the middle of the street on it. Also each outline's lines."""
    lines, tree = defaultdict(list), shapely.STRtree(outlines)
    for line in decked:
        near = np.sort(tree.query(line, 'intersects'))
        if len(near) and (within := shapely.length(shapely.intersection([outlines[k] for k in near], line))).max() > 0:
            lines[int(near[np.argmax(np.round(within, 3))])].append(line)
    found = np.full(len(points), -1)
    for k, own in sorted(lines.items()):
        free = found < 0
        on = below(points[free], numbers[free], [shapely.buffer(outlines[k], EDGE)], own, others)
        found[np.flatnonzero(free)[on]] = k
    return found, lines


def merged(points):
    """Which of the points to keep: those without an earlier one kept within APART."""
    near = cKDTree(points).query_ball_point(points, APART)
    kept = np.zeros(len(points), bool)
    for i, others in enumerate(near):
        kept[i] = not any(kept[j] for j in others if j < i)
    return kept


def pieces(areas):
    """The edges of the areas, each a line of two points."""
    edges = []
    for line in shapely.get_parts(shapely.boundary(areas)):
        c = shapely.get_coordinates(line)
        edges.append(shapely.linestrings(np.stack([c[:-1], c[1:]], 1)))
    return np.concatenate(edges)


class Streets:
    """The survey's carriageways, buildings and walls in a box."""

    def __init__(self, areas, walls=()):
        """`areas`: (kind, rings) as survey.objects has them; `walls`: those that stand free or hold a slope, as polygons."""
        self.fences = shapely.STRtree(shapely.get_parts(shapely.union_all(walls)))
        shapes = lambda kind: [shapely.make_valid(shapely.Polygon(rings[0], [r for r in rings[1:] if len(r) >= 4]))
                               for k, rings in areas if k == kind and len(rings[0]) >= 4]
        # touching ones as one, as a wall between two is not where a street begins
        self.buildings = shapely.get_parts(shapely.union_all(shapely.set_precision(np.array(shapes('Gebaeude')), 0.001)))
        self.walls = shapely.STRtree(self.buildings)
        channels = [a for a in shapes('Gewaesser_fliessendes') if 2 * a.area < CHANNEL * a.length]
        # as one, so that the seams between two of its areas are no edges
        road = shapely.union_all(shapely.set_precision(np.array(shapes('Strasse_Weg') + channels), 0.001))
        self.parts = shapely.get_parts(road)
        self.roads = shapely.STRtree(self.parts)
        self.edges = pieces(self.parts)
        self.kerbs = shapely.STRtree(self.edges)
        walks = np.array(shapes('Trottoir'))
        self.sidewalks = shapely.get_parts(shapely.union_all(shapely.set_precision(walks, 0.001)))
        self.walks = shapely.STRtree(self.sidewalks)

    def walk(self, edge, ray):
        """How wide the sidewalk is that begins at the carriageway's edge, along the ray from there: 0 without one, infinite if it
        doesn't end on it."""
        start = shapely.line_interpolate_point(ray, WALK / 2)
        rest = shapely.LineString((start, ray.coords[-1]))
        for i in self.walks.query(start, 'intersects'):
            end = shapely.intersection(rest, shapely.boundary(self.sidewalks[i]))
            return math.inf if end.is_empty else shapely.Point(edge).distance(end)
        return 0

    def foot(self, edge, way, arm=False):
        """How far from the carriageway's edge a mast, of a wire or of an `arm`, stands in the direction `way` (a unit vector), away
        from the carriageway, and whether it stands: else what it would hold is on the wall there."""
        ray = shapely.LineString((edge, (edge[0] + way[0] * FAR_WALK, edge[1] + way[1] * FAR_WALK)))
        wide = self.walk(edge, ray)
        if wide < WALK:   # and in the middle of a median that is too narrow
            off = min([MAST, *(cut / 2 for cut in self.cuts(edge, ray) if cut > 0.05)])
        else:
            off = FRONT if wide == math.inf or arm and wide > BROAD else wide - BACK
        wall = self.wall(edge, ray)
        # a mast stands in front of a wall, on the carriageway where that goes up to it
        fences = [self.fences.geometries[i] for i in self.fences.query(ray, 'intersects')]
        fence = min((shapely.Point(edge).distance(shapely.intersection(ray, f)) for f in fences), default=math.inf)
        if fence < min(off + CLEAR, wall):
            if fence < 0.01:   # the carriageway's edge itself can be in the wall
                back = shapely.LineString((edge, (edge[0] - way[0] * AT_WALL * 3, edge[1] - way[1] * AT_WALL * 3)))
                fence = -max(shapely.length(shapely.intersection(back, f)) for f in fences)
            return fence - CLEAR, True
        return (off, True) if wall > off + CLEAR else (wall, False)

    def wall(self, p, ray):
        """How far from its start p the ray meets a building that can hold a wire."""
        point = shapely.Point(p)
        return min((point.distance(shapely.intersection(ray, self.buildings[i])) for i in self.walls.query(ray, 'intersects')
                    if self.buildings[i].area >= SHED), default=math.inf)

    def ahead(self, p, way):
        """How far in the direction `way` the middle of the carriageway is that p is on, negative the other way."""
        side = lambda sign: min(self.cuts(p, shapely.LineString((p, (p[0] + sign * way[0] * 2 * WIRE, p[1] + sign * way[1] * 2 * WIRE)))),
                                default=2 * WIRE)
        return (side(1) - side(-1)) / 2

    def kerb(self, p):
        """How far inside a carriageway the point is (0 outside) and the nearest point of its edge."""
        point = shapely.Point(p)
        if not len(self.roads.query(point, 'intersects')):
            return 0, None
        x, y = shapely.get_coordinates(shapely.shortest_line(self.edges[self.kerbs.nearest(point)], point))[0]
        return math.dist(p, (x, y)), (x, y)

    def towards(self, p):
        """The direction from a mast to the carriageway it stands at, square to its edge, a unit vector, and how far the
        middle of that is; or None further than FACES from one."""
        point = shapely.Point(p)
        near = self.kerbs.query_nearest(point, max_distance=FACES, all_matches=False)
        if not len(near):
            return None
        x, y = shapely.get_coordinates(shapely.shortest_line(self.edges[near[0]], point))[0]
        off = math.dist(p, (x, y))
        if off < 0.01:
            return None
        inside = len(self.roads.query(point, 'intersects')) > 0
        sign = 1 if inside else -1
        way = sign * (p[0] - x) / off, sign * (p[1] - y) / off
        # across it from just inside the edge
        start = x + way[0] * 0.01, y + way[1] * 0.01
        ray = shapely.LineString((start, (x + way[0] * 2 * WIRE, y + way[1] * 2 * WIRE)))
        return way, min(self.cuts(start, ray), default=2 * WIRE) / 2 - sign * off

    def cuts(self, p, ray):
        """How far from its start p the ray meets edges of the carriageways."""
        point = shapely.Point(p)
        return [point.distance(cut) for i in self.kerbs.query(ray, 'intersects')
                if not (cut := shapely.intersection(ray, self.edges[i])).is_empty]

    def reaches(self, p, way, off):
        """Whether the way from a mast to a street's middle, `off` m in the direction `way`, goes over its carriageway: all of it
        but FACES at most, and at least ON of it."""
        reach = max(off, SIDE + 2 * ON)   # past a line drawn close to the mast
        line = shapely.LineString((p, (p[0] + way[0] * reach, p[1] + way[1] * reach)))
        # from edge to edge, as the carriageways of the city are one large area
        cuts = np.unique([0, line.length, *self.cuts(p, line)])
        middles = shapely.line_interpolate_point(line, (cuts[1:] + cuts[:-1]) / 2)
        over = sum(d for d, middle in zip(np.diff(cuts), middles) if len(self.roads.query(middle, 'intersects')))
        return over >= ON and line.length - over <= FACES

    def off_walls(self, p):
        """The point, or the one CLEAR of the building it is in or beside; None deeper in one than AT_WALL."""
        point = shapely.Point(p)
        for i in self.walls.query(point, 'dwithin', CLEAR):
            wall = shapely.boundary(self.buildings[i])
            inside = shapely.contains_xy(self.buildings[i], *p)
            depth = wall.distance(point)
            if inside and depth > AT_WALL:
                return None
            x, y = shapely.get_coordinates(shapely.shortest_line(wall, point))[0]
            if depth > 1e-6:
                step = (-CLEAR if inside else CLEAR) / depth
                p = (x + (p[0] - x) * step, y + (p[1] - y) * step)
                point = shapely.Point(p)
        return self.off_fences(p)

    def off_fences(self, p):
        """The point, or the one CLEAR of the wall that it is in, towards the carriageway if that leads out of it."""
        point = shapely.Point(p)
        for i in self.fences.query(point, 'intersects'):
            wall = self.fences.geometries[i]
            near = self.kerbs.query_nearest(point, max_distance=FACES, all_matches=False)
            for to in [*self.edges[near], shapely.boundary(wall)]:
                x, y = shapely.get_coordinates(shapely.shortest_line(to, point))[0]
                if (far := math.dist(p, (x, y))) < 0.01:
                    continue
                way = (x - p[0]) / far, (y - p[1]) / far
                reach = far + CLEAR
                inside = shapely.length(shapely.intersection(wall, shapely.LineString((p, (p[0] + way[0] * reach, p[1] + way[1] * reach)))))
                out = p[0] + way[0] * (inside + CLEAR), p[1] + way[1] * (inside + CLEAR)
                if not shapely.contains_xy(wall, *out):
                    return out
        return p

    def held(self, p, way):
        """How far from p in the direction `way` (a unit vector) a wire is held: at a building, as (m, False), else
        at a mast, (m, True), or None."""
        ray = shapely.LineString((p, (p[0] + way[0] * WIRE, p[1] + way[1] * WIRE)))
        point = shapely.Point(p)
        if (wall := self.wall(p, ray)) < math.inf:
            return wall, False
        far = np.unique(np.round([point.distance(shapely.intersection(ray, self.edges[i]))
                                  for i in self.kerbs.query(ray, 'intersects')], 3))
        if not len(self.roads.query(point, 'intersects')):
            far = np.array([0, *far])   # beside a carriageway: as at its edge
        if not len(far):
            return None
        k = 0   # every other edge is where the carriageway begins again
        while k + 2 < len(far) and far[k + 1] - far[k] < MEDIAN:
            k += 2
        far = float(far[k])
        off, stands = self.foot((p[0] + way[0] * far, p[1] + way[1] * far), way)
        return max(far + off, 0.01), stands

    def arm(self, p, depth, edge):
        """What holds a lamp `depth` m inside the carriageway from beside it: as `wire` has it, but None ahead. The direction is
        from the mast or the wall to the lamp. None where the mast is under it."""
        way = (p[0] - edge[0]) / depth, (p[1] - edge[1]) / depth
        ray = shapely.LineString((edge, (edge[0] - way[0], edge[1] - way[1])))
        off, stands = self.foot(edge, (-way[0], -way[1]), True)
        if stands and (depth + off < 0.05 or depth < UPRIGHT and self.walk(edge, ray) < WALK):
            return None
        return way, None, (depth + off, stands)

    def wire(self, p, way):
        """The wire over p: its direction, `way` if it is held on both sides that way, and what holds it there and
        on the other side (`held`); or None."""
        across = lambda way: (way, self.held(p, way), self.held(p, (-way[0], -way[1])))
        if way and all(found := across(way)):
            return found
        turned = (across((math.cos(k * math.pi / 18), math.sin(k * math.pi / 18))) for k in range(18))
        return min((w for w in turned if all(w)), key=lambda w: w[1][0] + w[2][0], default=None)


class Deck(Streets):
    """A bridge's deck in place of a carriageway: its masts stand inside the outline, at its sides."""

    def __init__(self, outline, lines):
        """`lines`: the streets on it."""
        self.buildings, self.walls = np.array([]), shapely.STRtree([])
        self.fences = shapely.STRtree([])
        self.parts = shapely.get_parts(outline)
        self.roads = shapely.STRtree(self.parts)

        def unit(line):
            a, b = shapely.get_coordinates(line)
            return (b - a) / math.dist(a, b)

        edges, tree = [e for e in pieces(self.parts) if e.length], shapely.STRtree(lines)
        sides = [e for e in edges if abs(unit(e) @ unit(lines[tree.nearest(e)])) > ALONG]
        self.edges = np.array(sides or edges)
        self.kerbs = shapely.STRtree(self.edges)

    def walk(self, edge, ray):
        return 0

    def foot(self, edge, way, arm=False):
        return -SIDE, True

    def onto(self, p):
        """The point, or the one SIDE inside the side it is at or outside of."""
        if self.kerb(p)[0] >= SIDE:
            return p
        point = shapely.Point(p)
        x, y = shapely.get_coordinates(shapely.shortest_line(self.edges[self.kerbs.nearest(point)], point))[0]
        inner = shapely.buffer(shapely.union_all(self.parts), -SIDE)
        if inner.is_empty:
            return x, y
        return tuple(shapely.get_coordinates(shapely.shortest_line(inner, shapely.Point(x, y)))[0].tolist())


def hung(wire):
    """Whether what holds a lamp is a wire, not an arm or its own pole."""
    return bool(wire and wire[1])


def heads(points):
    """The points with those closer than HEADS to one another as one, in their middle, in the order along their line, and
    the direction of that, a unit vector or None for one point."""
    middle = points.mean(0)
    way = np.linalg.svd(points - middle, full_matrices=False)[2][0]
    points = points[np.argsort((points - middle) @ way, kind='stable')]
    lamps = [[points[0]]]
    for p in points[1:]:
        if math.dist(p, lamps[-1][-1]) < HEADS:
            lamps[-1].append(p)
        else:
            lamps.append([p])
    return [tuple(np.mean(lamp, 0).tolist()) for lamp in lamps], tuple(way.tolist()) if len(lamps) > 1 else None


def row(lamps, way, streets, facing, least=HUNG):
    """The lamps of one number, in turn along `way`, on one wire: (east, north, wire) for each, the wire going to the
    next lamp, and at both ends to what holds it. None where they don't hang so: no more than `least` inside a carriageway, along
    the street, too far apart, off one line, with a building between or with nothing to hold the wire."""
    deepest = max(lamps, key=lambda p: streets.kerb(p)[0])
    square = facing(*deepest)
    if streets.kerb(deepest)[0] <= least or square is None or abs(square[0] * way[0] + square[1] * way[1]) < ACROSS:
        return None
    if square[0] * way[0] + square[1] * way[1] < 0:   # towards the middle of the street, as for one lamp
        lamps, way = lamps[::-1], (-way[0], -way[1])
    # on their line: they are to the metre
    middle = np.mean(lamps, 0)
    along = (lamps - middle) @ way
    at = middle + np.outer(along, way)
    if np.diff(along).max() > 2 * WIRE or np.hypot(*(lamps - at).T).max() > BESIDE or len(
            streets.walls.query(shapely.LineString(at), 'intersects')):
        return None
    at = at.tolist()
    behind, ahead = streets.held(at[0], (-way[0], -way[1])), streets.held(at[-1], way)
    if not (behind and ahead):
        return None
    to = [(d, False) for d in np.diff(along).tolist()] + [ahead]
    return [(*p, (way, to[k], (0, False) if k else behind)) for k, p in enumerate(at)]


def beside(a, b):
    """Whether the wires of two lamps (east, north, wire, row) are one: each lamp on the other's wire, or no more than BESIDE
    from it."""
    (e, n, (way, *_), _), (e2, n2, (way2, *_), _) = a, b
    if abs(way[0] * way2[0] + way[1] * way2[1]) < ALIKE:
        return False
    de, dn = e2 - e, n2 - n
    for (e_, n_), ((ahead, _), (behind, _)), sign in ((way, a[2][1:], 1), (way2, b[2][1:], -1)):
        along = sign * (de * e_ + dn * n_)
        if abs(de * n_ - dn * e_) > BESIDE or not -behind < along < ahead:
            return False
    return True


def joined(lamps, streets):
    """The lamps with one wire for those that hang on wires next to each other, where `row` finds one for them."""
    on_wire = [i for i, lamp in enumerate(lamps) if hung(lamp[2])]
    if len(on_wire) < 2:
        return lamps
    pairs = [(a, b) for a, b in cKDTree([lamps[i][:2] for i in on_wire]).query_pairs(2 * WIRE)
             if beside(lamps[on_wire[a]], lamps[on_wire[b]]) or lamps[on_wire[a]][3] is not None and lamps[on_wire[a]][3] == lamps[on_wire[b]][3]]
    a, b = np.array(pairs, int).reshape(-1, 2).T
    _, group = connected_components(coo_matrix((np.ones(len(a)), (a, b)), (len(on_wire), len(on_wire))), False)
    out = dict(enumerate(lamps))
    for g in range(group.max() + 1):
        members = [on_wire[k] for k in np.flatnonzero(group == g)]
        names = {lamps[i][3] for i in members}
        if len(members) < 2 or len(names) == 1 and None not in names:
            continue
        spots, way = heads(np.array([lamps[i][:2] for i in members]))
        if way and (on_one := row(spots, way, streets, lambda *_: lamps[members[0]][2][0], 0)):
            for i in members:
                del out[i]
            out.update({(g, k): (*lamp, f'joined {g}') for k, lamp in enumerate(on_one)})
    return list(out.values())


def places(points, numbers, streets, facing):
    """The lamps for ewb's lights: (east, north, wire, row), the wire None or as Streets.wire or Streets.arm has it, the row the same
    for the lamps on one wire, or None. `facing(e, n)` is the direction square to the street there, a unit vector, or
    None without one."""
    masts, found = defaultdict(list), []
    for p, number in zip(map(tuple, points.tolist()), numbers.tolist()):
        if at := streets.off_walls(p):
            masts[number].append(at)
    single = []
    for number, lights in masts.items():
        lamps, way = heads(np.array(lights))
        if way and (on_one := row(lamps, way, streets, facing)):
            found += [(*lamp, number) for lamp in on_one]
        else:
            single += lamps
    # after the rows, so that of a single lamp and one on a wire close together the single one goes
    for at in single:
        depth, edge = streets.kerb(at)
        wire = streets.wire(at, facing(*at)) if depth > BETWEEN else None
        if wire and depth <= HUNG:
            _, (ahead, mast), (behind, other) = wire
            if mast or other or ahead + behind > NARROW:
                wire = None
        if 0 < depth <= HUNG and not wire:
            wire = streets.arm(at, depth, edge)
        found.append((*at, wire, None))
    kept = merged([lamp[:2] for lamp in found]) if found else []
    lamps = [lamp for lamp, keep in zip(found, kept) if keep or lamp[3] is not None]
    return joined(lamps, streets)


def net():
    """The lamps of the NET, as `places` has them, each row on one wire. What holds the net, four large masts away from the
    street, is not drawn."""
    (e, n), step, next_row = NET
    length = math.hypot(*step)
    way = step[0] / length, step[1] / length
    lamps = []
    for k in range(-2, 3):
        end = 1 if abs(k) == 2 else 2
        for i in range(-end, end + 1):
            # the last one's wire ends at it, but not at 0, which is a lamp on a pole
            ahead = length if i < end else 0.3
            lamps.append((e + i * step[0] + k * next_row[0], n + i * step[1] + k * next_row[1], (way, (ahead, False), (0, False)), f'net {k}'))
    return lamps


def shares(points, heights):
    """How much of a lamp's usual light each gives: less where there are others round it, as where many hang close
    together each is weaker. A guess, for a street about as bright as where they are a usual 25 m apart."""
    crowd = CROWD * heights   # the higher a lamp, the further its light
    others = [np.maximum(0, 1 - np.hypot(*(points[near] - p).T) / reach).sum() for p, reach, near in
              zip(points, crowd, cKDTree(points).query_ball_point(points, crowd))]
    return np.minimum(1, ALONE / np.array(others))


def missing(known, points):
    """Of the lamps `known` (east, north, ...), those without one of ewb's lights within KNOWN."""
    far = cKDTree(points).query([k[:2] for k in known])[0] if known else []
    return [k for k, d in zip(known, far) if d > KNOWN]


def likely(points, kinds, heights):
    """The height of each of the lamps (n, 2): its own of `heights`, or where that is NaN the median of the ALIKE_LAMPS
    nearest of its kind within STREET if there are two, else that of its kind, or of all if none of its kind has one."""
    out, known = heights.copy(), np.isfinite(heights)
    for kind in np.unique(kinds):
        own = kinds == kind
        seen, rest = np.flatnonzero(own & known), np.flatnonzero(own & ~known)
        if not len(seen):
            seen = np.flatnonzero(known)
        _, near = cKDTree(points[seen]).query(points[rest], ALIKE_LAMPS, distance_upper_bound=STREET)
        around = np.append(heights[seen], np.nan)[near]   # what isn't there has the number after the last
        enough = np.isfinite(around).sum(1) >= 2
        out[rest] = np.median(heights[seen])
        out[rest[enough]] = np.nanmedian(around[enough], axis=1)
    return out
