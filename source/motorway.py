"""The paint on motorways, expressways and their ramps, for bernmarkings.py: lane and edge lines, the double lines beside
entry and exit lanes, the hatched areas where carriageways part, and the arrows.

The cadastral survey has both carriageways and the hard shoulders as one street, so nothing there says where a lane is.
OpenStreetMap's axes do: compared with SWISSIMAGE at 16 random places, the paint is within some 0.2 m of where the axis,
`lanes` and `placement` put it. Where the laser scan shows the edge lines (road_scan.py) they go there.

How it is painted is the signal ordinance's (SSV, SR 741.21, state of 1 October 2026, annex 2, "Autobahnen und
Autostrassen"; art. 90): lane lines 20 cm wide, 6 m long, 12 m apart; edge lines 25 cm, unbroken; between the through
lanes and an entry lane an unbroken line with such a lane line beside it on the entry's side, and at an exit lane one
of 3 m with gaps of 3 m on the through lanes' side; hatching 1 m wide, 2 m apart. SWISSIMAGE shows where the
unbroken one of a pair is: along an exit lane's second half, and up to some 50 m before an entry lane's end. Lanes are
3.5 to 3.75 m wide (ASTRA 11001, 4.1.2 and 6.3). Where the scan shows nothing, the stretches before and after say how
wide the lanes are. Guessed: how far hatching goes (HATCHED). Arrows are only where the scan shows them.

The lanes beside one another are of one width and their dashes start side by side: where the scan shows the lines of 189
stretches, half are within 6 cm of an even place and 95% of the dashes within 1.5 m of those of the lane beside (chain()).

A hard shoulder that is opened at busy times (`access:lanes` variable) counts as a lane in OpenStreetMap, but is painted as a shoulder,
and the axis is the middle of the other lanes."""
import functools
import math
from collections import defaultdict

import numpy as np
import shapely
import shapely.affinity
from scipy import ndimage
from scipy.spatial import cKDTree

from road_scan import Symbol, between, rhythm, shown

KINDS = ('motorway', 'motorway_link', 'trunk', 'trunk_link')
LANE = 3.6            # m, where the scan doesn't show it
LANES = 3.2, 4.1      # m: a width measured beyond this isn't the lanes'
ALONE_WIDE = 3.2, 6.0 # m, that of a ramp's only lane, which is wider, the more so in a bend
SEEN = 1.3            # m from its place by OpenStreetMap that an edge line is looked for in the scan
MEDIAN = 2.0          # m between the edge lines of two carriageways at least: it is 2.2 m and more on three quarters of the length
ASIDE = 12            # m to the side of a carriageway's left edge line within which the other direction's is looked for
CROSSING = -2.5       # m: a line further into the other carriageway isn't at its median
BORROW = 1000         # m along the road within which a stretch takes its lanes' width from one that the scan shows
STEP = 2.0            # m between the cross-sections
LINE, EDGE = 0.20, 0.25
DASHES = {'lane': (6, 12), 'exit': (3, 3)}
PAIR = 0.12           # m between the two of a double line
# the lines between two lanes, by what divides them (dividers()): how far to the left of their border, and in which dashes or None
LINES = {'lane': ((0, 'lane'),), 'no': ((0, None),), 'exit': ((0, 'exit'), (-LINE - PAIR, None)), 'entry': ((0, None), (-LINE - PAIR, 'lane'))}
ALONE = 50            # m before an entry lane's end that its dashes go on without the unbroken line
BEGINS, ENDS = 25, 60 # m after OpenStreetMap's node within which a lane is there, or gone (the scan, at some 45 places)
NARROW = 0.8          # m from an edge line within which a lane that is beginning or ending has no line of its own
SAME_LINE = 0.5       # m between the ends of two ways' lines that are one
SHARED = 0.4          # m that a carriageway is wider or narrower than its lanes before one of them is beginning or ending
STRETCH = 1 / 8       # of a dash with its gap, that it is longer or shorter at most, for the dashes to fit those further on
JOIN = 30             # m over which two stretches that OpenStreetMap has a little apart come together
PART = 150            # m from a fork within which its branches part
BAR, BAR_GAP = 1.0, 2.0
BAR_GAPS = (1.0, 1.5, 2.0, 2.5, 3.0)   # m that the scan is searched for
BAR_TURNS = (*range(-60, -14, 5), *range(15, 61, 5))   # the degrees between bars and road, the same
HATCH_PART, HATCH_ON = 30, 1.15   # m of a hatching that are searched at once; how much more strongly the bars reflect where it goes on
BAR_LEAST = 25        # degrees: real bars are at 30 to 50, and what looks like some at 15 are the road's own lines
HATCHED_UNSEEN = 5    # m between the edge lines of a fork where its hatching ends, if the scan doesn't show it
HATCHED = 14          # m: the same at most
LEAST_BAR = 0.5       # m²: a smaller bar, where the lines have hardly parted, is a speck
# An entry lane's arrow as the scan shows it, the mean of eight, m ahead and to the left: its shaft's two halves, its head
# and of that the corner that a line along the shaft doesn't cover; and behind its tail, where there is no paint. Exit lanes
# have none that the scan shows. Real ones are at 1.22 to 1.71, all else on entry lanes under 1.18.
ARROW = Symbol(strokes=[shapely.Polygon(stroke) for stroke in (
    [(.7, -.98), (2.6, -.11), (2.7, -.35), (.8, -1.22)], [(2.6, -.11), (4.5, .76), (4.75, .6), (2.7, -.35)],
    [(4.3, 1.05), (5.7, 1.3), (5.05, -.25)], [(4.62, .5), (5.5, .75), (5.05, -.25)])],
    bare=shapely.Polygon([(.4, -1.04), (-.9, -1.63), (-.74, -2.0), (.56, -1.41)]), least=1.2, apart=15)
WHOLE = 0.9           # of a dash, that other lanes leave of it at least for it to be painted
PIECE = 50            # m, the longest piece of an unbroken line
BEND = math.radians(25)   # between two ways, up to which the road goes on from one into the other
SMOOTH = 10           # m: a road is made of straights and gradual curves, OpenStreetMap's of corners that are some dm off, which this evens out
TIGHTEST = 180        # m, the radius of a motorway's bend at least: OpenStreetMap's axes in Bern have 184 m and more
BULGE = 1.0           # m that a road leaves the straight line between two corners at most: with more, a mapper puts another corner
BEYOND = 80           # m of the road before and after a way that its curve goes by
EXIT, MERGE = ('slight_right', 'right'), ('merge_to_left',)


def its(tags):
    """Whether a way is painted by this. An expressway in both directions is as any street."""
    return (tags.get('highway') in KINDS and tags.get('area') != 'yes'
            and tags.get('oneway', 'yes' if tags['highway'].startswith('motorway') else 'no') in ('yes', '-1'))


def count(tags):
    """The lanes painted as such, without a shoulder opened at times, and where the axis is: lanes from the left edge."""
    lanes = tags.get('lanes', '')
    n = int(lanes) if lanes.isdigit() and int(lanes) else 1 if tags['highway'].endswith('_link') else 2
    n = max(1, n - tags.get('access:lanes', '').split('|').count('variable'))
    side, _, lane = tags.get('placement', '').partition(':')
    lane = int(lane) if lane.isdigit() and 1 <= int(lane) <= n else None
    at = {'left_of': -1, 'middle_of': -0.5, 'right_of': 0}.get(side)
    return n, n / 2 if lane is None or at is None else lane + at


def level(tags):
    """The level a road is on, over (or under) the ground."""
    layer = tags.get('layer', '')
    return int(layer) if layer.lstrip('-').isdigit() else sum(sign for key, sign in (('bridge', 1), ('tunnel', -1)) if tags.get(key, 'no') != 'no')


def ramp(x):
    """From 0 to 1, where x does so, without a corner."""
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


class Way:
    """A stretch of one carriageway: its axis `p` and the normals to the left every STEP m at `s`, and the distances from
    the axis to its left and right `edges`."""

    def __init__(self, tags, ids, corners):
        self.tags, self.ids, self.corners = tags, ids, np.asarray(corners, float)
        self.n, self.axis = count(tags)
        self.link = tags['highway'].endswith('_link')
        self.bridge, self.tunnel = (tags.get(k, 'no') != 'no' for k in ('bridge', 'tunnel'))
        self.layer = level(tags)
        self.before, self.after = [], []       # the ways it comes from and goes on into
        self.width = LANE                      # of a lane
        self.rhythm = {}                       # {kind of DASHES: (start of a dash, its length with the gap, how clear it is)} where the scan shows it
        self.dashes = {}                       # {kind of DASHES: where along it each dash starts}
        self.arrows = {}                       # {lane on the left: [(way along it, m left of the axis)] of the arrows}, where the scan shows them
        self.nudge = defaultdict(float)                 # {lane on the left: m to the left along the way that the line beside it is moved, to meet the next way's}
        self.ending = None                     # the side (0 left, 1 right) on which a lane of the way before ends in its first ENDS m
        self.rank = (not self.link, self.n)

    def lay(self, before, after):
        """Its axis as a smooth curve along its corners, by those of the road `before` and `after` it."""
        points, first, last = curve(before, self.corners, after)
        s = np.r_[0, np.cumsum(np.hypot(*np.diff(points, axis=0).T))]
        length = s[last] - s[first]
        n = max(2, math.ceil(length / STEP))
        step = length / n
        # as far beyond its ends as it is smoothed; where no road goes on there, as if it were the same turned round
        pad = math.ceil(7 * SMOOTH / step)
        at = s[first] + np.arange(-pad, n + pad + 1) * step
        road = lambda at: along(at, s, points)
        inside = np.clip(at, 0, s[-1])
        rough = 2 * road(inside) - road(2 * inside - at)
        even = lambda v: ndimage.gaussian_filter1d(v, SMOOTH / step, axis=0)
        points, own = even(2 * rough - even(rough)), slice(pad, pad + n + 1)   # what smoothing takes away added, or a curve would come out too tight
        self.set(points[own], np.gradient(points, axis=0)[own])

    def set(self, points, steps):
        """Puts its axis on `points`, with the step along it at each."""
        self.p = points
        self.ahead = steps / np.linalg.norm(steps, axis=1)[:, None]
        self.left = np.c_[-self.ahead[:, 1], self.ahead[:, 0]]
        self.s = np.r_[0, np.cumsum(np.hypot(*np.diff(self.p, axis=0).T))]
        self.length = self.s[-1]
        self.edges = np.tile([self.axis * self.width, (self.axis - self.n) * self.width], (len(self.p), 1))

    def fade(self, over, tail=False, share=0.8):
        """1 at its start (its end if `tail`), 0 from `over` m on, or a `share` of its length where that is less."""
        return 1 - ramp((self.length - self.s if tail else self.s) / min(over, share * self.length))

    def line(self, offsets):
        """The points so many m to the left of the axis."""
        return self.p + self.left * np.asarray(offsets)[..., None]

    def place(self, i):
        """The offsets of the line between its lanes i and i + 1, counted from the left."""
        usual = (self.axis - i) * self.width
        moved = self.edges - np.array([self.axis, self.axis - self.n]) * self.width
        # a little more or less room is shared by all lanes; the rest is that of a lane that begins or ends, on the side of the edge that
        # has moved more, and the lines go by the other. By degrees, or they would jump where the sides change
        more = moved[:, 0] - moved[:, 1]
        shared = np.clip(more, -SHARED, SHARED)
        by_left, by_right = moved[:, 0] - shared * i / self.n, moved[:, 1] + shared * (1 - i / self.n)
        weight = moved[:, 1] ** 2 / np.maximum((moved ** 2).sum(1), 1e-9)
        return usual + by_left * weight + by_right * (1 - weight) + self.nudge[i]

    def meets_line(self, one, other, k=-1):
        """Whether a line of it that ends (starts with k = 0) at a point can go on from `other`: how far that is to the side, inf where it
        can't. The branches of a fork set off at an angle, so that their lines begin a little before or after where the last one ends."""
        off, on = np.abs(np.stack([self.left[k], self.ahead[k]]) @ (other - one))
        return off if off < SAME_LINE and on < STEP else np.inf

    def with_neighbours(self):
        """Its axis with the stretches before and after it, where there is one each."""
        return np.vstack([*(v.p[:-1] for v in self.before if len(self.before) == 1), self.p, *(v.p[1:] for v in self.after if len(self.after) == 1)])

    def area(self, shrink):
        return between(self.line(self.edges[:, 0] - shrink), self.line(self.edges[:, 1] + shrink))

    def meets(self, layer, ids):
        """Whether a road is on its level: on the same `layer`, or through one of its nodes, as layers change along a ramp."""
        return layer == self.layer or not set(self.ids).isdisjoint(ids)


def read(nodes, ways):
    """The stretches of read_highways()' `ways`, each knowing those before and after it."""
    out = []
    for _, tags, ids in ways:
        ids = [i for i in ids if i in nodes]
        ids = [i for k, i in enumerate(ids) if not k or nodes[i] != nodes[ids[k - 1]]]
        if not its(tags) or len(ids) < 2:
            continue
        if tags.get('oneway') == '-1':
            ids = ids[::-1]
        out.append(Way(tags, ids, [nodes[i] for i in ids]))
    begins, ends = defaultdict(list), defaultdict(list)
    for w in out:
        begins[w.ids[0]].append(w)
        ends[w.ids[-1]].append(w)
    for w in out:
        w.before, w.after = [v for v in ends[w.ids[0]] if v is not w], [v for v in begins[w.ids[-1]] if v is not w]
    for w in out:
        # lanes don't jump sideways at a node: of two stretches with as many, the one that has no `placement` lacks it
        if 'placement' not in w.tags:
            for there, back in ((w.before, 'after'), (w.after, 'before')):
                if len(there) == 1 and len(getattr(there[0], back)) == 1 and there[0].n == w.n and 'placement' in there[0].tags:
                    w.axis = there[0].axis
    for w in out:
        w.lay(beyond(w, 'before'), beyond(w, 'after'))
    for node in begins.keys() | ends.keys():
        meet(ends[node], begins[node])
    return out


def curve(before, own, after):
    """(points along a curve through the corners of a road, which ones are the first and the last of its `own`)."""
    c = np.vstack([before, own, after])
    step = np.diff(c, axis=0)
    length = np.hypot(*step.T)
    unit = step / length[:, None]
    # at a corner mostly the direction of the shorter side, as a circle through the three has it
    inner = unit[:-1] * length[1:, None] + unit[1:] * length[:-1, None]
    tangent = np.vstack([unit[:1], inner, unit[-1:]])
    tangent /= np.maximum(np.linalg.norm(tangent, axis=1), 1e-9)[:, None]
    # it leaves a long side no further than the short one beside it, and neither by more than BULGE (a cubic's most is 4/27)
    short = np.minimum(np.r_[length[:1], length], np.r_[length, length[-1:]])
    half_turn = np.r_[0, np.linalg.norm(np.diff(unit, axis=0), axis=1) / 2, 0]
    tangent *= np.minimum(short, BULGE * 27 / 4 / np.maximum(half_turn, 1e-9))[:, None]
    at = np.r_[0, np.cumsum(length)]
    every = np.union1d(np.arange(0, at[-1]), at)
    k = np.clip(np.searchsorted(at, every, 'right') - 1, 0, len(length) - 1)
    t = ((every - at[k]) / length[k])[:, None]
    points = c[k] + t ** 2 * (3 - 2 * t) * step[k] + t * (1 - t) ** 2 * tangent[k] - t ** 2 * (1 - t) * tangent[k + 1]
    return points, *np.searchsorted(every, at[[len(before), len(before) + len(own) - 1]])


def beyond(way, side):
    """The corners of the road within BEYOND m `before` or `after` a way, in its direction: of the ways there the straightest on,
    or the only one however it bends."""
    back = 'after' if side == 'before' else 'before'
    found, far = [], 0
    turned = slice(None, None, -1) if side == 'before' else slice(None)
    corners = way.corners[turned]
    while far < BEYOND:
        ahead = corners[-1] - corners[-2]
        straight = lambda c: (c[1] - c[0]) @ ahead / np.linalg.norm(c[1] - c[0]) / np.linalg.norm(ahead)
        there = getattr(way, side)
        only = len(there) == 1 and len(getattr(there[0], back)) == 1
        nexts = [v for v in there if only or straight(v.corners[turned]) > math.cos(BEND)]
        if not nexts:
            break
        way = max(nexts, key=lambda v: straight(v.corners[turned]))
        corners = way.corners[turned]
        found += list(corners[1:])
        far += np.hypot(*np.diff(corners, axis=0).T).sum()
    return np.array(found).reshape(-1, 2)[turned]


def meet(ends, begins):
    """Lets the ways that end and begin at a node do so at one place, that of the one with the most lanes."""
    places = [(w, -1) for w in ends] + [(w, 0) for w in begins]
    lead, end = max(places, key=lambda place: place[0].rank)
    at = lead.p[end]
    for w, end in places:
        off = at - w.p[end]
        if np.hypot(*off) > 0.001:
            by = w.fade(4 * SMOOTH, bool(end), share=0.5)[:, None] * off
            w.set(w.p + by, w.ahead * w.length / (len(w.s) - 1) + np.gradient(by, axis=0))


def facing(points, way, others, tree):
    """How far to the left of each of `points`, one for each cross-section of a way or of a row of them, a line of the carriageway in
    the other direction is, inf where none is near or it crosses this one, and which; `others`: [(that line's points, the directions
    there, its level at each)], with their `tree`."""
    levels = np.broadcast_to(way.layer, len(points))
    out, which = np.full(len(points), np.inf), np.full(len(points), -1)
    rays = shapely.linestrings(np.stack([points - way.left * ASIDE, points + way.left * ASIDE], axis=1))
    for k, j in zip(*tree.query(rays, 'intersects')):
        line, ahead, layer = others[j]
        at = np.argmin(((line - points[k]) ** 2).sum(1))
        # a road on another level can cross at a narrow angle
        opposite = ahead[at] @ way.ahead[k] < (-0.7 if layer[at] == levels[k] else -0.98)
        if opposite and CROSSING < (far := (line[at] - points[k]) @ way.left[k]) < out[k]:
            out[k], which[k] = far, j
    return out, which


def left_edges(ways):
    """facing()'s `others` and their `tree`, of each way's left edge line."""
    lefts = [(w.line(w.edges[:, 0]), w.ahead, np.full(len(w.p), w.layer)) for w in ways]
    return lefts, shapely.STRtree([shapely.LineString(line) for line, *_ in lefts])


def apart(ways):
    """{way with more than one lane: (how far to the right it may have to be moved, how far left of its edge line the middle between both
    carriageways is)}. Where a lane was added, OpenStreetMap's axis often is still the middle of the others, and the lanes reach into the median. It is the one with
    more lanes that is moved then, or both by half. The axis of a single lane is its middle."""
    lefts, tree = left_edges(ways)
    out = {}
    for w, (line, *_) in zip(ways, lefts):
        if w.n == 1:
            continue
        room, which = facing(line, w, lefts, tree)
        near = np.isfinite(room)
        if near.any():
            between, other = float(np.percentile(room[near], 10)), ways[np.bincount(which[near]).argmax()]
            out[w] = max(0, MEDIAN - between) * (w.n > other.n or 0.5 * (w.n == other.n)), between / 2
    return out


def measure(ways, scan):
    """Puts each way's edges where the laser scan shows its edge lines (`scan`: a road_scan.Scan). Where it shows none, the
    stretches before and after say how wide the lanes are and how far off the axis is."""
    middle = apart(ways)
    measured = functools.cache(lambda way: seen(way, scan, *middle.get(way, (0, np.inf))))
    for w in ways:
        if measured(w) is None and (found := lent(w, measured)):
            w.width, shift = np.average([f[:2] for f in found], axis=0, weights=[f[2] for f in found])
            w.axis += shift / w.width
            w.edges[:] = w.axis * w.width, (w.axis - w.n) * w.width


def lent(way, measured):
    """[(the lanes' width, how far off the axis is, what it counts)] of the nearest stretch that the scan shows before and after a
    way, the nearer one counting for more. `measured(way)`: seen()."""
    found = []
    for side in ('before', 'after'):
        v, far = way, way.length / 2
        while far < BORROW and len(getattr(v, side)) == 1:
            v = getattr(v, side)[0]
            if (v.n == 1) == (way.n == 1) and (known := measured(v)):
                found.append((*known, 1 / (far + v.length / 2)))
                break
            far += v.length
    return found


def seen(way, scan, by, room):
    """Puts a way's edges where the scan shows them, at their usual places or `by` m to the right of them (apart()), and finds its dashes and arrows: (the lanes' width, how far to the left of
    the axis they are), or None where it doesn't show them."""
    # the stretch with the opened shoulder was being rebuilt when it was scanned
    road = None if way.tunnel or 'variable' in way.tags.get('access:lanes', '') else scan.road(shapely.LineString(way.p))
    mapped, moved = way.axis, way.axis - by / LANE
    tries = [(axis, edges_seen(way, road, axis, room + (mapped - axis) * LANE)) for axis in ([moved, mapped] if by else [mapped])] if road else []
    way.axis, found = max(tries, key=lambda t: t[1][3] if t[1] else 0, default=(moved, None))
    if found is None:
        way.edges[:] = moved * LANE, (moved - way.n) * LANE
        way.axis = moved
        return None
    way.edges, way.width, shift, _ = found
    way.axis += shift / way.width
    for i, kind in dividers(way):
        for aside, dashes in LINES[kind]:
            if dashes and (found := road.rhythm(way.s, way.place(i) + aside, *DASHES[dashes])):
                way.rhythm[dashes] = max(found, way.rhythm.get(dashes, found), key=lambda f: f[2])
        if kind == 'entry':
            way.arrows[i] = filled(road.symbols(ARROW, way.s, way.place(i) - way.width / 2))
    return way.width, shift


def edges_seen(way, road, axis, room=np.inf):
    """(a way's edges, its lanes' width, how far off the `axis` is, in how many places an edge line is seen) as the scan along it shows
    them, or None; the left one is at most `room` m left of its usual place. Where it shows only one, the other follows from the lanes'
    usual width."""
    usual = [axis * LANE, (axis - way.n) * LANE]
    # where a lane is still beginning or ending the line isn't the edge's
    clear = ENDS if any(v.n != way.n for v in way.before) and ENDS < 0.5 * way.length else 0
    windows = max(1, len(road.windows()))
    edges, places = [], 0
    for where, most in zip(usual, (room, np.inf)):
        found = road.line(where, SEEN, most)
        found = found[found[:, 0] >= clear]
        places += len(found)
        edges.append(np.interp(way.s, *found.T) if len(found) >= 0.4 * windows or len(found) > 5 else None)
    if all(e is None for e in edges):
        return None
    if all(e is not None for e in edges):
        low, high = ALONE_WIDE if way.n == 1 else LANES
        wide = (edges[0] - edges[1]) / way.n
        width = float(np.median(wide))
        fits = (wide > low) & (wide < high)
        if not low <= width <= high or not fits.any():
            return None
        shift = float(np.median(edges[0] - axis * width))
        edges = [np.interp(way.s, way.s[fits], e[fits]) for e in edges]
    else:
        side = int(edges[0] is None)
        width, shift = LANE, float(np.median(edges[side])) - usual[side]
        edges[1 - side] = edges[side] + (2 * side - 1) * way.n * LANE
    return np.stack([ndimage.gaussian_filter1d(e, 5, mode='nearest') for e in edges], axis=1), width, shift, places


def filled(places):
    """The places of arrows along a lane, (way along it, m left of the axis), with those between them that a vehicle hid: where the
    others are evenly apart."""
    if len(places) < 3:
        return places
    gaps = np.diff([at for at, _ in places])
    apart = float(np.median(gaps))
    whole = np.round(gaps / apart).astype(int)
    hidden = [tuple(np.add(a, np.subtract(b, a) * k / n)) for a, b, gap, n in zip(places, places[1:], gaps, whole)
              if abs(gap - n * apart) < 0.1 * gap for k in range(1, n)]
    return sorted([*places, *hidden])


def beside(points, way):
    """How far to the left of a way's axis points are."""
    k = np.argmin(((points[:, None] - way.p[None]) ** 2).sum(-1), axis=1)
    return ((points - way.p[k]) * way.left[k]).sum(1)


def from_left(branches, tail):
    """The branches of a fork from left to right, as they lie some way on."""
    order, left = slice(None, None, -1 if tail else 1), branches[0].left[-1 if tail else 0]
    return sorted(branches, key=lambda w: (w.p[order][:21][-1] - w.p[order][0]) @ left, reverse=True)


def join(ways):
    """Moves the ways' edges so that they meet where one goes on into the next, a lane begins or ends over some m, and the branches of a fork each begin on their own lanes."""
    wanted, forks = [], []
    for w in ways:
        for others, end in ((w.after, False), (w.before, True)):   # where w ends; where it begins
            backs = [v.before if not end else v.after for v in others]
            if len(others) == 1 and len(backs[0]) == 1:
                if end:
                    continue   # once for each pair
                v = others[0]
                over = ENDS if w.n > v.n else BEGINS if w.n < v.n else JOIN
                wanted.append((v, w, over))
                if w.n > v.n:
                    v.ending = int(np.argmax(np.abs(w.edges[-1] - v.edges[0])))
            elif len(others) > 1 and all(len(b) == 1 for b in backs):
                own = w.edges[0 if end else -1]
                row = from_left(others, end)
                lead = max(row, key=lambda v: v.rank)
                # lanes that merge into their neighbour here go on into no branch
                turns = [] if end else w.tags.get('turn:lanes', '').split('|')
                spare = max(0, w.n - sum(v.n for v in row))
                lost = [min(spare, next((k for k, t in enumerate(turns[::d]) if not t.startswith('merge')), 0)) for d in (1, -1)]
                # more lanes than there were: unless one may be used for both ways, those of the branch to the side begin after the fork
                shared = any(';' in t for t in turns)
                more = 0 if shared else max(0, sum(v.n for v in row) + sum(lost) - w.n)
                begin = dict.fromkeys(row, 0)
                for v in sorted(row, key=lambda v: v.rank):
                    if v is not lead:
                        begin[v] = min(more, v.n - 1)
                        more -= begin[v]
                for k, v in enumerate(row):
                    there, outer = v.n - begin[v], int(k >= row.index(lead))   # the side on which they begin
                    last = w.n - lost[1] - there
                    first = lost[0] if k == 0 else last if k == len(row) - 1 else min(first, last)
                    top = own[0] - (first - begin[v] * (1 - outer)) * w.width
                    part(v, end, np.array([top, top - v.n * w.width]), lead)
                    v.edges[:, outer] += (2 * outer - 1) * begin[v] * w.width * v.fade(BEGINS, end)
                    first += there
                    if not shared and not more and v is not lead and v.layer == lead.layer:   # each has lanes of its own
                        forks.append((v, lead, end, int(k < row.index(lead))))
                for side, n in enumerate(lost):
                    w.edges[:, side] += (2 * side - 1) * n * w.width * w.fade(ENDS, tail=True)
    for v, w, over in wanted:
        v.edges += v.fade(over)[:, None] * (w.edges[-1] - v.edges[0])
    for w in ways:
        w.edges = eased(w.edges, SMOOTH * (len(w.s) - 1) / w.length)
    for fork in forks:
        aside(*fork)
    smooth(ways)
    line_up(ways)


def eased(edges, wide):
    """Lines without corners: smoothed over `wide` cross-sections, but for their ends, where others go on."""
    n = math.ceil(4 * wide)
    return ndimage.gaussian_filter1d(np.pad(edges, ((n, n), (0, 0)), 'reflect', reflect_type='odd'), wide, axis=0)[n:-n]


def part(way, tail, target, lead):
    """Keeps a branch of a fork on its lanes (`target`, its edges there) until its own axis has left them. `lead` is the branch that goes straight on."""
    order = slice(None, None, -1) if tail else slice(None)
    edges, points = way.edges[order], way.p[order]
    shift = target - edges[0]
    if np.abs(shift).max() < 0.05:
        return
    if way is lead:
        way.edges += way.fade(2 * JOIN, tail)[:, None] * shift
        return
    near = min(len(points), round(PART / STEP))
    away = beside(points[:near], lead)
    share = np.clip(1 - away / (shift.mean() or 1), 0, 1)
    share = np.minimum.accumulate(share)
    if share[-1] > 0:   # hardly leaves it: over the whole length
        share *= 1 - ramp(np.linspace(0, 1, near))
    edges[:near] += share[:, None] * shift


def smooth(ways):
    """Takes out the corners that edge lines have where they go on from one way into the next, and keeps both directions MEDIAN apart."""
    meeting = []
    for w in ways:
        for side in (0, 1):
            end = w.line(w.edges[:, side])[-1]
            for v in w.after:
                # a ramp's line only if it is the same one, as it is to leave there
                if (off := w.meets_line(end, v.line(v.edges[:, side])[0])) < (0.05 if w.link or v.link else SAME_LINE):
                    meeting.append((off, w, side, v))
    after, taken = {}, set()
    for _, w, side, v in sorted(meeting, key=lambda m: m[0]):
        if (w, side) not in after and (v, side) not in taken:
            after[w, side] = v
            taken.add((v, side))
    lefts, tree = left_edges(ways)
    for w, (line, *_) in zip(ways, lefts):
        if not w.link and w.n > 1:   # as in apart()
            near = np.clip(MEDIAN - facing(line, w, lefts, tree)[0], 0, None) / 2
            w.edges -= near[:, None]
    firsts = after.keys() - {(v, side) for (_, side), v in after.items()}
    for w, side in sorted(firsts, key=lambda f: (f[0].ids, f[1])):
        row = [w]
        while (v := after.get((row[-1], side))) is not None:
            row.append(v)
        lines = [v.line(v.edges[:, side]) for v in row]
        whole = np.vstack([lines[0], *(line[1:] for line in lines[1:])])
        motorway = [v.tags['highway'] == 'motorway' for v in row]
        even, k = without_corners(whole, np.r_[motorway[0], np.repeat(motorway, [len(v.s) - 1 for v in row])]), 0
        for v, line in zip(row, lines):
            v.edges[:, side] += ((even[k:k + len(v.s)] - line) * v.left).sum(1)
            k += len(v.s) - 1


def line_up(ways):
    """Brings the lines between lanes together where they go on from one way into the next a little to the side, half way each."""
    ends = lambda some, k: [(w, i, w.line(w.place(i))[k]) for w in some for i, _ in dividers(w)]
    moves = []
    for w in ways:
        for v in w.after:
            # of the ways that meet there, as a fork's branches have some of the lines each
            comes, goes = ends(v.before, -1), ends(w.after, 0)
            if not comes or not goes:
                continue
            far = np.array([[u.meets_line(one, other) for _, _, other in goes] for u, _, one in comes])
            for a, b in enumerate(far.argmin(1)):
                if comes[a][0] is w and goes[b][0] is v and far[:, b].argmin() == a and np.isfinite(far[a, b]):
                    by = (goes[b][2] - comes[a][2]) / 2
                    moves += [(w, comes[a][1], True, by @ w.left[-1]), (v, goes[b][1], False, -by @ v.left[0])]
    for way, i, tail, by in moves:
        way.nudge[i] += by * way.fade(JOIN, tail, 1 / 2)


def without_corners(line, motorway):
    """An edge line smoothed, and more so where it turns more tightly than a motorway does; `motorway`: which of its points are on one,
    as ramps and expressways do turn so."""
    wide = SMOOTH / STEP
    even = eased(line, wide)
    even = 2 * even - eased(even, wide)   # as in lay(), or bends would come out too tight
    far = round(wide)
    if len(line) <= far + 2:
        return even
    for more in (2, 4):
        turn = np.unwrap(np.arctan2(*np.diff(even, axis=0).T[::-1]))
        length = np.r_[0, np.cumsum(np.hypot(*np.diff(even, axis=0).T))]
        # over some SMOOTH m along it, at the middle of each
        half = far // 2
        tight = np.zeros(len(line))
        tight[half + 1:half + 1 + len(turn) - far] = np.abs(turn[far:] - turn[:-far]) > (length[far + 1:] - length[:-far - 1]) / TIGHTEST
        tight[~motorway] = 0
        if not tight.any():
            break
        share = ndimage.gaussian_filter1d(ndimage.maximum_filter1d(tight, round(4 * more * wide) + 1), more * wide / 2)[:, None]
        even = even * (1 - share) + eased(line, more * wide) * share
    return even


def aside(way, lead, tail, side):
    """Moves a branch of a fork off the lanes of the one that goes straight on, where it isn't yet beside them; `side`: its own that is
    towards those."""
    order = slice(None, None, -1) if tail else slice(None)
    near = way.line(way.edges[:, side])[order][:round(PART / STEP)]
    k = np.argmin(((near[:, None] - lead.p[None]) ** 2).sum(-1), axis=1)
    over = ((near - lead.p[k]) * lead.left[k]).sum(1) - lead.edges[k, 1 - side]
    over = np.clip(over if side == 0 else -over, 0, None)
    if over.max() > LANE:
        return   # it goes over to the other side
    over[0] = 0
    way.edges[order][:len(near)] -= ((1 - 2 * side) * over * (1 - ramp(np.linspace(-1, 1, len(near)))))[:, None]


def chain(ways):
    """Places the dashes of each way: they are side by side in all its lanes, and go on from one way into the next."""
    best = lambda some: max(some, key=lambda w: (w.rank, w.length, w.ids), default=None)
    ahead = {w: v for w in ways if (v := best(w.after)) is not None and best(v.before) is w}
    goes_in, rows, have = set(ahead.values()), [], set()
    for first in [*(w for w in ways if w not in goes_in), *ways]:   # those of a ring last
        row, w = [], first
        while w is not None and w not in have:
            row.append(w)
            have.add(w)
            w = ahead.get(w)
        if row:
            rows.append(row)
    # the ramps' dashes go by those of the motorway
    rows.sort(key=lambda row: max((w.rank, w.length, w.ids) for w in row), reverse=True)
    for kind, lengths in DASHES.items():
        period = sum(lengths)
        for row in rows:
            ends = np.cumsum([0, *(w.length for w in row)])
            known = [(v.dashes[kind][-1] - v.length, period) for v in row[0].before if kind in v.dashes][:1]
            for w, at in zip(row, ends):
                if kind in w.rhythm:
                    # what is measured counts in the middle of a way; towards its ends the dashes may stretch to fit the next one's
                    first, apart, _ = w.rhythm[kind]
                    known += [(at + first + round((w.length * share - first) / apart) * apart, by) for share, by in ((1 / 4, period), (3 / 4, apart))]
            known += [(ends[-1] + v.dashes[kind][0], period) for v in row[-1].after if kind in v.dashes][:1]
            starts = spaced(known or [(0.0, period)], period, ends[-1])
            for w, at in zip(row, ends):
                w.dashes[kind] = starts[(starts > at - period) & (starts < at + w.length + period)] - at


def spaced(known, period, end):
    """Where dashes start from before 0 to past `end`, `period` m apart but for a STRETCH, through those of the `known` ones, (where, how
    far apart the dashes before it are), that this allows."""
    out = [np.array([known[0][0]])]
    for at, apart in known[1:]:
        last = out[-1][-1]
        if (n := round((at - last) / apart)) > 0 and abs((at - last) / n - period) <= STRETCH * period:
            out.append(last + np.arange(1, n + 1) * (at - last) / n)
    first, last = out[0][0], out[-1][-1]
    before, past = (max(0, math.ceil(far / period)) + 1 for far in (first, end - last))
    return np.concatenate([first - np.arange(before, 0, -1) * period, *out, last + np.arange(1, past + 1) * period])


def along(at, way, values):
    """The points or directions at `at`, of those at each `way` along something."""
    return np.stack([np.interp(at, way, v) for v in values.T], axis=-1)


def strip(way, offsets, width, start, end):
    """The paint of a line from `start` to `end` m along a way."""
    if end - start < 0.3:
        return None
    at = np.r_[start, way.s[(way.s > start + 0.05) & (way.s < end - 0.05)], end]
    middle = shapely.LineString(along(at, way.s, way.line(offsets)))
    return middle.buffer(width / 2, cap_style='flat', join_style='mitre')


def line(way, offsets, width, dashes=None, start=0.0, end=None):
    """A line along a way, in pieces or in its `dashes`, a kind of DASHES, of which only whole ones are painted."""
    end = way.length if end is None else end
    if not dashes:
        starts, dash = np.arange(start, end, PIECE), PIECE
    else:
        starts, dash = way.dashes[dashes], DASHES[dashes][0]
        # one that a way's end cuts is painted if the next way has the rest of it
        whole = (starts >= start) & (starts + dash <= end)
        if start == 0:
            whole |= (starts < 0) & carried(way, offsets, dashes, starts, False)
        if end == way.length:
            whole |= (starts + dash > end) & (starts < end) & carried(way, offsets, dashes, starts, True)
        starts = starts[whole]
    for a in starts:
        if (band := strip(way, offsets, width, max(a, start), min(a + dash, end))) is not None:
            yield band


def carried(way, offsets, dashes, starts, tail):
    """Which of the dashes that begin at `starts` are also those of a line that goes on past a way's start, or its end (`tail`)."""
    there, here, other = (way.after, -1, 0) if tail else (way.before, 0, -1)
    at, found = way.line(offsets)[here], np.zeros(len(starts), bool)
    for v in there:
        for i, kind in dividers(v):
            place = v.place(i)
            # as painted() has it
            if min(v.edges[other, 0] - place[other], place[other] - v.edges[other, 1]) > NARROW and any(
                    name == dashes and np.isfinite(way.meets_line(at, v.line(place + aside)[other], here)) for aside, name in LINES[kind]):
                own = v.dashes[dashes] + (way.length if tail else -v.length)
                found |= (np.abs(starts[:, None] - own) < 0.3).any(1)
    return found


def arrow(way, at, aside):
    """An entry lane's arrow at `at` m along a way and `aside` m left of its axis."""
    (ax, ay), (lx, ly), (x, y) = (along(at, way.s, values) for values in (way.ahead, way.left, way.p))
    x, y = x + aside * lx, y + aside * ly
    return shapely.affinity.affine_transform(shapely.union_all(ARROW.strokes, grid_size=0.001), [ax, lx, ay, ly, x, y])


def dividers(way):
    """The lines between a way's lanes: (lane on the left, 'lane', 'exit' or 'entry', or 'no' where none may change)."""
    if way.tags.get('lane_markings') == 'no':
        return
    values = lambda key: (v + [''] * way.n)[:way.n] if (v := way.tags.get(key, '').split('|')) else []
    turns, change = values('turn:lanes'), values('change:lanes')
    for i in range(1, way.n):
        left, right = turns[i - 1], turns[i]
        if way.tags['highway'] in ('motorway', 'trunk') or 'merge' in left + right:
            if right in EXIT and left not in EXIT:
                yield i, 'exit'
                continue
            if right in MERGE and left not in MERGE:
                yield i, 'entry'
                continue
        both = change[i - 1] in ('no', 'not_right', 'only_left') and change[i] in ('no', 'not_left', 'only_right')
        yield i, 'no' if both else 'lane'


def near_ways(way):
    """The ways that one comes to from a way within three steps."""
    seen, edge, found = {way}, [way], []
    for _ in range(3):
        beside = [v for w in edge for v in (*w.before, *w.after, *(u for b in w.before for u in b.after), *(u for a in w.after for u in a.before))]
        edge = [v for v in dict.fromkeys(beside) if v not in seen]
        seen.update(edge)
        found += edge
    return found


def paint(ways, scan, streets=()):
    """[(way, kind, polygon)] of all the ways' paint; `scan`: a road_scan.Scan; `streets`: (area, level, node ids) of the other
    streets, which the edge lines stop at."""
    near_of = {w: near_ways(w) for w in ways}
    areas = {v: v.area(0.15) for v in {v for w in ways for v in (w, *near_of[w])}}
    tree = shapely.STRtree([area for area, _, _ in streets])
    out, forks = [], {}
    for w in ways:
        if not w.tunnel:
            own = shapely.box(*areas[w].bounds).buffer(5)
            near = [v for v in near_of[w] if w.meets(v.layer, v.ids) and shapely.intersects(own, areas[v])]
            crossing = [streets[i][0] for i in tree.query(own) if w.meets(*streets[i][1:])]
            out += [(w, *mark) for mark in painted(w, near, areas, crossing)]
        # where it or its neighbours part, once for each node, however many ways meet there
        forks |= {(v.ids[-1], False): v.after for v in (w, *w.before) if len(v.after) > 1}
        forks |= {(v.ids[0], True): v.before for v in (w, *w.after) if len(v.before) > 1}
    for (_, tail), others in forks.items():
        out += hatching(others, tail, areas, scan)
    return out


def painted(way, near, areas, crossing):
    """[(kind, polygon)] of a way's lines and arrows. `near`: the ways beside it, whose lanes have none of its edge lines, and no
    line where they go first; `areas`: of each way; `crossing`: the areas of the streets that it meets."""
    rank = lambda w: (w.rank, w.length, w.ids[0])
    beside = shapely.union_all([areas[v] for v in near] + crossing)
    first_there = shapely.union_all([areas[v] for v in near if rank(v) > rank(way)] + crossing)
    out = []

    def add(kind, bands, away=first_there, whole=False):
        out.extend((kind, p) for band in bands for p in shapely.get_parts(shapely.difference(band, away))
                   if p.geom_type == 'Polygon' and p.area > max(0.05, WHOLE * band.area * whole))

    if crossing:
        # where one edge line has come to a street the other ends too
        street, lines = shapely.union_all(crossing), [way.line(way.edges[:, side]) for side in (0, 1)]
        there = np.flatnonzero(np.any([shapely.contains_xy(street, line) for line in lines], axis=0))
        left, right = (way.line(way.edges[:, side] + by) for side, by in ((0, EDGE), (1, -EDGE)))
        reach = [between(left[part], right[part]) for i in there for part in [slice(max(i - 1, 0), i + 2)]]
        beside = shapely.union_all([beside, *reach])
    for side, inwards in ((0, -1), (1, 1)):
        add('edge', line(way, way.edges[:, side] + inwards * EDGE / 2, EDGE), beside)
    if way.ending is not None:
        # the dashes beside an ending lane go on until it is gone
        edge = way.edges[-1, way.ending]
        wide = np.flatnonzero(np.abs(way.edges[:, way.ending] - edge) > 2 * EDGE)
        if len(wide):
            add('lane', line(way, np.full(len(way.p), edge), LINE, 'exit', 0, min(ENDS, way.s[wide[-1]])), whole=True)
    for i, kind in dividers(way):
        offsets = way.place(i)
        # where the lane is still narrow there is no line yet
        clear = np.flatnonzero(np.minimum(way.edges[:, 0] - offsets, offsets - way.edges[:, 1]) > NARROW)
        if not len(clear):
            continue
        start, end = way.s[clear[0]], way.s[clear[-1]]
        last = end - min(ALONE, (end - start) / 2) if kind == 'entry' and not goes_on(way, MERGE) else end
        for aside, dashes in LINES[kind]:
            # the unbroken line beside an exit lane is along its second half only
            half = kind == 'exit' and not dashes and (len(way.after) > 1 or not goes_on(way, EXIT))
            add('lane', line(way, offsets + aside, LINE, dashes, max(start, way.length / 2) if half else start, last), whole=bool(dashes))
        if last < end:
            add('lane', line(way, offsets, LINE, 'exit', last, end), whole=True)
        # not across an edge line, where the scan's lane and the one drawn are apart
        arrows = [arrow(way, *place) for place in way.arrows.get(i, [])]
        add('arrow', [p for p in arrows if areas[way].covers(p)])
    return out


def goes_on(way, turns):
    """Whether a lane with one of these `turns` goes on after a way."""
    return any(t in turns for v in way.after for t in v.tags.get('turn:lanes', '').split('|'))


def hatching(branches, tail, areas, scan):
    """[(way, 'hatching', bar)] between the edge lines of a fork's branches, until they are HATCHED m apart or the scan shows no
    more; half way between along and across where it shows none."""
    out = []
    order = slice(None, None, -1) if tail else slice(None)
    row = [w for w in from_left(branches, tail) if not w.tunnel]
    for a, b in zip(row, row[1:]):
        n = min(len(a.p), len(b.p), round(2 * PART / STEP))
        # from the right edge of the one on the left to the left edge of the other
        one, two = a.line(a.edges[:, 1])[order][:n], b.line(b.edges[:, 0])[order]
        k = np.argmin(((one[:, None] - two[None, :n + 20]) ** 2).sum(-1), axis=1)
        wide = ((one - two[k]) * a.left[order][:n]).sum(1)
        # from where the lines part for good
        last = next(iter(np.flatnonzero(wide > HATCHED)), n - 1)
        first = max(np.flatnonzero(wide[:last] <= 0.5), default=-1) + 1
        if last - first < 2:
            continue
        band = lambda i, j: between(one[i:j + 1], two[k[i:j + 1]]).buffer(0)
        here = slice(first, last + 1)
        line = middle_line(one[here], two[k[here]], a.ahead[order][here], a.left[order][here])
        turned, origin, period, end = bars_seen(scan, band, first, last, line) or (45, 0, BAR + BAR_GAP, first)
        # what the scan doesn't show is hatched only where it is narrow
        last = max(end, next(iter(first + np.flatnonzero(wide[first:last] > HATCHED_UNSEEN)), last))
        room = shapely.difference(band(first, last), shapely.union(areas[a], areas[b]))
        drawn = shapely.Polygon()
        for middle, slant in bars(line, turned, origin, period):
            bar = shapely.LineString([middle - 2 * HATCHED * slant, middle + 2 * HATCHED * slant]).buffer(BAR / 2, cap_style='flat')
            bar = shapely.intersection(room, bar)
            if bar.intersects(drawn):
                continue   # in a sharp bend they would cross
            drawn = shapely.union(drawn, bar)
            out += [(max(a, b, key=lambda w: w.rank), 'hatching', p) for p in shapely.get_parts(bar) if p.geom_type == 'Polygon' and p.area > LEAST_BAR]
    return out


def middle_line(one, two, ahead, left):
    """(the corners midway between two lines, the road's direction at each and that to its left), with one more at either end, as far on
    as a bar there reaches in between."""
    middle = (one + two) / 2
    far = 2 * HATCHED * np.sign((middle[-1] - middle[0]) @ ahead[0])
    ends = lambda v: np.vstack([v[:1], v, v[-1:]])
    return np.vstack([middle[0] - far * ahead[0], middle, middle[-1] + far * ahead[-1]]), ends(ahead), ends(left)


def across_bars(line, turned):
    """(the direction across bars that are `turned` degrees from the road, how far on across them one is) at each corner of a
    middle_line(). They turn with the road."""
    middle, ahead, left = line
    across = math.cos(math.radians(turned)) * left - math.sin(math.radians(turned)) * ahead
    return across, np.r_[0, np.cumsum((np.diff(middle, axis=0) * (across[1:] + across[:-1]) / 2).sum(1))]


def bars(line, turned, origin, period):
    """[(the middle of a bar, its direction)] along a middle_line(), where one starts at `origin` m across them and the next `period` m on."""
    across, far = across_bars(line, turned)
    order = np.argsort(far)
    for bar in range(math.ceil((far.min() - origin) / period), math.floor((far.max() - origin) / period) + 1):
        at = origin + bar * period + BAR / 2
        middle, beside = (along(at, far[order], values[order]) for values in (line[0], across))
        yield middle, np.array([beside[1], -beside[0]])


def bars_seen(scan, band, first, last, line):
    """(the degrees between bars and road, where across them one starts, its width with the gap, the last cross-section they reach) of
    the hatching that the scan shows in `band(i, j)`, from one cross-section to another, along its middle_line(), or None."""
    cloud, steps = scan.cloud(band(first, last).bounds), round(HATCH_PART / STEP)
    near = cKDTree(line[0]).query(cloud[:, :2])[1]
    off = cloud[:, :2] - line[0][near]
    at = {turned: far[near] + (off * across[near]).sum(1) for turned in BAR_TURNS for across, far in [across_bars(line, turned)]}
    parts = [(end, shapely.contains_xy(band(i, end), cloud[:, :2])) for i in range(first, max(last - steps // 2, first + 1), steps // 2)
             if (end := min(i + steps, last))]
    # the clearest pattern in any stretch of it, and how far on it goes
    found = [(*pattern, turned) for _, part in parts for turned in BAR_TURNS for gap in BAR_GAPS
             if (pattern := rhythm(at[turned][part], cloud[part, 3], BAR, gap))]
    if not found:
        return None
    origin, period, _, turned = max(found, key=lambda f: f[2])
    if abs(turned) < BAR_LEAST:
        return None
    return turned, origin, period, max([end for end, part in parts if shown(at[turned][part], cloud[part, 3], origin, period, BAR) > HATCH_ON],
                                       default=first)
