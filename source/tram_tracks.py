"""The trams' tracks as they are laid, for the rails (swissrails.py) and the trams on them (transit.py):
OpenStreetMap's tracks, which say what joins what, moved onto the cadastral survey's (its Bahngeleise, the
tracks' middles, measured to a few cm, with true arcs), and bent as a tram's track is.

The rules for a tram's track of one metre are the AB-EBV's (the federal rules for railways, edition of 2024, sheets
4 M to 16 M, https://www.bav.admin.ch), and are what a fit is checked against (tram_tracks_test.py, and
`python3 source/tram_tracks.py` for the whole city):
- a straight and an arc are joined by a curve whose curvature changes evenly, a clothoid (4.1);
- no arc is tighter than 20 m, in a turning loop 15 m (5.2). Bern's are older in places: the survey has arcs of
  15 to 17 m in its loops and at some corners, and its Tramlinks take 16.5 m (Stadler's data sheet);
- up and down it bends no tighter than 500 m, at least 300 m (7.3): FIT_TRAM in transit.py.

So all the tracks are found at once, as points a metre apart: each near where it was measured, with the change of
the curvature along each way a tram can go as small as that allows (the third differences, whose least squares are
clothoids where nothing was measured). A switch's point is one point on both its tracks, which so leave it in
one direction."""
import itertools, math
from collections import defaultdict

import numpy as np
import shapely
from scipy import sparse
from scipy.sparse.linalg import spsolve
from scipy.spatial import cKDTree

import park_railway
import transit_network
from transit_paths import is_tram

STEP = 1.0         # m between the points of a track
NEAR = 2.2         # m: a surveyed track this close to the map's, and going the same way (ALIKE), may be the same one
ALIKE = math.cos(math.radians(15))
BESIDE = (2.0, 4.5)   # m from a track to the one beside it on the map, which has a surveyed track of its own, on that
APART = 1.5        # side of this one's and no closer than this: two tracks don't share one where the map is off
CHOICES = 3        # surveyed tracks looked at for each point
SURVEYED = 0.03    # m: how far off its track a surveyed point is, about
MAPPED = 0.25      # and one of OpenStreetMap's lines (half of them are within 14 cm of the survey's)
SWITCH = 5.0       # and a switch's point on the map, which is as often as not some way along from where it is
ALONG = 4.0        # and along its track, where nothing says it
STIFF = 1e4        # what the curvature's change weighs, against 1 / m² for a point's distance
ROUNDS = 8         # of looking again for the surveyed track beside each point
OUTLIER = 3        # times as far off as such a point is, from where it counts for less
ONWARD = math.cos(math.radians(40))   # a tram goes on from one track into another that turns no more than this
SPLIT = (0.12, 0.5)   # m: two surveyed tracks this far apart beside a point (a switch) don't say which is its own;
                   # less is one track, or its arc


class Tracks:
    """The trams' tracks as points STEP m apart: `points` (n × 2), `rows` of each way, the links it consists of,
    and `fours`, each four points in a row along a way a tram can go."""

    def __init__(self, nodes, ways):
        self.ways = {w: [n for n in nds if n in nodes] for w, (tags, nds) in sorted(ways.items()) if is_tram(tags)}
        self.ways = {w: [n for n, m in zip(nds, [None, *nds]) if n != m] for w, nds in self.ways.items()}
        self.ways = {w: nds for w, nds in self.ways.items() if len(nds) > 1}
        # the nodes that stay points: a way's ends and where tracks meet
        times = defaultdict(int)
        for nds in self.ways.values():
            for k, n in enumerate(nds):
                times[n] += 1 if 0 < k < len(nds) - 1 else 2
        for tags, nds in ways.values():
            if 'railway' in tags and not is_tram(tags):
                for n in nds:
                    times[n] += n in times
        self.joint = {n for n, k in times.items() if k > 1}
        self.row, points = {}, []
        def add(p):
            points.append(p)
            return len(points) - 1
        self.links = defaultdict(list)     # way -> its rows, link after link, with the joints between
        for w, nds in self.ways.items():
            for n in nds:
                if n in self.joint and n not in self.row:
                    self.row[n] = add(nodes[n])
            cuts = [k for k, n in enumerate(nds) if n in self.joint]
            for a, b in zip(cuts, cuts[1:]):
                line = np.array([nodes[n] for n in nds[a:b + 1]], float)
                along = np.r_[0, np.cumsum(np.hypot(*np.diff(line, axis=0).T))]
                k = max(1, round(along[-1] / STEP))
                s = np.linspace(0, along[-1], k + 1)
                inner = [add((np.interp(x, along, line[:, 0]), np.interp(x, along, line[:, 1]))) for x in s[1:-1]]
                self.links[w].append([self.row[nds[a]], *inner, self.row[nds[b]]])
        self.points = np.array(points, float)
        self.chains = [link for links in self.links.values() for link in links if link[0] != link[-1] or len(link) > 3]
        self.fours = self.onward()

    def onward(self):
        """Each four points in a row along a way a tram can go."""
        beside = defaultdict(set)
        for link in self.chains:
            for a, b in zip(link, link[1:]):
                beside[a].add(b)
                beside[b].add(a)
        unit = lambda a, b: (self.points[b] - self.points[a]) / max(np.linalg.norm(self.points[b] - self.points[a]), 1e-9)
        # through each point, the pairs of its neighbours a tram goes between
        through = {}
        for p, near in beside.items():
            pairs = sorted(((float(unit(a, p) @ unit(p, b)), a, b) for a, b in itertools.combinations(sorted(near), 2)), reverse=True)
            pairs = [x for x in pairs if x[0] > ONWARD]
            if len(near) > 3:    # tracks that cross: each straight on
                taken, straight = set(), []
                for x in pairs:
                    if not taken & {*x[1:]}:
                        taken |= {*x[1:]}
                        straight.append(x)
                pairs = straight
            through[p] = {frozenset(x[1:]) for x in pairs}
        out = set()
        for b, near in beside.items():
            for c in near:
                for a in beside[b] - {c}:
                    if frozenset((a, c)) in through[b]:
                        for d in beside[c] - {b, a}:
                            if frozenset((b, d)) in through[c]:
                                out.add(min((a, b, c, d), (d, c, b, a)))
        return np.array(sorted(out), int).reshape(-1, 4)

    def headings(self):
        """The way each point's track goes (a unit vector, either way), NaN at a switch or crossing."""
        found = np.full((len(self.points), 2), np.nan)
        met = np.zeros(len(self.points), int)
        for link in self.chains:
            p = self.points[link]
            d = np.gradient(p, axis=0)
            found[link] = d / np.maximum(np.linalg.norm(d, axis=1), 1e-9)[:, None]
            met[[link[0], link[-1]]] += 1
        found[met > 2] = np.nan
        return found


def right(way):
    return np.stack([way[..., 1], -way[..., 0]], -1)


def neighbours(points, headings):
    """For each point the nearest one of another track beside it (BESIDE) on its left and on its right, or -1."""
    out = np.full((len(points), 2), -1)
    known = np.flatnonzero(np.isfinite(headings[:, 0]))
    pairs = cKDTree(points[known]).query_pairs(BESIDE[1], output_type='ndarray')
    a, b = known[np.vstack([pairs, pairs[:, ::-1]])].T
    d = points[b] - points[a]
    ahead, aside = np.abs((d * headings[a]).sum(1)), (d * right(headings[a])).sum(1)
    fits = (ahead < STEP) & (np.abs(aside) > BESIDE[0]) & (np.abs((headings[a] * headings[b]).sum(1)) > ALIKE)
    a, b, aside = a[fits], b[fits], aside[fits]
    order = np.argsort(-np.abs(aside))    # the nearest last, which stays
    out[a[order], (aside[order] > 0).astype(int)] = b[order]
    return out


def beside_survey(points, headings, tree, beside):
    """For each point the place on the surveyed track that is its own, and that track's direction; NaN where there is
    none within NEAR, or two that aren't one. Of the surveyed tracks near it (CHOICES) that is the one that leaves the
    tracks `beside` it (neighbours()) theirs, with the least distance for all of them."""
    n = len(points)
    at, along = np.full((2, n, CHOICES, 2), np.nan)
    off, split = np.full((n, CHOICES), np.inf), np.zeros((n, CHOICES), bool)
    known = np.flatnonzero(np.isfinite(headings[:, 0]))
    pick, found = tree.query(shapely.points(points[known]), predicate='dwithin', distance=NEAR)
    pick = known[pick]
    ends = shapely.get_coordinates(tree.geometries[found]).reshape(-1, 2, 2)
    p, h = points[pick], headings[pick]
    d = ends[:, 1] - ends[:, 0]
    length = np.linalg.norm(d, axis=1)
    u = d / length[:, None]
    q = ends[:, 0] + np.clip(((p - ends[:, 0]) * u).sum(1), 0, length)[:, None] * u
    fits = np.abs((u * h).sum(1)) > ALIKE
    pick, q, u, far = pick[fits], q[fits], u[fits], np.linalg.norm(q - p, axis=1)[fits]
    aside = ((q - points[pick]) * right(headings[pick])).sum(1)
    # the pieces of lines as tracks: those a little further aside than one line's next piece can be are others
    order = np.lexsort((far, pick))
    places = defaultdict(list)
    for k, i, x in zip(order.tolist(), pick[order].tolist(), aside[order].tolist()):
        gaps = [abs(x - y) for y in places[i]]
        if len(gaps) < CHOICES and all(g > SPLIT[0] for g in gaps):
            for j, g in enumerate(gaps):
                if g < SPLIT[1]:
                    split[i, j] = split[i, len(gaps)] = True
            at[i, len(gaps)], along[i, len(gaps)], off[i, len(gaps)] = q[k], u[k], far[k]
            places[i].append(x)
    # each choice's cost, the last one none, with the least its neighbours can then have
    cost = np.column_stack([off ** 2, np.full(n, NEAR ** 2)])
    for side in (0, 1):
        i = np.flatnonzero(beside[:, side] >= 0)
        j = beside[i, side]
        gap = ((at[j][:, None] - at[i][:, :, None]) * right(headings[i])[:, None, None]).sum(-1) * (1 if side else -1)
        theirs = np.where(gap >= APART, off[j][:, None] ** 2, np.inf).min(-1)
        cost[i] += np.minimum(np.column_stack([theirs, off[j].min(1) ** 2]), NEAR ** 2)
    best = cost.argmin(1)
    own = np.flatnonzero(best < CHOICES)
    q, u, far = np.full((n, 2), np.nan), np.full((n, 2), np.nan), np.full(n, np.inf)
    q[own], u[own], far[own] = at[own, best[own]], along[own, best[own]], off[own, best[own]]
    # each chose for itself: where two still have one track, as three in a row can, the nearer keeps it
    lost = split[np.arange(n), np.minimum(best, CHOICES - 1)] & (best < CHOICES)
    for side in (0, 1):
        i = np.flatnonzero(beside[:, side] >= 0)
        j = beside[i, side]
        gap = ((q[j] - q[i]) * right(headings[i])).sum(1) * (1 if side else -1)
        i, j = i[gap < APART], j[gap < APART]
        lost[np.where((far[i] > far[j]) | (far[i] == far[j]) & (i > j), i, j)] = True
    q[lost] = u[lost] = np.nan
    return q, u


def fit(tracks, survey):
    """Moves the tracks' points onto the survey's lines (`survey`, shapely's), as the head of this file says, and
    returns which of them the survey has."""
    pieces = [piece for line in survey for piece in zip(line.coords, line.coords[1:]) if math.dist(*piece) > 1e-6]
    tree = shapely.STRtree(shapely.linestrings(np.array(pieces).reshape(-1, 2, 2)))
    n, start, f = len(tracks.points), tracks.points, tracks.fours
    # the third differences over the distances there are, each weighed by the length it stands for
    gaps = np.maximum(np.linalg.norm(np.diff(start[f], axis=1), axis=2), 0.2)
    at = np.column_stack([np.zeros(len(f)), np.cumsum(gaps, axis=1)])
    third = 6 / np.prod(at[:, :, None] - at[:, None] + np.eye(4), axis=2)
    bend = third * np.sqrt(STIFF * at[:, 3:] / 3)
    bend = sparse.csr_matrix((bend.ravel(), (np.repeat(np.arange(len(f)), 4), f.ravel())), (len(f), n))
    bend = sparse.block_diag([bend.T @ bend] * 2)
    unbent = bend @ (start - start.mean(0)).T.ravel()
    beside = neighbours(start, tracks.headings())
    for _ in range(ROUNDS):
        now, headings = tracks.points, tracks.headings()
        q, u = beside_survey(now, headings, tree, beside)
        seen = np.isfinite(q[:, 0])
        # a point is held across its track, and along it only a little, so that they don't gather in the bends; a
        # switch's both ways
        across = np.nan_to_num(right(np.where(seen[:, None], u, headings)))
        switch = ~across.any(1)
        target = np.where(seen[:, None], q, start)
        sigma = np.where(seen, SURVEYED, np.where(switch, SWITCH, MAPPED))
        off = np.where(switch, np.linalg.norm(now - target, axis=1), np.abs(((now - target) * across).sum(1))) / sigma
        weight = sigma ** -2 / np.maximum(off / OUTLIER, 1)
        (x, y), along, whole = across.T, ALONG ** -2, np.where(switch, weight, 0)
        xx, yy = weight * x * x + along * y * y + whole, weight * y * y + along * x * x + whole
        xy = (weight - along) * x * y
        pull = (weight * ((target - start) * across).sum(1))[:, None] * across
        hold = sparse.diags([np.r_[xx, yy], xy, xy], [0, n, -n])
        tracks.points = start + spsolve((hold + bend).tocsc(), pull.T.ravel() - unbent).reshape(2, n).T
    return seen


def smooth(nodes, ways, survey):
    """Puts the trams' tracks where the survey has them, in place, as park_railway.smooth(): the nodes where tracks
    meet are moved, and each way has new ones between them. Returns the Tracks and which of their points are the survey's."""
    tracks = Tracks(nodes, ways)
    if not tracks.ways:
        return tracks, np.zeros(0, bool)
    seen = fit(tracks, survey)
    new = itertools.count(min(0, *nodes) - 1, -1)
    names = {row: n for n, row in tracks.row.items()}
    for row, p in enumerate(tracks.points.tolist()):
        if row not in names:
            names[row] = next(new)
        nodes[names[row]] = tuple(p)
    for w, links in tracks.links.items():
        rows = links[0][:1] + [r for link in links for r in link[1:]]
        ways[w] = (ways[w][0], [names[r] for r in rows])
    return tracks, seen


def radii(tracks):
    """The radius at each point that has one on each side along a way a tram can go: (rows, m)."""
    three = np.unique(np.vstack([tracks.fours[:, :3], tracks.fours[:, 1:]]), axis=0)
    a, b, c = (tracks.points[three[:, k]] for k in range(3))
    u, v = b - a, c - a
    area = np.abs(u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0])
    sides = np.linalg.norm(u, axis=1) * np.linalg.norm(v, axis=1) * np.linalg.norm(c - b, axis=1)
    return three[:, 1], sides / np.maximum(2 * area, 1e-12)


def network():
    """transit_network.read() with the park railway's and the trams' tracks smoothed, for the rails and what runs on
    them alike: (nodes, ways, routes, the kerbs' lines)."""
    nodes, ways, routes, kerbs, survey = transit_network.read()
    park_railway.smooth(nodes, ways)
    smooth(nodes, ways, survey)
    return nodes, ways, routes, kerbs


def main():
    nodes, ways, _, _, survey = transit_network.read()
    before = Tracks(nodes, ways)
    tracks, seen = smooth(nodes, ways, survey)
    moved = np.linalg.norm(tracks.points - before.points, axis=1)
    print(f'{len(tracks.points)} points of {len(tracks.ways)} tracks, {seen.mean():.0%} by the survey; moved '
          f'{np.median(moved):.2f} m (median), {np.percentile(moved, 99):.2f} m (99%), {moved.max():.2f} m at most')
    for name, t in (('mapped', before), ('fitted', tracks)):
        rows, r = radii(t)
        print(f'{name}: ' + ', '.join(f'{(r < m).sum()} points under {m} m' for m in (10, 15, 16.5, 20, 50)))
    # the tightest place of each stretch
    order, listed = np.argsort(r), []
    for k in order[r[order] < 16.5]:
        p = tracks.points[rows[k]]
        if all(math.dist(p, q) > 20 for q in listed):
            listed.append(p)
            print(f'{r[k]:6.1f} m at {p.round(1).tolist()}, {"surveyed" if seen[rows[k]] else "mapped"}')


if __name__ == '__main__':
    main()
