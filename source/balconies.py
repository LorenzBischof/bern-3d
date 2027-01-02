"""The balconies as they were surveyed and scanned, into tiles/balconies.json: a line for each outline, from which the build makes
their floors and railings (build/balconies.mjs).

    nix develop -c python3 source/balconies.py

- The cadastral survey (source/survey) has the outlines of the larger ones, as it has canopies, porches and terraces, all as uebriger_Gebaeudeteil: one
  outline for all the storeys of a stack. Which balconies it has is in the federal guideline "Detaillierungsgrad in der
  amtlichen Vermessung, Einzelobjekte", 4.3.1.2.
- The laser scan (swissSURFACE3D) tells them apart. Its points lie close together on each floor, seen from above or in from the side.
  Two floors or more, a storey apart, are balconies (`stack`). A railing round the highest, or a single one, tells it from a roof.
- The buildings (tiles/made/buildings) have the roofs over them already, and so what is at a roof's height isn't drawn again.

A row has, in LV95 m and heights above the sea:
  egid      the building's that it is at, 0 where that has none
  outline   its rings, the outer first, their corners each with 1 where the side to the next one is open, 0 where it is at a house
  floors    the heights of its floors, from the lowest
  roof      true where the last of these is a roof, without a railing: over balconies, or a canopy by itself

A floor that the scan doesn't show between two that it does is put between them; none is added above or below. It reads the scan's whole point
clouds, so it takes some minutes."""
import collections, sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely

from arcades import surveyed
from pack import ROOF, unpack
from scan import GROUND, las_points, scan_item
from survey import SOURCE as SURVEY
from swissdata import MADE, TILES, fetch, write_index, write_rows

OUT = TILES / 'balconies.json'
KIND = 'uebriger_Gebaeudeteil'
AT_HOUSE = 0.1       # m from a house's outline, or 1/10 of the area in it: at the house, and outside of it
SMALLEST = 1.5       # m²
OVERLAP = 0.1        # m² of two outlines that lie over each other
DEPTH = (0.6, 6)     # m, an outline's (twice its area over its length, for a long one): less is a ledge, more a hall's canopy or a terrace
EDGE = 0.3           # m inside the open sides, where the points are a floor's and not a railing's
FLAT = 0.08          # m above and below a floor that its points are
STOREY = (2.5, 3.7)  # m from floor to floor
POINTS = 4           # on a floor at least, SHARE on a m² of it, and DENSER times as many as the heights round it have
SHARE = 0.15
MANY = 15            # points on a floor: more don't make it surer
DENSER = 3
TWO = 1.5            # m over the ground that the lower of only two floors is
LOWEST = 0.5         # m over the ground: lower is a terrace, which the ground has
SINGLE = (2.1, 12)   # m, the same for a single floor
SINGLE_SHARE = 0.5   # of the points over the ground that are on it
HEADROOM = 1.9       # m from a floor to the roof over it
DRAWN = 0.6          # m from a roof of the buildings' to what is the same
AT_WALL = 0.35       # m from the outline's open sides that the buildings' walls are on them: there the balconies are part of the building
RAILING = (0.5, 1.3) # m over a floor that a railing's points are
RAILED = 0.15        # of the points at the outer edge that are a railing's
VEGETATION = (3, 4, 5)
SOURCES = {
    'Cadastral survey (the balconies\' outlines, the houses)': SURVEY,
    'swissSURFACE3D (which of them are balconies, their floors)': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}


def near_outlines(sheet, outlines):
    """{number of the outline: the scan's points (east, north, height, class) in it, and the ground's within 4 m}, of a sheet of 1 km."""
    e0, n0 = sheet[0] * 1000, sheet[1] * 1000
    mask = np.zeros((1000, 1000), bool)   # the square metres round them
    for west, south, east, north in shapely.bounds(outlines) - (e0, n0, e0, n0):
        mask[max(0, int(south - 4)):max(0, int(north + 5)), max(0, int(west - 4)):max(0, int(east + 5))] = True
    item, url = scan_item(sheet)
    points = []
    for x, y, z, c in las_points(fetch(url, f'{item}.las.zip')):
        i, j = np.clip((x - e0).astype(int), 0, 999), np.clip((y - n0).astype(int), 0, 999)
        k = mask[j, i] & ~np.isin(c, VEGETATION)
        points.append(np.column_stack([x[k], y[k], z[k], c[k]]))
    return assign(np.concatenate(points), outlines)


def assign(points, outlines):
    at, k = shapely.STRtree(outlines).query(shapely.points(points[:, :2]), 'dwithin', 4)
    near = points[at, 3] == GROUND
    near |= shapely.dwithin(shapely.points(points[at, :2]), np.array(outlines)[k], 0.1)
    at, k = at[near], k[near]
    order = np.argsort(k, kind='stable')
    numbers, first = np.unique(k[order], return_index=True)
    return dict(zip(numbers.tolist(), np.split(points[at[order]], first[1:])))


def flat_at(heights, level):
    """How many points are on a floor at that height, and how many there would be by the heights up to half a metre from it."""
    off = np.abs(heights - level)
    on = (off <= FLAT).sum()
    return on, ((off <= 0.5).sum() - on) * FLAT / (0.5 - FLAT)


def is_floor(heights, level, least):
    on, usual = flat_at(heights, level)
    return on >= max(least, DENSER * usual)


def settle(heights, level):
    """The median of the points on a floor."""
    return float(np.median(heights[np.abs(heights - level) <= FLAT]))


def stack(heights, area):
    """The floors, lowest first, of balconies over each other, or []: those heights, as far from each other everywhere, where most points
    are on floors, two at least, with no more than one between them that isn't seen. `heights` are the points' over the ground, `area` a floor's."""
    if len(heights) < 2 * POINTS:
        return []
    bins = np.bincount(np.round(heights / 0.02).astype(int), minlength=int(STOREY[1] / 0.02) + 1)
    on = np.convolve(bins, np.ones(2 * round(FLAT / 0.02) + 1), 'same')
    root, best = np.sqrt(np.minimum(on, MANY)), (0, None, None)
    for step in range(round(STOREY[0] / 0.02), round(STOREY[1] / 0.02) + 1):
        # the floors that are seen, by their points: many on one count for little more than some on each
        rows = -(-len(root) // step)
        score = np.pad(root, (0, rows * step - len(root))).reshape(rows, step).sum(0)
        start = int(score.argmax())
        if score[start] / np.sqrt(rows) > best[0]:
            best = (score[start] / np.sqrt(rows), start, step)
    _, start, step = best
    levels = [k * 0.02 for k in range(start, len(on), step)]
    # each is where its points are, up to a little off the even steps
    found = []
    for level in levels:
        around = [level + d for d in np.arange(-0.24, 0.25, 0.04)]
        top = max(around, key=lambda h: flat_at(heights, h)[0])
        found.append(settle(heights, top) if top > LOWEST and is_floor(heights, top, max(POINTS, SHARE * area)) else None)
    seen = []
    for k in (k for k, h in enumerate(found) if h is not None):
        run = [*seen[-1], k] if seen and k - seen[-1][-1] <= 2 else [k]
        seen = [*(seen[:-1] if len(run) > 1 else seen), run]
    seen = max(seen, key=len, default=[])
    if len(seen) < 2 or (len(seen) == 2 and found[seen[0]] < TWO):
        return []
    return [found[k] if found[k] is not None else float(np.interp(k, seen, [found[s] for s in seen])) for k in range(seen[0], seen[-1] + 1)]


def single(heights):
    """The one flat level that most points are on, or None."""
    if len(heights) < 3 * POINTS:
        return None
    levels = np.arange(SINGLE[0], min(SINGLE[1], heights.max()) + 0.04, 0.04)
    if not len(levels):
        return None
    top = max(levels, key=lambda h: flat_at(heights, h)[0])
    on, _ = flat_at(heights, top)
    return settle(heights, top) if on >= max(3 * POINTS, SINGLE_SHARE * len(heights)) else None


def sides(ring, houses):
    """A ring's corners, each with 1 where the side to the next one is open, 0 where it is at a house."""
    ring = shapely.get_coordinates(ring)[:-1]
    # the corners of the houses' on its sides, so that each side is one thing
    corners = shapely.get_coordinates(houses)
    out = []
    for a, b in zip(ring, np.roll(ring, -1, 0)):
        length = np.hypot(*(b - a))
        if length < 0.02:
            continue
        on = corners[shapely.dwithin(shapely.points(corners), shapely.LineString([a, b]), 0.05)]
        t = np.sort((on - a) @ (b - a) / length)
        t = t[(t > 0.1) & (t < length - 0.1)]
        t = np.r_[0, t[np.diff(t, prepend=-1) > 0.1], length]
        for s, u in zip(t, t[1:]):
            middle = shapely.Point(a + (b - a) * (s + u) / 2 / length)
            kind = int(not houses.dwithin(middle, AT_HOUSE))
            if out and t[0] < s and out[-1][2] == kind:
                continue
            out.append([*(a + (b - a) * s / length), kind])
    return out


def judge(outline, houses, points, roofs):
    """(what it is, its floors above the sea, whether the last is a roof). `roofs(points)` are the heights of the buildings' roofs at points, lists."""
    ground = points[points[:, 3] == GROUND, 2]
    if len(ground) < 5:
        return 'no ground seen', [], False
    foot = np.percentile(ground, 20)
    edge = outline.boundary.difference(houses.buffer(AT_HOUSE))
    inner = outline.difference(houses.buffer(EDGE)).difference(edge.buffer(EDGE))
    if inner.area < 0.3:
        inner = outline.difference(houses.buffer(EDGE / 2)).difference(edge.buffer(EDGE / 2))
    if inner.is_empty:
        return 'too narrow', [], False
    above = points[points[:, 3] != GROUND]
    shapely.prepare(inner)
    inside = above[shapely.contains_xy(inner, above[:, 0], above[:, 1])]
    places = shapely.get_coordinates(shapely.segmentize(inner.buffer(-0.05) or inner, 1.0))
    over = roofs(places)
    lids = [max(h) for h in over if h]
    lid = float(np.median(lids)) if len(lids) > len(over) / 2 else np.inf
    heights = inside[inside[:, 2] < lid - HEADROOM, 2] - foot
    drawn = lambda level: np.mean([any(abs(h - foot - level) < DRAWN for h in hs) for hs in over]) > 0.5
    floors = stack(heights[heights > LOWEST - FLAT], inner.area)
    if floors and drawn(floors[-1]):
        del floors[-1]
    if not floors:
        level = single(heights[heights > 1])
        if level is None:
            return "drawn: a roof of the buildings'" if np.isfinite(lid) else 'nothing flat over the ground', [], False
        if drawn(level):
            return "drawn: a roof of the buildings'", [], False
        floors = [level]
    near = shapely.points(above[:, :2])
    far = shapely.distance(near, houses)
    outer = above[shapely.dwithin(near, edge, EDGE) & (far > far[shapely.contains_xy(outline, above[:, 0], above[:, 1])].max() / 2), 2] - foot

    def railed(level):
        """Whether it is a balcony's: a roof is right over it, or there is a railing at its outer edge."""
        h = outer - level
        return lid - foot - level < STOREY[1] or ((h > RAILING[0]) & (h < RAILING[1])).sum() >= max(POINTS, RAILED * (np.abs(h) < RAILING[1]).sum())

    def whole(level):
        """Whether the points on it are all over the outline, as on a roof seen from above, and not on eaves that reach over its side."""
        on = inside[np.abs(inside[:, 2] - foot - level) <= 2 * FLAT, :2]
        return len(on) and (shapely.distance(shapely.points(places), shapely.multipoints(on)) < 0.7).mean() > 0.7

    while len(floors) > 1 and not railed(floors[-1]) and not whole(floors[-1]):
        del floors[-1]
    roof = not railed(floors[-1])
    what = ('balconies under a roof' if roof else 'balconies') if len(floors) > 1 else 'a canopy' if roof else 'a balcony'
    return what, [foot + h for h in floors], roof


class Roofs:
    """The heights of the buildings' roofs, and which building is at a line."""
    def __init__(self, squares):
        self.egids, roofs, walls, self.of = [], [], [], []
        for square in squares:
            for egid, tris, kinds in unpack(MADE / 'buildings' / f'{square}.bin'):
                roofs.append(tris[kinds == ROOF])
                wall = tris[kinds != ROOF][:, :, :2]
                walls.append(wall)
                self.of += [egid] * len(wall)
        self.roofs, walls = np.concatenate(roofs), np.concatenate(walls)
        self.tree = shapely.STRtree(shapely.polygons(self.roofs[:, :, :2]))
        self.walls = shapely.STRtree(shapely.linestrings(walls))

    def at(self, places):
        found = [[] for _ in places]
        for p, t in zip(*self.tree.query(shapely.points(places), 'intersects')):
            a, b, c = self.roofs[t]
            n = np.cross(b - a, c - a)
            if abs(n[2]) > 1e-6:
                found[p].append(a[2] - ((places[p] - a[:2]) @ n[:2]) / n[2])
        return found

    def building(self, line):
        """The EGID of the building with most walls along a line, or None."""
        near = collections.Counter(self.of[w] for p in shapely.points(shapely.get_coordinates(shapely.segmentize(line, 0.5)))
                                   for w in set(self.walls.query(p, 'dwithin', 0.6)))
        return near.most_common(1)[0][0] if near else None

    def walled(self, line):
        """Whether the buildings' walls stand along most of a line."""
        places = shapely.points(shapely.get_coordinates(shapely.segmentize(line, 0.5)))
        return len(set(self.walls.query(places, 'dwithin', AT_WALL)[0].tolist())) > 0.6 * len(places)


def candidates(squares):
    """The outlines at a house and outside it, in the squares: [(outline, the houses at it), ...]."""
    e, n = zip(*squares)
    box = min(e) * 1000, min(n) * 1000, max(e) * 1000 + 1000, max(n) * 1000 + 1000
    houses = np.array(surveyed(box, 'LCSF', 'Gebaeude'))
    tree, found, left = shapely.STRtree(houses), [], collections.Counter()
    for outline in surveyed(box, 'SOSF', KIND):
        x, y = outline.centroid.coords[0]
        if (int(x // 1000), int(y // 1000)) not in squares:
            continue
        at = shapely.union_all(houses[tree.query(outline, 'dwithin', AT_HOUSE)])
        depth = 2 * outline.area / outline.length
        if at.is_empty:
            left['not at a house'] += 1
        elif outline.intersection(at).area > outline.area / 10:
            left['in a house'] += 1
        elif outline.area < SMALLEST or depth < DEPTH[0]:
            left['too small'] += 1
        elif depth > DEPTH[1]:
            left['too deep'] += 1
        else:
            found.append((outline, at))
    return apart(found), left


def apart(found):
    """The outlines without what of them is in a larger one, as some lie over each other in the survey."""
    found = sorted(found, key=lambda f: -f[0].area)
    outlines = [outline for outline, _ in found]
    for a, b in sorted(shapely.STRtree(outlines).query(outlines, 'intersects').T.tolist()):
        if b < a and outlines[a].intersection(outlines[b]).area > OVERLAP:
            outlines[a] = max(shapely.get_parts(outlines[a].difference(outlines[b])), key=shapely.area, default=shapely.Polygon())
    return [(outline, at) for outline, (_, at) in zip(outlines, found) if outline.area >= SMALLEST]


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    names = sorted(f.stem for f in (MADE / 'buildings').glob('*.bin'))
    squares = {tuple(map(int, name.split('-'))) for name in names}
    found, left = candidates(squares)
    outlines = [outline for outline, _ in found]
    of_sheet = collections.defaultdict(list)
    for k, outline in enumerate(outlines):
        west, south, east, north = outline.buffer(4).bounds
        for sheet in {(int(e // 1000), int(n // 1000)) for e in (west, east) for n in (south, north)} & squares:
            of_sheet[sheet].append(k)
    points = collections.defaultdict(list)
    with ProcessPoolExecutor(4) as pool:
        jobs = {sheet: pool.submit(near_outlines, sheet, [outlines[k] for k in own]) for sheet, own in of_sheet.items()}
        for sheet, job in jobs.items():
            for k, p in job.result().items():
                points[of_sheet[sheet][k]].append(p)
    roofs, rows = Roofs(names), []
    for k, (outline, houses) in enumerate(found):
        what, floors, roof = judge(outline, houses, np.concatenate(points[k]), roofs.at) if k in points else ('no points', [], False)
        egid = roofs.building(outline.boundary.intersection(houses.buffer(AT_HOUSE))) if floors else None
        if floors and egid is None:
            what = 'no wall of a building there'
        elif floors and roofs.walled(outline.boundary.difference(houses.buffer(2 * AT_WALL))):
            what, egid = "drawn: in the buildings' walls", None
        left[what] += 1
        if egid is None:
            continue
        shape = shapely.orient_polygons(shapely.simplify(outline, 0.05))
        rows.append({'egid': egid, 'outline': [[[round(float(e), 2), round(float(n), 2), open_] for e, n, open_ in sides(ring, houses)]
                                               for ring in (shape.exterior, *shape.interiors)],
                     'floors': [round(h, 2) for h in floors], **({'roof': True} if roof else {})})
    for what, count in left.most_common():
        print(f'{count:6} {what}', file=sys.stderr)
    print(f'{len(rows)} outlines with {sum(len(r["floors"]) for r in rows)} floors', file=sys.stderr)
    write_rows(OUT, rows)
    write_index('balconies', {'all': {'outlines': len(rows), 'floors': sum(len(r['floors']) for r in rows)}}, {'sources': SOURCES}, replace=True)


if __name__ == '__main__':
    main()
