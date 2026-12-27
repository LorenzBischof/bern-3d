"""The street lamps' places: ewb's, the city's utility, which runs them.

ewb's map for reporting a broken lamp has a point for each light, to the metre, and a number (which doesn't tell the
lights of one mast from others): not what holds it, nor how high it is. What holds it is told from where it is
over the street:

- further than HUNG inside the carriageway's edge (the cadastral survey's) it hangs from a wire. Of OpenStreetMap's
  lamps in the city, all but a few of the 74 tagged as suspended are, and none of the 61 on a mast. In a street with
  buildings on both sides, no more than NARROW apart, one further than BETWEEN inside does too, as two lights on a
  wire do in the old town. The wire goes square to the street, on each side to the first building within WIRE, else
  to a mast at the carriageway's edge. Where nothing holds it that way (over a junction) it goes the shortest way
  that is held; where none is (on a square) the lamp stands where it is;
- less far inside, it is the head of a mast that stands at the edge, so the lamp is moved there;
- in a building it lights an arcade or a passage, which the city's buildings don't have, and is left out, but
  for one less than AT_WALL inside, which is on the wall.

The channels of the old town's stream, narrower than CHANNEL, are part of the carriageway they run in. Lamps
closer than APART are one with more than one head."""
import json, math, sys

import numpy as np
import shapely
from scipy.spatial import cKDTree

from swissdata import fetch

URL = 'https://www.ewb.ch/global/wGlobal/scripts/beleuchtungen-stoerungen/data/leuchten.json'
PAGE = 'https://www.ewb.ch/angebot/aues-fuer-baern/oeffentliche-beleuchtung/defekte-beleuchtung-melden.php'
SOURCE = {'url': PAGE, 'licence': '© Energie Wasser Bern (ewb): the lights on its map for reporting a broken one, for which it '
                                  'names no terms of use'}
FEWEST = 10000    # lights: with fewer the file isn't what it was (it has 17,500)
APART = 2.0       # m
HUNG = 2.7        # m
BETWEEN = 2.0     # m
NARROW = 20.0     # m
AT_WALL = 1.0     # m
WIRE = 20.0       # m from the light to what holds the wire, at most
MAST = 0.4        # m from the carriageway's edge to a mast
CHANNEL = 1.5     # m
CLEAR = 0.3       # m from a wall to a lamp's pole
CROWD = 25.0      # m: the lamps nearer than this share the light
ALONE = 1.3       # what they add up to, by nearness, at most at full light
SHED = 40.0       # m²: no wire is fixed to a smaller building
KNOWN = 10.0      # m from one of OpenStreetMap's lamps to ewb's light that is the same


def lights():
    """ewb's lights, (n, 2) in LV95."""
    data = json.loads(fetch(URL, 'ewb-leuchten.json').read_text(encoding='utf-8-sig'))
    if data['crs']['properties']['name'] != 'EPSG:2056' or len(data['features']) < FEWEST:
        sys.exit(f'{URL}: not the lights as they were, look what has changed')
    return np.array([f['geometry']['coordinates'][:2] for f in data['features']], float)


def merged(points):
    """Which of the points to keep: those without an earlier one kept within APART."""
    near = cKDTree(points).query_ball_point(points, APART)
    kept = np.zeros(len(points), bool)
    for i, others in enumerate(near):
        kept[i] = not any(kept[j] for j in others if j < i)
    return kept


class Streets:
    """The survey's carriageways and buildings in a box."""

    def __init__(self, areas):
        """`areas`: (kind, rings) as survey.objects has them."""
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
        edges = []
        for line in shapely.get_parts(shapely.boundary(self.parts)):
            c = shapely.get_coordinates(line)
            edges.append(shapely.linestrings(np.stack([c[:-1], c[1:]], 1)))
        self.edges = np.concatenate(edges)
        self.kerbs = shapely.STRtree(self.edges)

    def kerb(self, p):
        """How far inside a carriageway the point is (0 outside) and the nearest point of its edge."""
        point = shapely.Point(p)
        if not len(self.roads.query(point, 'intersects')):
            return 0, None
        x, y = shapely.get_coordinates(shapely.shortest_line(self.edges[self.kerbs.nearest(point)], point))[0]
        return math.dist(p, (x, y)), (x, y)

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
        return p

    def held(self, p, way):
        """How far from p in the direction `way` (a unit vector) a wire is held: at a building, as (m, False), else
        at a mast, (m, True), or None."""
        ray = shapely.LineString((p, (p[0] + way[0] * WIRE, p[1] + way[1] * WIRE)))
        point = shapely.Point(p)
        far = [point.distance(shapely.intersection(ray, self.buildings[i])) for i in self.walls.query(ray, 'intersects')
               if self.buildings[i].area >= SHED]
        if far:
            return min(far), False
        far = [point.distance(shapely.intersection(ray, self.edges[i])) for i in self.kerbs.query(ray, 'intersects')]
        return (min(far) + MAST, True) if far else None

    def wire(self, p, way):
        """The wire over p: its direction, `way` if it is held on both sides that way, and what holds it there and
        on the other side (`held`); or None."""
        across = lambda way: (way, self.held(p, way), self.held(p, (-way[0], -way[1])))
        if way and all(found := across(way)):
            return found
        turned = (across((math.cos(k * math.pi / 18), math.sin(k * math.pi / 18))) for k in range(18))
        return min((w for w in turned if all(w)), key=lambda w: w[1][0] + w[2][0], default=None)


def places(points, streets, facing):
    """The lamps for ewb's lights: (east, north, wire), the wire None or as Streets.wire has it. `facing(e, n)`
    is the direction square to the street there, a unit vector, or None without one. Prints how many of each."""
    found, moved, inside = [], 0, 0
    for p in map(tuple, points.tolist()):
        at = streets.off_walls(p)
        if at is None:
            inside += 1
            continue
        depth, edge = streets.kerb(at)
        wire = streets.wire(at, facing(*at)) if depth > BETWEEN else None
        if wire and depth <= HUNG:
            _, (ahead, mast), (behind, other) = wire
            if mast or other or ahead + behind > NARROW:
                wire = None
        if 0 < depth <= HUNG and not wire:
            # onto the sidewalk, but not into a wall that stands at the edge
            step = 1 + MAST / depth
            at = streets.off_walls((at[0] + (edge[0] - at[0]) * step, at[1] + (edge[1] - at[1]) * step)) or at
            moved += 1
        found.append((*at, wire))
    lamps = [lamp for lamp, keep in zip(found, merged([lamp[:2] for lamp in found])) if keep] if found else []
    print(f'{len(points)} lights of ewb: {inside} in a building, {moved} moved to the edge, {len(lamps)} lamps, '
          f'{sum(wire is not None for *_, wire in lamps)} of them hung', file=sys.stderr)
    return lamps


def shares(points):
    """How much of a lamp's usual light each gives: less where there are others round it, as where many hang close
    together each is weaker. A guess, for a street about as bright as where they are a usual 25 m apart."""
    others = [np.maximum(0, 1 - np.hypot(*(points[near] - p).T) / CROWD).sum() for p, near in
              zip(points, cKDTree(points).query_ball_point(points, CROWD))]
    return np.minimum(1, ALONE / np.array(others))


def missing(known, points):
    """Of the lamps `known` (east, north, ...), those without one of ewb's lights within KNOWN."""
    far = cKDTree(points).query([k[:2] for k in known])[0] if known else []
    return [k for k, d in zip(known, far) if d > KNOWN]
