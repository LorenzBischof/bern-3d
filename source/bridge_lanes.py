"""The streets on bridges, for the lane lines of bernmarkings.py: the cadastral survey has what is under a bridge, not the
street on it, and the decks (bernstructures.py) say nothing of where its kerbs are.

The laser scan does: its kerbs are steps of some 10 cm (road_scan.py), and the points on a bridge are classed as such. Where a
kerb isn't seen on one side, the street is as wide as its lanes usually are, LANE and BIKE. What of the paint lies on points
of a bridge is the deck's, with the height it lies at; what lies beside them is the ground's. Where the scan sees only a
higher bridge over it, the height comes from before and after."""
import functools
from collections import Counter, defaultdict

import numpy as np
import shapely
from scipy import ndimage
from scipy.spatial import cKDTree

from road_scan import between
from scan import BRIDGE, GROUND, STEP, scan_ground

LANE, BIKE = 3.2, 1.6     # m, usual widths
PLAUSIBLE = 2.6, 4.6      # m: a street of kerbs that leave its lanes another width isn't measured right
NEAR = 20                 # m from a bridge's axis that the scan's bridge points are its own
LEVEL = 3                 # m from a road to the scan's bridge points that it runs on: they are within 2 m, or those of a bridge over it, from 5 m on
OVERLAP = 6               # m past the scan's bridge points that the deck gets paint too; the build cuts it to the deck
PIECE = 50                # m: no longer is a marking on a deck that has one height
PAST = 10                 # m that the lanes of a bridge are drawn on past its ends, for the same
JOINT = 1.5               # m: the same where another bridge goes on, or the metre between two cross-sections would be bare in unbroken lines
UNDER = 12                # m: as near to the axis of a bridge above, the scan sees that one


@functools.cache
def sheet(e, n):
    """The scan's points on bridges in a square, as cells of STEP m: (east, north, height)."""
    _, z = scan_ground((e, n), BRIDGE)
    j, i = np.nonzero(np.isfinite(z))
    return np.c_[e * 1000 + (i + 0.5) * STEP, n * 1000 + (j + 0.5) * STEP, z[j, i]]


@functools.cache
def ground_sheet(e, n):
    return scan_ground((e, n), GROUND)[1]


def ground_at(points, squares):
    """The scan's ground at points in `squares`, NaN where it has none."""
    out = np.full(len(points), np.nan)
    at = np.floor(points / 1000).astype(int)
    for e, n in {tuple(s) for s in at.tolist()} & set(squares):
        here = (at == (e, n)).all(1)
        i, j = ((points[here] - (e * 1000, n * 1000)) // STEP).astype(int).T
        out[here] = ground_sheet(e, n)[j, i]
    return out


def cells(line, reach, squares):
    """The scan's cells on bridges within `reach` m of a line, in `squares`."""
    lo, hi = np.array(line.bounds).reshape(2, 2) + [[-reach], [reach]]
    found = np.concatenate([np.zeros((0, 3)), *(sheet(e, n) for e in range(int(lo[0] // 1000), int(hi[0] // 1000) + 1)
                                                for n in range(int(lo[1] // 1000), int(hi[1] // 1000) + 1) if (e, n) in squares)])
    found = found[((found[:, :2] >= lo) & (found[:, :2] <= hi)).all(1)]
    return found[shapely.dwithin(line, shapely.points(found[:, :2]), reach)] if len(found) else found


def at_level(found, axis, squares):
    """Which of the cells of bridges near an axis the road itself is on, by the ground before and after them."""
    if not len(found):
        return np.zeros(0, bool)
    at = np.arange(0, axis.length, 2.0)
    points = shapely.get_coordinates(shapely.line_interpolate_point(axis, at))
    ground = ground_at(points, squares)
    # where the road is on a bridge, the ground is what lies under it
    bridges = cells(axis, 2, squares)
    seen = np.isfinite(ground) & (cKDTree(bridges[:, :2]).query(points)[0] > 2)
    if not seen.any():
        return np.ones(len(found), bool)
    level = np.interp(shapely.line_locate_point(axis, shapely.points(found[:, :2])), at[seen], ground[seen])
    return np.abs(found[:, 2] - level) < LEVEL


class Deck:
    """The bridge that a road's `axis` runs over, as scanned in `squares`; `above`: the axes of the bridges over it. `road`: where
    OpenStreetMap doesn't say that it is on one, the axis with what comes before and after, by which its own bridge is told from others."""

    def __init__(self, axis, squares, above=(), road=None):
        found = cells(axis, NEAR, squares)
        if road is not None:
            found = found[at_level(found, road, squares)]
        half = STEP / 2
        area = shapely.union_all(shapely.box(*(found[:, :2] - half).T, *(found[:, :2] + half).T)) if len(found) else shapely.Polygon()
        self.axis, self.area = axis, area.buffer(2, join_style='mitre').buffer(-1.5, join_style='mitre')   # closes what a car hid
        self.reach = self.area.buffer(OVERLAP)
        shapely.prepare([self.area, self.reach])
        self.at = np.arange(0, axis.length + 1, 2.0)
        points = shapely.line_interpolate_point(axis, self.at)
        self.heights = None
        if len(found):
            far, k = cKDTree(found[:, :2]).query(shapely.get_coordinates(points))
            seen = far < 2
            for line in above:
                seen &= ~shapely.dwithin(line, points, UNDER)
            if seen.any():
                z = ndimage.median_filter(found[k, 2], 5, mode='nearest')
                self.heights = np.interp(self.at, self.at[seen], z[seen])

    def split(self, shape):
        """(what of a marking is on the ground, may be empty; [(a piece of what is on the deck, the height there)])."""
        if self.heights is None or not self.reach.intersects(shape):
            return shape, []
        over = shapely.intersection(shape, self.reach)
        # a long line goes up and down with the deck
        (e0, n0), (e1, n1) = np.floor(np.reshape(over.bounds, (2, 2)) / PIECE).astype(int)
        cells = [shapely.box(e * PIECE, n * PIECE, (e + 1) * PIECE, (n + 1) * PIECE) for e in range(e0, e1 + 1) for n in range(n0, n1 + 1)]
        pieces = [over] if max(np.ptp(np.reshape(over.bounds, (2, 2)), axis=0)) <= PIECE else [p for p in shapely.intersection(over, cells) if p.area > 0]
        return shapely.difference(shape, self.area), [(p, float(np.interp(self.axis.project(p.centroid), self.at, self.heights))) for p in pieces]


def joined(streets):
    """The `streets` [(way, axis, level, layout)] with those as one that go on into each other with the same lanes, or their dashes would begin
    again at each: [(the ways, axis, level, layout)], the layouts with `goes on`: whether another one does at the axis' start, and at its end."""
    alike = defaultdict(list)
    for street in streets:
        alike[street[2], repr(street[3])].append(street)
    out = [([way for way, axis, *_ in row if line.covers(axis)], line, *row[0][2:]) for row in alike.values()
           for line in shapely.get_parts(shapely.line_merge(shapely.multilinestrings([axis for _, axis, *_ in row]), directed=True))]
    ends = lambda line: [p.tobytes() for p in shapely.get_coordinates(line)[[0, -1]]]
    there = Counter(end for _, line, *_ in out for end in ends(line))
    return [(ways, line, level, lay | {'goes on': tuple(there[end] > 1 for end in ends(line))}) for ways, line, level, lay in out]


def longer(axis, going_on):
    """An axis with PAST m more at its start and its end, or JOINT where another goes on there (`going_on`, for both)."""
    c = shapely.get_coordinates(shapely.remove_repeated_points(axis))
    out = lambda a, b, on: a + (a - b) / np.linalg.norm(a - b) * (JOINT if on else PAST)
    return shapely.LineString([out(c[0], c[1], going_on[0]), *c, out(c[-1], c[-2], going_on[1])])


def kerbs(lay, road):
    """How far to the left of its axis the right and the left kerb of a street on a bridge are, of a layout (bernmarkings.layout), by its
    road_scan.Road or None."""
    bikes = (lay['left'] + lay['right']) * BIKE
    usual = lay['n'] * LANE + bikes
    edges = [-usual / 2, usual / 2]
    if road is None:
        return edges
    found = road.kerbs(max(2.0, 0.375 * usual))[:, 1:]
    seen = [float(np.median(side[np.isfinite(side)])) if np.isfinite(side).mean() >= 0.5 else None for side in found.T]
    if None not in seen and PLAUSIBLE[0] <= (seen[1] - seen[0] - bikes) / lay['n'] <= PLAUSIBLE[1]:
        return seen
    # the kerb nearest to where it usually is, and the other from there
    off, side = min((abs(k - u), i) if k is not None else (np.inf, i) for i, (k, u) in enumerate(zip(seen, edges)))
    if off > 1:
        return edges
    return [seen[0], seen[0] + usual] if side == 0 else [seen[1] - usual, seen[1]]


def lanes_area(axis, right, left):
    """The area beside an axis between two distances to its left."""
    return between(*(shapely.get_coordinates(shapely.offset_curve(shapely.segmentize(axis, 2), e, join_style='mitre')) for e in (right, left)))
