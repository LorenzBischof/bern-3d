"""The barriers between a motorway's carriageways: tiles/guard-rails.json, which barriers.py draws on the road or its bridge,
whichever is at the height written with their lines.

    python3 source/guard_rails.py

OpenStreetMap has hardly any of them, but the laser scan shows them: nothing else goes on at 0.3 to 1.5 m over the road in a
strip of a few cm beside a carriageway's left edge line (motorway.py). Concrete walls reflect from the foot up, steel rails
mostly at their beam. Each carriageway is searched up to the middle between it and the other one, so that a barrier that
both share is found at one place and two beside each other are two.

Between two carriageways the federal guideline wants a barrier (ASTRA 11005, edition 2024, 3.1: "Mittelstreifen oder Trennlinie
zum Gegenverkehr"), and SWISSIMAGE shows one at all of six places where the scan doesn't, as where there were roadworks. So
there it is calculated: on between where the scan shows it, or in the middle, of steel and as high as most."""
import json

import numpy as np
import shapely
from scipy import ndimage

import motorway
from bernmarkings import scanned_roads
from bridges import GUARD_RAILS
from road_scan import best_way
from swisscrossings import read_highways
from swissdata import TILES, write_index

HIGH = 0.3, 1.5       # m over the road
CELL = 0.1            # m across the road
LANES = 7             # m to the right of the edge line, by which the road's height and tilt are taken
JUMP = 0.5            # m that the edge line is off where a road that forks or joins has other lanes
WINDOW, STEP = 100, 10   # m along it: of some thin rails the laser hit only a few points
LEVEL = 10            # m along it of which the road's height is taken
UNDER = 9             # of those, whose median it is
GRADE = 0.08          # more than a motorway climbs
NEAREST = 0.2         # m from the edge line
FARTHEST = 6          # m from it, where the other carriageway is further off
AROUND = 8            # cells to either side that are free of points beside a barrier, not in a bush
BENDS = 2             # what a m to the side from one window to the next costs, in points
SEEN = 8, 0.55        # points in a strip 0.3 m wide, and their share of those AROUND it
ENOUGH = 30           # points that are as good as more
BEAM = 0.55           # m, under a rail's beam
SOLID = 0.35          # of its points below that, from which it is a wall
KIND = 11             # windows, of which most are steel or concrete as it is
GAP = 200             # m that it goes on between where it is seen
SAME = 1.0            # m between what two carriageways' searches find that is one
SHORT = 20            # m, less isn't drawn
USUAL = 0.95          # m high, the median of those seen (the guideline's are 0.72 to 1.15)


SOURCES = {
    'swissSURFACE3D': {'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d', 'licence': '© swisstopo, open geodata'},
    'OpenStreetMap': {'url': 'https://www.openstreetmap.org/copyright', 'licence': '© OpenStreetMap contributors, ODbL'},
}


def edge(way):
    """The left edge line of a way."""
    return way.line(way.edges[:, 0])


def carriageways(ways):
    """[[way, the next one, ...]] of the open stretches of main carriageways, as far as their left edge line goes on."""
    main = dict.fromkeys(w for w in ways if not w.link and not w.tunnel)
    goes_on = lambda w, v: v in main and np.hypot(*(edge(w)[-1] - edge(v)[0])) < JUMP
    onward = {w: max((v for v in w.after if goes_on(w, v)), key=lambda v: v.rank, default=None) for w in main}
    came = {v: w for w, v in reversed(onward.items()) if v}
    out = []
    for w in main:
        if w in came:
            continue
        row = [w]
        while (v := onward[row[-1]]) and came[v] is row[-1]:
            row.append(v)
        out.append(row)
    return out


class Side:
    """The left edge line of a carriageway: its points `p` every 2 m at `s`, with the directions `ahead` and to the `left`, and the
    level (`layer`) that it is on there."""

    def __init__(self, row):
        join = lambda of: np.concatenate([of(row[0]), *(of(w)[1:] for w in row[1:])])
        self.p, self.left, self.ahead = join(edge), join(lambda w: w.left), join(lambda w: w.ahead)
        self.layer = join(lambda w: np.full(len(w.s), w.layer))
        self.s = np.r_[0, np.cumsum(np.hypot(*np.diff(self.p, axis=0).T))]
        self.line = shapely.LineString(self.p)

    def points(self, at, offsets):
        """The points so many m to the left at `at` m along it."""
        return motorway.along(at, self.s, self.p) + motorway.along(at, self.s, self.left) * offsets[:, None]

    def beside(self, at, offsets):
        """The line through points(), with the edge line's own points between."""
        s = np.union1d(at, self.s[(self.s > at[0]) & (self.s < at[-1])])
        return shapely.LineString(self.points(s, np.interp(s, at, offsets)))


def surface(road):
    """How high a Road's points are over its surface, as its left lanes have it: along the road, and with their tilt on to the side.
    And the surface's height at the edge line every LEVEL m: [(m along it, height)]."""
    lane = (road.left > -LANES) & (road.left < -0.3)
    part = np.where(lane, road.s // LEVEL, -1)
    h, levels = road.z, 0
    middles = np.arange(0, road.length, LEVEL) + LEVEL / 2
    # first its height alone, then the tilt as well, without what drives there
    for near in (None, 0.6):
        on = lane if near is None else lane & (np.abs(h) < near)
        rows = [(middle, *((0, np.percentile(h[i], 40)) if near is None else np.polyfit(road.left[i], h[i], 1)))
                for k, middle in enumerate(middles) if (i := on & (part == k)).sum() > 20]
        if not rows:
            return None
        at, tilt, height = np.transpose(rows)
        h = h - np.interp(road.s, at, height) - road.left * np.interp(road.s, at, tilt)
        levels = levels + np.interp(middles, at, height)
    # under a bridge the scan has that one's deck, and no motorway goes up to it
    levels = ndimage.median_filter(levels, UNDER, mode='nearest')
    steepest = (levels + GRADE * np.abs(middles[:, None] - middles)).min(1)
    own = levels < steepest + 0.2
    return h, np.c_[middles[own], levels[own]]


def seen(road, h, at, room):
    """[(m left of the edge line, height, whether it is solid) or None where the scan shows no barrier] at `at` m along a Road on an edge
    line, whose points are `h` m over the road, with so much `room` up to the other carriageway."""
    cells = round(FARTHEST / CELL)
    up = (h > HIGH[0]) & (h < HIGH[1]) & (road.left > 0) & (road.left < (cells + AROUND) * CELL)
    order = np.flatnonzero(up)[np.argsort(road.s[up])]
    s, left, h = road.s[order], road.left[order], h[order]
    offsets = (np.arange(cells) + 0.5) * CELL
    rows, gain = [], []
    for middle, between in zip(at, room):
        here = slice(*np.searchsorted(s, (middle - WINDOW / 2, middle + WINDOW / 2)))
        count = np.bincount((left[here] / CELL).astype(int), minlength=cells + AROUND)
        strip, around = (np.convolve(count, np.ones(wide), 'same')[:cells] for wide in (3, 2 * AROUND + 1))
        own = (offsets > NEAREST) & (offsets < between / 2 + CELL)
        share = strip / np.maximum(around, 1)
        rows.append((here, own & (strip >= SEEN[0]) & (share > SEEN[1])))
        gain.append(np.where(own, np.minimum(strip, ENOUGH) * share, -ENOUGH))
    out = []
    for (here, clear), k in zip(rows, best_way(np.array(gain), BENDS)):
        on = np.abs(left[here] - offsets[k]) < 1.5 * CELL
        z = h[here][on]
        out.append((float(left[here][on].mean()), float(np.percentile(z, 90)), bool((z < BEAM).mean() > SOLID)) if clear[k] else None)
    return out


def runs(marks):
    """The stretches of equal `marks`: (the mark, the first, the one after the last)."""
    cuts = [0, *(k for k in range(1, len(marks)) if marks[k] != marks[k - 1]), len(marks)]
    return [(marks[a], a, b) for a, b in zip(cuts, cuts[1:])]


def scanned(side, at, found):
    """[(line, height, whether it is solid)] of a carriageway's seen() at `at` m along it, with the GAPs between."""
    there = [k for k, f in enumerate(found) if f]
    if not there:
        return []
    values = np.array([found[k] for k in there], float)
    offsets, heights, solid = (np.interp(np.arange(len(at)), there, v) for v in values.T)
    between = np.zeros(len(at), bool)
    between[there] = True
    for a, b in zip(there, there[1:]):
        # not from one barrier to another beside it
        between[a:b] |= (b - a) * STEP <= GAP and abs(offsets[a] - offsets[b]) < 1
    out = []
    for _, a, b in (run for run in runs(between.tolist()) if run[0]):
        b = min(b, len(at) - 1)   # up to where the next one begins
        if at[b] - at[a] < SHORT:
            continue
        for is_solid, c, d in runs((ndimage.median_filter(solid[a:b + 1], KIND, mode='reflect') > 0.5).tolist()):
            here = slice(a + c, min(a + d, b) + 1)
            if a + c < b:   # the last point belongs to the piece before it
                out.append((side.beside(at[here], offsets[here]), float(np.median(heights[here])), is_solid))
    return out


def barriers(ways, scan):
    """[(line with the road's height beside it, height over that, whether it is solid, whether the scan shows it)] between the carriageways
    of measured `ways` (motorway.measure())."""
    sides = [side for row in carriageways(ways) if (side := Side(row)).s[-1] >= SHORT]
    lefts = [(side.p, side.ahead, side.layer) for side in sides]
    tree = shapely.STRtree([side.line for side in sides])
    out, rooms = [], []

    def add(side, levels, rows, shown):
        """What of the `rows`, (line, height, whether it is solid), isn't there yet."""
        there = shapely.union_all([line.buffer(SAME, cap_style='flat') for line, *_ in out])
        for line, height, solid in rows:
            for part in shapely.get_parts(shapely.difference(line, there)):
                if part.length >= SHORT:
                    p = shapely.get_coordinates(shapely.segmentize(part.simplify(0.03), LEVEL))
                    foot = np.interp(shapely.line_locate_point(side.line, shapely.points(p)), *levels.T)
                    out.append((shapely.LineString(np.c_[p, foot]), height, solid, shown))

    for side in sides:
        road = scan.road(side.line)
        if not (road and (over := surface(road))):
            continue
        h, levels = over
        at = np.linspace(0, side.s[-1], max(2, round(side.s[-1] / STEP)))
        room = np.interp(at, side.s, np.minimum(motorway.facing(side.p, side, lefts, tree)[0], 2 * FARTHEST))
        rooms.append((side, levels, at, room))
        add(side, levels, scanned(side, at, seen(road, h, at, room)), True)
    for side, levels, at, room in rooms:
        # from the edge line to the other one nothing is there
        across = shapely.linestrings(np.stack([side.points(at, 0 * room), side.points(at, room)], axis=1))
        free = (room < FARTHEST) & (room > 2 * NEAREST)
        free[shapely.STRtree([line for line, *_ in out]).query(across, 'dwithin', STEP / 2)[0]] = False
        for yes, a, b in runs(free.tolist()):
            if yes and b - a > 1:
                # one window on at either end, up to what the scan shows there
                before, after = int(a > 0), int(b < len(at))
                offsets = np.pad(room[a:b] / 2, (before, after), 'edge')
                add(side, levels, [(side.beside(at[a - before:b + after], offsets), USUAL, False)], False)
    return out


def main():
    squares = {tuple(map(int, path.stem.split('-'))) for path in (TILES / 'crossings').glob('*.json')}
    nodes, _, ways = read_highways()
    roads, _, scan = scanned_roads(nodes, ways, squares)
    city = shapely.union_all([shapely.box(e * 1000, n * 1000, e * 1000 + 1000, n * 1000 + 1000) for e, n in squares])
    near = [w for w in roads if city.intersects(shapely.LineString(w.p))]
    motorway.measure(near, scan)
    motorway.join(roads)
    found = [(part, *rest) for line, *rest in barriers(near, scan) for part in shapely.get_parts(shapely.intersection(line, city)) if part.length >= SHORT]
    rows = [{'line': np.round(shapely.get_coordinates(line, include_z=True), 2).tolist(), 'height': round(height, 2), 'solid': solid, 'scanned': shown}
            for line, height, solid, shown in found]
    GUARD_RAILS.write_text('[\n' + ',\n'.join(json.dumps(row, separators=(',', ':')) for row in sorted(rows, key=lambda row: row['line'])) + '\n]\n')
    total = lambda test: round(sum(line.length for line, *rest in found if test(*rest)))
    write_index('guard-rails', {'all': {'m': total(lambda *_: True), 'm by the scan': total(lambda h, solid, shown: shown)}}, {'sources': SOURCES}, replace=True)
    print(f'{len(rows)} barriers, {total(lambda *_: True)} m: {total(lambda h, solid, shown: shown)} m by the scan, {total(lambda h, solid, shown: solid)} m of concrete')


if __name__ == '__main__':
    main()
