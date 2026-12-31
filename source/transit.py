"""The trams, buses, trains and funicular of the city, from the timetable: tiles/made/transit.bin (written at the
end of `main`), with each trip through the city's squares, the way it takes between its stops and
the days it runs, for the viewer to move each vehicle as the timetable says at the time it shows.

    nix develop -c python3 source/transit.py

The timetable is the Swiss GTFS of opentransportdata.swiss (the current year's, downloaded into
~/.cache/bern-3d/downloads unless --gtfs names one); it has no shapes, so the way between two stops
is OpenStreetMap's tracks and roads (transit_paths.py), as tiles/made/transit-network.npz keeps them
(transit_network.py), and the heights are the city's own ground (tiles/made/ground), or on a bridge its
deck (tiles/made/structures), so that the vehicles stand on what is drawn. So it downloads only the
timetable, and the published site makes it anew with each one (.github/workflows/pages.yml)."""
import argparse, hashlib, itertools, json, math, re, struct, sys, zlib
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import shapely
from scipy import sparse
from scipy.linalg import solve_banded
from scipy.spatial import cKDTree

from city_ground import ORIGIN, Ground
from cores import side_by_side
from pack import unpack
from rail_heights import TrackHeights, on_track
from swissdata import MADE, write_index
import funicular_frame
import park_railway
import transit_gtfs
import tram_tracks
import transit_network
from transit_paths import Network, is_tram
from transit_vehicles import vehicle

MAGIC, VERSION = b'CTRN', 1
STEP = 8          # m: the most between two points of a way, for its heights
BUS_STEP = 2      # and of a bus's, which rounded() moves: with fewer a corner stays one
FLATTEN = 0.08    # m: points closer than this to the line between their neighbours are left out
FAR_FLATTEN = 1.0 # m: the same in plan for those FAR_OUT m or more outside the city's squares, where
FAR_OUT = 500     # nothing of a way is seen
FAR_STOP = 500    # m: a stop this far off its network is beyond the OSM extract
LANE = 3.0        # m, a lane's width: a bus keeps to the middle of the rightmost lane
LANE_CHANGE = 30  # m: over how far a bus moves over to another lane
ROUND = 6.0       # m of the road before and after a corner over which a bus takes it
DECK_REACH = 20   # m: how far a bridge's deck may be from the straight line between its ends, which
                  # can be down in the valley (OSM's bridge often goes on past the deck)
DECK_STEP = 1.5   # m: the most a deck rises or falls from one point of a way to the next
DECK_COVER = 0.5  # of a bridge's points: what the deck under them has to cover to be its own
DECK_LANDS = 3.5  # m: a deck's end and the ground it comes down to (MAX_DIP, build/bridges.mjs)
APPROACH = 8.0    # m: past a deck the ground is ramped up to it over this (REACH, build/bridges.mjs)
DECK_GAP = 40.0   # m: how far past a deck's end it comes down to the ground (an overpass doesn't)
HOLE = 0.25       # m/m: steeper than this down and up again is a hole in what is known of the ground
                  # (under an abutment drawn as a building, a wall's foot beside the line), not the way
# on a train track (on_track) a vehicle runs on its rails, this far over the line's height, the top
# of the ballast: what viewer/rails.js builds the sleepers, pad and rails to (source/swissrails.py)
RAIL_TOP = 0.272
# a train track's heights are a smooth line (fit_track): fitted every FIT_STEP m to the ground
# under it, robustly, as stiff as FIT_STIFF says (the weight of the height's second difference per
# m against a sample's), dropping samples more than FIT_CUT m off it (a cutting, a wall, a structure
# beside the track), the cut narrowed over the rounds; ground over the line weighs FIT_UP times as
# much as ground under it, so that the line rides on the drawn ground's bumps (it is simplified to
# 30 cm) rather than through them, and the ground shows through the ballast no more than before
FIT_STEP = 1.0
FIT_STIFF = 2e5
FIT_CUT = (2.0, 1.0, 0.5, 0.25)
FIT_UP = 3.0
FINE, FINE_STEP = 0.004, 0.3   # m, for a park's small railway, as FLATTEN and FIT_STEP: its rails are 20 cm apart
FIT_SMALL = 3e2   # as stiff, for a park's small railway, whose bends and slopes are short
# a tram's track, in the street and out of it, may bend up and down more: at 500 m, 300 m at least (tram_tracks.py)
FIT_TRAM = 1e3
TRAM_FLATTEN = 0.01   # m, as FLATTEN, for its tracks: 8 cm off an arc of 20 m would be corners of 10 degrees
TRAM_RAIL = 0.53  # m from a tram's track's middle to its rails'
OWN_DECK = 1.2    # m: a deck this near a funicular's track is its own bridge's
RAIL_EASE = 10    # m: over how far a tram coming off the street onto a track rises to the rails
STOP_AHEAD = 4.0  # m: a tram's or bus's front past its stop's place (`ahead` in viewer/transit.js)
FRONT_GAP = 1.0   # m: a tram stops with its front this far short of the platform's end
PLATFORM_NEAR = 8 # m: a platform this close to the stop's place on the track, and beside the track, is its own
PLATFORM_MOVE = 15  # m: the most the platform's end moves a stop along its track
PLATFORM_ON = 3   # m: how far off the track that far along may be, where it bends
BUS_HALF = 1.275  # m: half a bus's width (2.55 m, viewer/vehicles.js)
KERB_GAP = 0.2    # m: from a standing bus's right side to the kerb
KERB_REACH = 12   # m: how far right of the road's line a stop's kerb may be
KERB_IN = (2.5, 4.5)  # m: the most a bus moves left or right of its lane to the kerb
KERB_STAND = (20, 6)  # m before and after the stop's place where a standing bus is
KERB_EASE = 30    # m: over how far a bus pulls in to the kerb, and out again
MOUTH = 3.0       # m before a small railway's tunnel where the ground isn't its track's
FUNICULAR_HEADWAY = 900   # s between a funicular's departures, for a trip the timetable gives on its own
SOURCES = {
    'Swiss timetable (GTFS)': transit_gtfs.SOURCE,
    'OpenStreetMap (tracks, roads, routes)': {'url': transit_network.OSM_URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
}


class Decks:
    """The faces of the city's structures (tiles/made/structures) that look up: the bridges' decks."""

    CELL = 8   # m
    LEVEL = 3  # m: no street has less room under a deck

    def __init__(self, folder):
        faces = []
        for f in sorted(folder.glob('*.bin')):
            faces += [triangles for _, triangles, _ in unpack(f)]
        t = np.concatenate(faces) if faces else np.zeros((0, 3, 3))
        normal = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        length = np.linalg.norm(normal, axis=1)
        self.faces = t[(length > 1e-9) & (normal[:, 2] > 0.8 * length)]
        self.cells = defaultdict(list)
        lo = np.floor(self.faces[..., :2].min(1) / self.CELL).astype(int)
        hi = np.floor(self.faces[..., :2].max(1) / self.CELL).astype(int)
        for i, ((e0, n0), (e1, n1)) in enumerate(zip(lo, hi)):
            for ce in range(e0, e1 + 1):
                for cn in range(n0, n1 + 1):
                    self.cells[ce, cn].append(i)

    def height(self, e, n, near, reach):
        """The highest face over (e, n) within `reach` of the height `near`, or NaN."""
        found = self.cells.get((math.floor(e / self.CELL), math.floor(n / self.CELL)))
        if not found:
            return math.nan
        a, b, c = (self.faces[found, k] for k in range(3))
        v0, v1, v2 = b[:, :2] - a[:, :2], c[:, :2] - a[:, :2], np.array([e, n]) - a[:, :2]
        den = v0[:, 0] * v1[:, 1] - v1[:, 0] * v0[:, 1]
        den = np.where(np.abs(den) > 1e-9, den, np.nan)
        w1 = (v2[:, 0] * v1[:, 1] - v1[:, 0] * v2[:, 1]) / den
        w2 = (v0[:, 0] * v2[:, 1] - v2[:, 0] * v0[:, 1]) / den
        w0 = 1 - w1 - w2
        z = w0 * a[:, 2] + w1 * b[:, 2] + w2 * c[:, 2]
        z = z[(w0 >= -1e-6) & (w1 >= -1e-6) & (w2 >= -1e-6) & (np.abs(z - near) <= reach)]
        return z.max() if len(z) else math.nan

    def levels(self, e, n, ground, reach):
        """The heights of the decks one over the other over (e, n) within `reach` of the `ground`, the lowest first: of
        faces less than LEVEL apart, such as a deck's beams, the highest."""
        found = []
        while math.isfinite(z := self.height(e, n, ground, reach)) and z > ground:
            found.insert(0, z)
            reach = z - ground - self.LEVEL
            if reach <= 0:
                break
        return found


def lane(net, tags):
    """How far right of a way's line a bus keeps: the middle of the rightmost lane going along it."""
    lanes = int(tags.get('lanes', '2').split(';')[0]) if tags.get('lanes', '2').split(';')[0].isdigit() else 2
    if net.oneway(tags) != 0:
        return (lanes / 2 - 0.5) * LANE
    return (max(1, lanes // 2) - 0.5) * LANE


def shifted(points, shifts):
    """How far right of the line through points (n × 2) a bus is at each, with shifts one a
    segment: the mean of the segments' shifts over the LANE_CHANGE m around it, so that where the
    shift changes (another number of lanes, a road that splits in two one-way roads) it moves over
    gradually."""
    seg = np.maximum(np.linalg.norm(np.diff(points, axis=0), axis=1), 1e-9)
    along = np.r_[0, np.cumsum(seg)]
    # from the segments' integral along the way, carried on past the ends
    h = LANE_CHANGE / 2
    at = np.r_[-h, along, along[-1] + h]
    total = np.r_[-shifts[0] * h, np.r_[0, np.cumsum(shifts * seg)], (shifts * seg).sum() + shifts[-1] * h]
    return (np.interp(along + h, at, total) - np.interp(along - h, at, total)) / LANE_CHANGE


def offset(points, shifts, start=None, over=LANE_CHANGE):
    """The line through points (n × 2) moved right by shifts (one a segment), as shifted() says,
    and how far right at each point. With `start`, it starts that far right instead and moves over
    to its lane over the first `over` m: a bus that turned back at the stop, from the other side of
    the road."""
    along = np.r_[0, np.cumsum(np.hypot(*np.diff(points, axis=0).T))]
    shift = shifted(points, shifts)
    if start is not None:
        shift = start + (shift - start) * smoothstep(along / max(over, 1e-9))
    # at a join along the bisector, lengthened so that each segment keeps its distance
    right, cos = bisectors(points)
    return points + right * (shift / np.maximum(cos, 0.5))[:, None], shift


def rounded(points, along, fixed, shift):
    """points (n × 2) at `along` m of the road, each moved to the mean of the line ROUND m before and
    after it, or more where it is far to the side of the road (`shift` m), and less near the `fixed`
    ones, which stay. Beside a sharp corner the line moved to its lane runs back over itself; this
    takes the corner in a curve instead. A gentle curve gets a little tighter by it."""
    along = along + np.arange(len(along)) * 1e-9    # rising also where two points are one
    h = np.min([np.maximum(ROUND, 2.5 * np.abs(shift)), *(np.abs(along - along[k]) for k in (0, *fixed, -1))], axis=0)
    total = np.vstack([[0, 0], np.cumsum((points[1:] + points[:-1]) / 2 * np.diff(along)[:, None], axis=0)])
    slope = np.diff(points, axis=0) / np.diff(along)[:, None]

    def integral(at):
        i = np.clip(np.searchsorted(along, at, 'right') - 1, 0, len(along) - 2)
        d = (at - along[i])[:, None]
        return total[i] + d * (points[i] + d * slope[i] / 2)

    out, wide = points.copy(), h > 0.01
    at, h = along[wide], h[wide]
    out[wide] = (integral(at + h) - integral(at - h)) / (2 * h)[:, None]
    return out


def smoothstep(x):
    w = np.clip(x, 0, 1)
    return w * w * (3 - 2 * w)


def bisectors(points):
    """At each point of the line through points (n × 2) the unit vector to its right, at a join
    along the bisector, and the cosine between that and the segment that leaves the point."""
    d = np.diff(points, axis=0)
    d /= np.maximum(np.linalg.norm(d, axis=1), 1e-9)[:, None]
    tangent = np.vstack([d[:1], d[:-1] + d[1:], d[-1:]])
    tangent /= np.maximum(np.linalg.norm(tangent, axis=1, keepdims=True), 1e-9)
    cos = np.einsum('ij,ij->i', tangent, np.vstack([d, d[-1:]]))
    return np.stack([tangent[:, 1], -tangent[:, 0]], 1), cos


def cone(z, along):
    """For each point the highest of the heights z up to it less HOLE for each m from it, and the
    point that is from."""
    v = z + HOLE * along
    top = np.maximum.accumulate(v)
    return top - HOLE * along, np.maximum.accumulate(np.where(v >= top, np.arange(len(z)), 0))


def flatten(pts, keep, far, near=FLATTEN):
    """Douglas-Peucker, keeping the points marked in `keep`: to `near` m in 3D, the `far` ones to
    FAR_FLATTEN in plan."""
    out = np.zeros(len(pts), bool)
    out[[0, -1]] = True
    out |= keep
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        inner = np.arange(a + 1, b)
        if out[inner].any():
            k = inner[out[inner]][0]
            stack += [(a, k), (k, b)]
            continue
        ab = pts[b] - pts[a]
        t = np.clip(((pts[inner] - pts[a]) @ ab) / max(ab @ ab, 1e-12), 0, 1)
        off = pts[inner] - (pts[a] + t[:, None] * ab)
        dev = np.where(far[inner], np.linalg.norm(off[:, :2], axis=1) / FAR_FLATTEN, np.linalg.norm(off, axis=1) / near)
        if dev.max() > 1:
            k = inner[dev.argmax()]
            out[k] = True
            stack += [(a, k), (k, b)]
    return np.where(out)[0]


def fit_track(s, y, w, free, stiff=FIT_STIFF):
    """Heights at s (m along a track) that are a smooth line through y (weights w), the `free`
    samples' weights lowered robustly (Tukey's biweight, FIT_CUT) where they are off it."""
    n = len(y)
    if n < 3:
        return y
    # FIT_STIFF × the integral of the squared second derivative, from the second differences over
    # the real gaps; D'D is pentadiagonal, solved in solve_banded's form (solveh_banded's Cholesky
    # was a thousand times slower here)
    h = np.diff(s)
    i = np.arange(n - 2)
    c0, c2 = 2 / (h[:-1] * (h[:-1] + h[1:])), 2 / (h[1:] * (h[:-1] + h[1:]))
    d = sparse.csr_matrix((np.r_[c0, -c0 - c2, c2], (np.r_[i, i, i], np.r_[i, i + 1, i + 2])), (n - 2, n))
    dd = (d.T @ sparse.diags(stiff * (h[:-1] + h[1:]) / 2) @ d).todia()
    band = np.zeros((5, n))
    for k, row in zip(dd.offsets, dd.data):
        band[2 - k] = row
    def solve(weight):
        a = band.copy()
        a[2] += weight
        return solve_banded((2, 2), a, weight * y)
    z = solve(w)
    for cut in FIT_CUT:
        r = (y - z) / cut
        # a sample far off keeps a trace of weight, so that the sums stay solvable if all are
        z = solve(np.where(free, w * np.where(r > 0, FIT_UP, 1) * np.maximum(np.clip(1 - r * r, 0, None) ** 2, 1e-6), w))
    return z


def shape(route, net, ground, decks, part, turn=None, rails=True, kerbs=None, fit=False, tracks=None):
    """A way from route() as points (e, n, height) and whether each is to be seen: in the
    squares and not in a tunnel; of it the part from one point of the route to another, the rest
    only for the heights and lanes around it; a bus starts `turn` m right of its line if given
    (offset()). With `rails`, on a train track the height is the rails' (RAIL_TOP), not the
    ballast's. On a bridge the height is its deck's; where there is
    none (a tunnel, a bridge without a deck in tiles/made/structures) it runs straight between the known
    heights.

    With `fit` (a train track), the heights are fit_track()'s every FIT_STEP m, and so are the
    points: its own part as it is, not simplified, or None if no height is known. With `tracks`
    (rail_heights.TrackHeights), on a train track the heights are `tracks`', so that a train is on
    its rails."""
    ways = net.ways
    pts, flags, own = [], [], []
    # each point of route() carries the way of the segment that leaves it
    for r, ((e0, n0, w0), (e1, n1, _)) in enumerate(zip(route, route[1:])):
        if r in part:
            own.append(len(pts))
        if (e0, n0) == (e1, n1):
            continue    # a stop on a node of the way
        step = 1.5 if ways.get(w0, ({},))[0].get('railway') == 'miniature' else BUS_STEP if net.mode == 'bus' else STEP
        k = max(1, math.ceil(math.hypot(e1 - e0, n1 - n0) / step))
        for i in range(k):
            pts.append((e0 + (e1 - e0) * i / k, n0 + (n1 - n0) * i / k))
            flags.append(w0)
    if part[1] == len(route) - 1:
        own.append(len(pts))
    pts.append(route[-1][:2])
    flags.append(route[-1][2])
    pts = np.array(pts, float)
    tags = [ways[w][0] if w in ways else {} for w in flags]
    if net.mode == 'bus' and len(pts) > 1:
        road = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
        # a bus that turned back is in its lane by the next stop
        own_length = np.hypot(*np.diff(pts[own[0]:own[-1] + 1], axis=0).T).sum()
        pts, shift = offset(pts, np.array([lane(net, t) for t in tags[:-1]]), turn, min(LANE_CHANGE, own_length))
        # at the kerb at its stops (with `kerbs`); one that turned back starts where it stood (`turn`)
        if kerbs is not None:
            pts = kerb_pull(pts, shift, own[-1:] if turn is not None else [own[0], own[-1]], kerbs)
        pts = rounded(pts, road, [own[0], own[-1]], shift)
    lifted = np.array([t.get('bridge', 'no') != 'no' or t.get('tunnel', 'no') != 'no' or t.get('location') == 'underground' for t in tags])
    # a funicular's passage into its station isn't one: the station's walls hide what is in it
    tunnel = np.array([t.get('tunnel', 'no') != 'no' and not (t.get('railway') == 'funicular' and t['tunnel'] == 'building_passage') or t.get('location') == 'underground' or t.get('covered') == 'yes' and t.get('layer', '0').startswith('-')
                       for t in tags])
    # under a cover the ground is the cover's top, as the scan sees it (the deck over the station's
    # tracks): there the way runs straight between the heights past the cover's ends (a point takes
    # the way that leaves it, so the one where a cover ends is under its edge too)
    covered = np.array([t.get('covered', 'no') != 'no' for t in tags])
    covered[1:] |= covered[:-1]
    floor = ground.heights(pts)
    z = floor.copy()
    # where a tunnel ends, the point (it takes the way that leaves it) is often a little behind the
    # mouth, and the ground there the hill's top: its height too from the line through it
    known = np.isfinite(z) & ~lifted & ~np.r_[False, tunnel[:-1] & ~tunnel[1:]]
    if (known & ~covered).any():
        known &= ~covered
    along = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
    # a park's small railway goes into a mound of a few metres, whose slope the drawn ground has in front of the mouth
    small = np.array([t.get('railway') == 'miniature' for t in tags])
    if (small & tunnel).any():
        mouth = along[small & tunnel]
        near = np.array([np.abs(mouth - s).min() < MOUTH for s in along])
        if (known & ~near).any():
            known &= ~near
    if known.any():
        idx = np.arange(len(z))
        # the straight line first, to tell the deck from what is over or under it
        line = np.interp(along, along[known], z[known])
        deck = np.zeros(len(z), bool)
        bridge = lifted & ~tunnel
        edges = np.flatnonzero(np.diff(np.r_[0, bridge.astype(int), 0]))
        for a, b in zip(edges[::2], edges[1::2]):
            if deck[a:b].mean() >= DECK_COVER:
                continue    # found from the bridge before
            before = z.copy(), known.copy(), deck.copy()
            for i in range(a, b):
                if not deck[i]:
                    z[i] = decks.height(*pts[i], line[i], DECK_REACH)
                    known[i] = deck[i] = np.isfinite(z[i])
            # from there on along the deck while it goes on without a step: over a lower face found
            # first (beside or under the deck), as the deck is the highest, and past the end of
            # OSM's bridge, which often stops short of the deck, as long as it is over the ground
            for i in np.where(deck[a:b])[0] + a:
                for step in (-1, 1):
                    j = i + step
                    while 0 <= j < len(z) and not tunnel[j]:
                        h = decks.height(*pts[j], z[j - step], DECK_STEP)
                        if not (h > z[j] if deck[j] or not bridge[j] else np.isfinite(h)):
                            break
                        z[j], known[j], deck[j] = h, True, True
                        j += step
            # the deck is the longest piece without a step; a structure that crosses over the
            # bridge is a piece of its own
            on = deck & ~before[2]
            cut = np.flatnonzero(~on[:-1] | ~on[1:] | (np.abs(np.diff(z)) > DECK_STEP)) + 1
            pieces = [r for r in np.split(np.arange(len(z)), cut) if on[r[0]]]
            lands = False
            if pieces:
                keep = max(pieces, key=len)
                for r in pieces:
                    if r is not keep:
                        known[r] = deck[r] = False
                # and comes down to the ground at an end, as an overpass doesn't
                for k, side in ((keep[0], -1), (keep[-1], 1)):
                    past = (np.abs(along - along[k]) <= DECK_GAP) & (side * (idx - k) >= 0)
                    lands |= (np.abs(floor[past] - z[k]) < DECK_LANDS).any()
            # and covers most of the bridge; a structure that only crosses it doesn't
            if deck[a:b].mean() < DECK_COVER or not lands:
                z, known, deck = before
        # past a deck straight to the ground, over the ramp the build makes
        for i in np.where(deck)[0]:
            for step in (-1, 1):
                j = i + step
                while 0 <= j < len(z) and not deck[j] and abs(along[j] - along[i]) < APPROACH:
                    known[j] = False
                    j += step
        z = np.interp(along, along[known], z[known])
        # and straight across a hole, from rim to rim
        before, left = cone(z, along)
        after, right = cone(z[::-1], along[-1] - along[::-1])
        after, right = after[::-1], len(z) - 1 - right[::-1]
        keep = np.ones(len(z), bool)
        for i in np.flatnonzero(z < np.minimum(before, after) - 0.01):
            keep[left[i] + 1:right[i]] = False
        z = np.interp(along, along[keep], z[keep])
        if fit:
            return fitted(pts, along, z, known & keep & ~deck, deck, tunnel, own, ground, small.any(),
                          decks if any(t.get('railway') == 'funicular' for t in tags) else None,
                          np.array([is_tram(t) for t in tags]))
    elif fit:
        return None
    else:
        z = np.zeros(len(z))
    if tracks is not None:
        mine = tracks(flags, pts)
        z = np.where(np.isfinite(mine), mine, z)
    if rails:
        track = np.array([on_track(t) for t in tags], float)
        # a point takes the way that leaves it: the one where a track ends is on it too
        track[1:] = np.maximum(track[1:], track[:-1])
        if track.any() and not track.all():
            # eased over RAIL_EASE m where a tram comes off the street
            h = RAIL_EASE / 2
            at = np.r_[-h, along, along[-1] + h]
            total = np.r_[-track[0] * h, np.r_[0, np.cumsum((track[:-1] + track[1:]) / 2 * np.diff(along))], 0]
            total[-1] = total[-2] + track[-1] * h
            track = np.clip((np.interp(along + h, at, total) - np.interp(along - h, at, total)) / RAIL_EASE, 0, 1)
        z = z + RAIL_TOP * track
    # its own part, whose last point is in a tunnel if the way to it is
    tunnel[own[-1]] = tunnel[max(own[-1] - 1, own[0])]
    part = slice(own[0], own[-1] + 1)
    pts, z, tunnel = pts[part], z[part], tunnel[part]
    seen = np.array([ground.inside(e, n) for e, n in pts]) & ~tunnel
    return simplify(np.column_stack([pts, z]), seen, ground, near_line(tags))


def near_line(tags):
    """How close to a way's points simplify() keeps the line through fewer of them, by its ways' tags."""
    kinds = {t.get('railway') for t in tags}
    return FINE if 'miniature' in kinds else TRAM_FLATTEN if 'tram' in kinds else FLATTEN


def simplify(xyz, seen, ground=None, near=FLATTEN):
    """A way's points without those flatten() leaves out, but where it goes in or out of sight;
    with `ground`, fewer of those FAR_OUT m outside its squares."""
    far = np.zeros(len(xyz), bool)
    if ground is not None:
        far = np.array([not any(ground.inside(e + i, n + j) for i in (-FAR_OUT, FAR_OUT) for j in (-FAR_OUT, FAR_OUT)) for e, n, _ in xyz])
    change = np.r_[False, seen[1:] != seen[:-1]] | np.r_[seen[:-1] != seen[1:], False]
    keep = flatten(xyz, change, far, near)
    return xyz[keep], seen[keep]


def fitted(pts, along, z, ground_known, deck, tunnel, own, ground, small, decks, tram):
    """shape() with `fit`: the points every FIT_STEP m (and the own part's ends), and their heights
    fit_track()'s, from the ground under each where shape() took the ground's height on both sides,
    on a deck shape()'s."""
    ends = along[[own[0], own[-1]]]
    if ends[1] - ends[0] < FIT_STEP / 4:
        return None
    # no point closer than FIT_STEP / 4 to the next, whose second difference would be all noise
    fixed = np.r_[ends, along[-1]] if along[-1] - ends[1] > FIT_STEP / 4 else ends
    step = FINE_STEP if small else FIT_STEP
    grid = np.arange(0, along[-1], step)
    s = np.unique(np.r_[grid[np.abs(grid[:, None] - fixed).min(1) > step / 4], fixed])
    seg = np.clip(np.searchsorted(along, s, 'right') - 1, 0, len(along) - 2)
    dense = np.column_stack([np.interp(s, along, pts[:, k]) for k in range(2)])
    base = np.interp(s, along, z)
    y = ground.heights(dense)
    if small or tram.any():
        way = np.gradient(dense, axis=0)
        way /= np.maximum(np.linalg.norm(way, axis=1), 1e-9)[:, None]
        beside = np.column_stack([way[:, 1], -way[:, 0]])
        left, right = (ground.heights(dense + beside * k * (0.35 if small else TRAM_RAIL)) for k in (-1, 1))
        # a small railway's over the ground on both sides of it too, as its bed is only a few cm high; a tram's in
        # the middle of the ground under its rails, which a street that slopes sideways has at two heights
        y = np.fmax(y, np.fmax(left, right)) if small else np.where(tram[seg] & np.isfinite(left + right), (left + right) / 2, y)
    free = ground_known[seg] & ground_known[seg + 1] & np.isfinite(y)
    y = np.where(free, y, base)
    # a deck held; through a tunnel, across a hole or the ramp off a deck only as much as keeps the
    # sums solvable, so that the line joins what is on both sides smoothly
    w = np.where(free, 1.0, np.where(deck[seg] & deck[seg + 1], 1e4, 1e-6))
    if decks is not None:
        # a funicular's track lies on its bridges, also those that aren't mapped as such
        top = np.array([decks.height(*p, h, OWN_DECK) for p, h in zip(dense, np.where(np.isfinite(y), y, base))])
        on = np.isfinite(top)
        y, w, free = np.where(on, top + 0.03, y), np.where(on, 1e3, w), free & ~on
    z = fit_track(s, y, w, free, FIT_SMALL if small else np.where(tram[seg], FIT_TRAM, FIT_STIFF)[1:-1])
    # its own part, whose last point is in a tunnel if the way to it is (as at the end of shape())
    tunnel[own[-1]] = tunnel[max(own[-1] - 1, own[0])]
    mine = (s >= ends[0]) & (s <= ends[1])
    dense, z, seg = dense[mine], z[mine], seg[mine]
    seen = np.array([ground.inside(e, n) for e, n in dense]) & ~tunnel[seg]
    return np.column_stack([dense, z]), seen


class Platforms:
    """OSM's platforms beside the tracks, for where a tram stops: with its front FRONT_GAP m short
    of the platform's end, as the timetable's stop is often a few metres before or past it."""

    def __init__(self, nodes, ways):
        rings = []
        for tags, nds in ways.values():
            if 'platform' in (tags.get('railway'), tags.get('public_transport'), tags.get('highway')):
                pts = [nodes[n] for n in nds if n in nodes]
                if len(pts) >= 2:
                    rings.append(np.array(pts))
        self.rings = rings
        self.owner = np.concatenate([[i] * len(r) for i, r in enumerate(rings)]) if rings else np.zeros(0, int)
        self.tree = cKDTree(np.vstack(rings)) if rings else None

    def front(self, net, s, ahead, line):
        """The snapped stop `s` moved along its track so that a vehicle going on towards `ahead`
        (e, n) stops with its front FRONT_GAP m short of the platform's end; as it was where no
        platform is mapped beside it, or its end is more than PLATFORM_MOVE m off."""
        if self.tree is None:
            return s
        a, b, wid, t, _ = s
        (ea, na), (eb, nb) = net.nodes[a], net.nodes[b]
        p = np.array([ea + (eb - ea) * t, na + (nb - na) * t])
        u = np.array([eb - ea, nb - na]) / max(math.hypot(eb - ea, nb - na), 1e-9)
        if (np.array(ahead) - p) @ u < 0:
            u = -u
        # on its right only: Bern's trams have their doors on the right
        ends = []
        for i in set(self.owner[self.tree.query_ball_point(p, PLATFORM_NEAR)]):
            v = self.rings[i] - p
            side = v @ np.array([u[1], -u[0]])
            ends += list(v[(side > 0) & (side < PLATFORM_NEAR)] @ u)
        if not ends:
            return s
        move = max(ends) - FRONT_GAP - STOP_AHEAD
        if abs(move) > PLATFORM_MOVE:
            return s
        # the place on the track there, on this way or the next one along
        found = [x for x in net.snaps(*(p + u * move), line) if x[4] < PLATFORM_ON]
        return min(found, key=lambda x: (x[2] != wid, x[4])) if found else s


class Kerbs:
    """The kerbs of the cadastral survey (the edges of its sidewalks and traffic islands), for
    where a bus stops: beside the kerb, KERB_GAP m off, where there is one."""

    def __init__(self, lines):
        self.lines = lines
        self.tree = shapely.STRtree(self.lines)

    def distance(self, p, right, start):
        """How far right of p (along the unit vector `right`) the first kerb is beyond `start` m,
        up to KERB_REACH; None without one."""
        ray = shapely.LineString([p + right * start, p + right * KERB_REACH])
        hits = shapely.get_parts(shapely.intersection(ray, self.lines[self.tree.query(ray)]))
        d = [np.dot(np.array(q.coords[0]) - p, right) for h in hits for q in shapely.get_parts(h) if not q.is_empty]
        return min(d) if d else None


def kerb_delta(kerbs, line, right, shift):
    """How much further right than its lane (`shift` m right of the road's line, from `line`, a
    point on it) a bus stands at a stop: its right side KERB_GAP m off the kerb; 0 where no kerb
    is near."""
    # from the road's line, past where a bus of its half width would stand in a narrow lane
    kerb = kerbs.distance(line, right, max(shift - BUS_HALF, 0.5))
    if kerb is None:
        return 0.0
    delta = kerb - KERB_GAP - BUS_HALF - shift
    # beyond that not this stop's kerb (a square, a bay the road's line doesn't run by)
    return delta if -KERB_IN[0] <= delta <= KERB_IN[1] else 0.0


def kerb_pull(pts, shift, ends, kerbs):
    """pts (a bus's line moved to its lane, `shift` right of the road's line at each point) with
    the bus at the kerb at its stops, the points `ends`: eased in before and out after."""
    along = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
    right = bisectors(pts)[0]
    pulls, weights = np.zeros(len(pts)), np.zeros(len(pts))
    for k in ends:
        delta = kerb_delta(kerbs, pts[k] - right[k] * shift[k], right[k], shift[k])
        if not delta:
            continue
        s = along - along[k]
        # in over the KERB_EASE m before the bus's back reaches the stop's place, out after its front
        w = np.where(s < 0, smoothstep((s + KERB_EASE + KERB_STAND[0]) / KERB_EASE),
                     1 - smoothstep((s - KERB_STAND[1]) / KERB_EASE))
        pulls += w * delta
        weights += w
    # where the two stops' are close together, between their pulls, not both
    return pts + right * (pulls / np.maximum(weights, 1))[:, None]


def city_heights():
    """The city's ground and its bridges' decks (tiles/made)."""
    ground, decks = Ground(MADE / 'ground'), Decks(MADE / 'structures')
    if not ground.squares:
        sys.exit('no ground in tiles/made/ground: make it first (docs/updating-data.md)')
    if not len(decks.faces):
        sys.exit('no structures in tiles/made/structures: make them first (docs/updating-data.md)')
    return ground, decks


def funicular_car(trip):
    """Which of a funicular's two cars, 0 or 1, runs a trip: they leave both ends at once and are at
    the other end by the next departure, so each goes up with one and down with the next."""
    start = trip['stops'][0][2]
    return (start // trip.get('headway', FUNICULAR_HEADWAY) + (trip['stops'][0][0] < trip['stops'][-1][0])) % 2


def track_heights(nodes, ways, ground, decks):
    """The tracks' heights, for what runs on them and (swissrails.py) the rails alike."""
    framed = [[nodes[n] for n in nds if n in nodes] for tags, nds in ways.values() if funicular_frame.on_frame(tags)]
    return TrackHeights(nodes, ways, lambda route, net, part: shape(route, net, ground, decks, part, fit=True),
                        funicular_frame.rail_heights(framed, ground))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--gtfs', type=Path, help='the GTFS zip (default: the newest, downloaded)')
    args = parser.parse_args()

    # what this needs, before the long part
    ground, decks = city_heights()
    if not transit_network.FILE.exists():
        sys.exit(f'no {transit_network.FILE}: make it first (docs/updating-data.md)')
    gtfs = args.gtfs or transit_gtfs.download()
    feed = transit_gtfs.read(gtfs, ground.inside)
    print(f'{len(feed["trips"])} trips through the city, {feed["days"]} days from {feed["first"]}', file=sys.stderr)
    nodes, ways, routes, kerbs = tram_tracks.network()
    kerbs = Kerbs(kerbs)
    ride = park_railway.ride(nodes, ways)
    if ride and ground.inside(*ride[0][:2]):
        park_railway.add(feed, ride)
    elif not ride:
        print("warning: the park railway's ways have changed in OpenStreetMap: left out", file=sys.stderr)
    tracks = track_heights(nodes, ways, ground, decks)
    nets = {}
    def network(key):
        if key not in nets:
            mode, which = key
            nets[key] = Network(mode, nodes, ways, routes, **{'car' if mode == 'funicular' else 'gauge': which})
            print(f'network {key}: {len(nets[key].adj)} nodes', file=sys.stderr)
        return nets[key]

    # hops: the number of each way between two stops; found: what is known of it
    stops, snaps, hops, found, failed = feed['stops'], {}, {}, [], defaultdict(int)
    platforms = Platforms(nodes, ways)
    # which way a tram leaves each stop: towards the stop most often next on its line
    onward = defaultdict(Counter)
    for t in feed['trips'].values():
        route = feed['routes'][t['route']]
        if route['mode'] == 'tram':
            for (a, _, _), (b, _, _) in itertools.pairwise(t['stops']):
                onward[a, route['line']][b] += 1
    # at a station the timetable names the track: '12' of '12D-F'
    track = lambda net, stop: re.match(r'\d*', stops[stop][3])[0] if net.mode == 'rail' else None
    def snap(net, stop, line):
        key = (id(net), stop, line)
        if key not in snaps:
            e, n = stops[stop][:2]
            s = net.snap(e, n, line, track(net, stop))
            if s is not None and net.mode == 'tram' and onward[stop, line]:
                ahead = stops[onward[stop, line].most_common(1)[0][0]][:2]
                s = platforms.front(net, s, ahead, line)
            if s is None:
                # far away (outside the extract) or off the network: the nearest place on it, and
                # a straight line from the stop to there, unseen
                _, i = net.tree.query((e, n))
                a, b, wid = net.seg[i]
                s = (a, b, wid, 0.0, math.hypot(nodes[a][0] - e, nodes[a][1] - n))
            snaps[key] = s
        return snaps[key]

    def hop(key):
        if key in hops:
            return hops[key]
        netkey, a, b, line = key
        net = network(netkey)
        if net.mode == 'miniature':
            hops[key] = len(found)
            found.append((netkey, a, b, ride, (0, 0, 0, 0, 0.0), (0, 0, 0, 0, 0.0)))
            return hops[key]
        sa, sb = snap(net, a, line), snap(net, b, line)
        if sb[4] > FAR_STOP:
            way = net.toward(sa, stops[b][:2], line)
        elif sa[4] > FAR_STOP:
            way = net.toward(sb, stops[a][:2], line, back=True)
        else:
            way = net.route(sa, sb, line)
            # none from the nearest tracks (a platform between two, or a track OSM doesn't join
            # up): the other tracks within reach of either stop
            if way is None:
                for ca in net.snaps(*stops[a][:2], line, track(net, a))[:4]:
                    for cb in net.snaps(*stops[b][:2], line, track(net, b))[:4]:
                        if (ca, cb) != (sa, sb) and (way := net.route(ca, cb, line)) is not None:
                            sa, sb = ca, cb
                            break
                    if way is not None:
                        break
        if way is None:
            failed[netkey] += 1
            if failed[netkey] <= 12:
                print(f'no way on {netkey} for line {line} from {stops[a][2]} to {stops[b][2]} ({a} -> {b}, snapped {sa[4]:.0f} and {sb[4]:.0f} m off)', file=sys.stderr)
        hops[key] = len(found)
        found.append((netkey, a, b, way, sa, sb))
        return hops[key]

    calendars, patterns, trips = {}, {}, []
    types, lines, heads = {}, {}, {}
    index = lambda table, k: table.setdefault(k, len(table))
    for n_trip, (trip_id, t) in enumerate(sorted(feed['trips'].items())):
        if not feed['services'].get(t['service']):
            continue
        route = feed['routes'][t['route']]
        mode = route['mode']
        netkey = (mode, 1000 if mode == 'rail' and route['operator'].startswith('Regionalverkehr Bern-Solothurn') else
                  1435 if mode == 'rail' else funicular_car(t) if mode == 'funicular' else None)
        hop_ids = [hop((netkey, a, b, route['line'])) for (a, _, _), (b, _, _) in zip(t['stops'], t['stops'][1:])]
        start = t['stops'][0][2]
        times = tuple((arr - start, dep - start) for _, arr, dep in t['stops'])
        if mode == 'funicular':
            low, high = ground.heights(np.array([stops[t['stops'][k][0]][:2] for k in (0, -1)]))
            t['climbs'], t['car'] = high > low, netkey[1]
        kind = vehicle(route, t, int(hashlib.sha1(trip_id.encode()).hexdigest()[:8], 16))
        key = (index(lines, f'{route["line"]}'), index(heads, t['headsign']), tuple(hop_ids), times)
        days = feed['services'][t['service']]
        bits = sum(1 << d for d in days).to_bytes((feed['days'] + 31) // 32 * 4, 'little')
        trips.append((index(patterns, key), index(calendars, bits), start, index(types, kind)))
        if n_trip % 5000 == 0:
            print(f'{n_trip} trips, {len(hops)} ways between stops', file=sys.stderr)
    for k, v in failed.items():
        print(f'warning: {v} ways between stops not found on the {k} network; their vehicles are unseen there', file=sys.stderr)

    # each way's heights and lanes together with the way most often before and after it, so that
    # a vehicle doesn't jump at a stop: one on a bridge, or on the ramp past a deck
    before, after = defaultdict(Counter), defaultdict(Counter)
    runs = Counter(pattern for pattern, *_ in trips)
    for key, pattern in patterns.items():
        for x, y in itertools.pairwise(key[2]):
            after[x][y] += runs[pattern]
            before[y][x] += runs[pattern]
    def heading(way):
        start = np.array(way[0][:2])
        d = next((np.array(p[:2]) - start for p in way[1:] if math.dist(p[:2], start) > 0.5), np.zeros(2))
        return d / max(np.linalg.norm(d), 1e-9)
    def neighbour(counts, at, way, turns=False):
        # the most frequent one that goes on from the stop, not back the way it came (with
        # `turns`, the most frequent one that does turn back, within 45° of straight back)
        end, back = (way[0], way) if at == -1 else (way[-1], way[::-1])
        for j in sorted(counts, key=lambda j: (-counts[j], j)):
            other = found[j][3]
            if other is None or math.dist(other[at][:2], end[:2]) >= 0.01:
                continue
            cos = heading(back) @ heading(other if at == 0 else other[::-1])
            if (cos > 0.7) if turns else (cos < 0):
                return other
        return []
    def place(i):
        netkey, a, b, way, sa, sb = found[i]
        if way is None:
            # the trip runs on, unseen between the two stops
            (e0, n0), (e1, n1) = stops[a][:2], stops[b][:2]
            return np.array([[e0, n0, 0.0], [e1, n1, 0.0]]), np.zeros(2, bool)
        pre, post = neighbour(before[i], -1, way), neighbour(after[i], 0, way)
        start = len(pre[:-1])
        # a bus that turned back at the stop (a terminus) starts where it stopped, on the other side
        # of the road (at the kerb there), and moves over to its own lane from there
        net, turn = network(netkey), None
        came = [] if pre else neighbour(before[i], -1, way, turns=True)
        # its points as shape() takes them, a stop on a node of the way not twice
        came = [p for p, q in zip(came, came[1:]) if p[:2] != q[:2]] + came[-1:]
        if net.mode == 'bus' and len(came) > 1:
            tags = [net.ways[w][0] if w in net.ways else {} for _, _, w in came[:-1]]
            line = np.array([p[:2] for p in came], float)
            sh = shifted(line, np.array([lane(net, t) for t in tags]))[-1]
            turn = -(sh + kerb_delta(kerbs, line[-1], bisectors(line)[0][-1], sh))
        xyz, seen = shape(pre[:-1] + (way[:-1] + post if post else way), net, ground, decks,
                          (start, start + len(way) - 1), turn, kerbs=kerbs, tracks=tracks)
        # a stop off the network: from it to the network unseen
        for s, stop, at in ((sa, a, 0), (sb, b, -1)):
            if s[4] > 60:
                p = np.array([*stops[stop][:2], xyz[at, 2]])
                xyz, seen = (np.vstack([p, xyz]), np.r_[False, seen]) if at == 0 else (np.vstack([xyz, p]), np.r_[seen, False])
        return xyz, seen

    hop_list = []
    for i, placed in enumerate(side_by_side(place, len(found))):
        hop_list.append(placed)
        if i % 500 == 0:
            print(f'{i} of {len(found)} ways between stops placed', file=sys.stderr)
    pts = np.vstack([h[0] for h in hop_list])
    seen = np.concatenate([h[1] for h in hop_list]).astype(np.uint8)
    first = np.cumsum([0] + [len(h[0]) for h in hop_list]).astype('<u4')
    pats = sorted(patterns.items(), key=lambda kv: kv[1])
    stop_first = np.cumsum([0] + [len(k[3]) for k, _ in pats]).astype('<u4')
    stop_hop = np.concatenate([[*k[2], 0xFFFFFFFF] for k, _ in pats]).astype('<u4')
    stop_times = np.array([x for k, _ in pats for x in k[3]], '<i4').reshape(-1, 2)
    pat_meta = np.array([(k[0], k[1]) for k, _ in pats], '<u2').reshape(-1, 2)
    trip_arr = np.array(sorted(trips, key=lambda t: t[2]), '<i4').reshape(-1, 4)
    cal_bytes = b''.join(sorted(calendars, key=calendars.get))
    head = {'first': feed['first'].isoformat(), 'days': feed['days'], 'feed': feed['version'],
            'origin': ORIGIN, 'types': sorted(types, key=types.get), 'lines': sorted(lines, key=lines.get),
            'headsigns': sorted(heads, key=heads.get), 'calendars': len(calendars), 'hops': len(hop_list),
            'points': len(pts), 'patterns': len(pats), 'stops': int(stop_first[-1]), 'trips': len(trip_arr)}
    blob = json.dumps(head, ensure_ascii=False).encode()
    blob += b' ' * (-len(blob) % 4)
    rel = np.round((pts - [*ORIGIN, 0]) * 100).astype('<i4')
    parts = [MAGIC, struct.pack('<II', VERSION, len(blob)), blob, cal_bytes, first.tobytes(), rel.tobytes(),
             seen.tobytes(), b'\0' * (-len(seen) % 4), stop_first.tobytes(), stop_hop.tobytes(), stop_times.tobytes(),
             pat_meta.tobytes(), trip_arr.tobytes()]
    data = b''.join(parts)
    (MADE / 'transit.bin').write_bytes(data)
    print(f'{(MADE / 'transit.bin')}: {len(trip_arr)} trips, {len(pats)} patterns, {len(hop_list)} ways, {len(pts)} points, '
          f'{len(data) / 2**20:.1f} MB ({len(zlib.compress(data, 9)) / 2**20:.1f} MB compressed)', file=sys.stderr)
    per_type = defaultdict(int)
    for t in trip_arr:
        per_type[head['types'][t[3]]] += 1
    write_index('transit', {'all': {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'feed': feed['version'],
                                    'trips': len(trip_arr), 'vehicles': dict(sorted(per_type.items()))}},
                {'sources': SOURCES}, replace=True, folder=MADE)


if __name__ == '__main__':
    main()
