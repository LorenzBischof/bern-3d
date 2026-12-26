"""The railway tracks, and the train tracks' heights, one smooth line along each, for the rails
(swissrails.py) and the trains on them (transit.py) alike: each OSM way is fitted with the ways
before and after it (line()), which transit.shape() needs to tell a deck from what crosses it."""
import math
from collections import defaultdict
from types import SimpleNamespace

import numpy as np
from scipy.spatial import cKDTree

from funicular_frame import on_frame
from transit_paths import TURN

CONTEXT = 60      # m of the ways before and after a way on the ground, for its heights
LONGEST = 3000    # m: how far to look for them past bridges and tunnels


def on_track(tags):
    """Whether a way is a track with its rails on ballast (swissrails.py draws it): a train's
    unless it is mapped as embedded, a metre-gauge funicular's, and a tram's mapped as not embedded."""
    kind, embedded = tags.get('railway'), tags.get('embedded')
    return (kind in ('rail', 'narrow_gauge', 'light_rail') and embedded not in ('yes', 'paved')
            or kind == 'funicular' and tags.get('gauge') == '1000'
            or kind == 'tram' and embedded == 'no')


def fitted(tags):
    """Whether a track's heights are a smooth line: one on ballast, and a park's miniature railway."""
    return on_track(tags) or tags.get('railway') == 'miniature' and tags.get('gauge') is not None


def in_street(tags):
    """Whether a way is a track in the street: a tram's track unless it is mapped as not embedded
    (on its own ballast), and any other embedded track; and those that have only rails too: a
    narrower funicular's, on its steel frame, and a park's miniature railway (one without a gauge
    is an inclined lift or a siding in a shed)."""
    kind, gauge = tags.get('railway'), tags.get('gauge')
    if kind in ('funicular', 'miniature'):
        return gauge is not None and not on_track(tags)
    return tags.get('embedded') in ('yes', 'paved') or (tags.get('railway') == 'tram' and tags.get('embedded') != 'no')


class TrackHeights:
    """The railway tracks (`ways`: train tracks, trams' tracks), and each train track's points with
    their heights, from `fit(route, net, part)` (transit.shape() with `fit`: points every metre, or
    None where no height is known), and the height of a train track at points on it. The tracks on
    the funicular's frame have `frame`'s heights (funicular_frame.rail_heights())."""

    def __init__(self, nodes, ways, fit, frame=None):
        self.nodes, self.fit, self.frame = nodes, fit, frame
        self.ways = {w: v for w, v in ways.items() if (on_track(v[0]) or in_street(v[0]) or v[0].get('railway') == 'tram') and len(v[1]) > 1}
        self.at_node = defaultdict(list)   # by the ways' ends, where extend() goes on from
        for wid, (_, nds) in self.ways.items():
            for n in (nds[0], nds[-1]):
                self.at_node[n].append(wid)
        self.net = SimpleNamespace(mode='rail', ways=self.ways)
        self.cache, self.trees = {}, {}

    def route(self, wid):
        """The route shape() takes for a track (line()) and the part that is its own."""
        return line(wid, self.nodes, self.ways, self.at_node)

    def profile(self, wid):
        """A train track's points (e, n, height of the ballast's top) and whether each is seen, or None."""
        if wid not in self.cache:
            route, part = self.route(wid) if fitted(self.ways[wid][0]) else (None, None)
            self.cache[wid] = route and self.fit(route, self.net, part)
        return self.cache[wid]

    def __call__(self, wids, pts):
        """At each point (n × 2) the height of the track wids names, NaN where that isn't one."""
        out = np.full(len(pts), np.nan)
        wids = np.array(wids, object)
        for wid in set(wids.tolist()) & self.ways.keys():
            if self.frame and on_frame(self.ways[wid][0]):
                pick = np.flatnonzero(wids == wid)
                out[pick] = self.frame(pts[pick])
                continue
            found = self.profile(wid)
            if found is None:
                continue
            xyz = found[0]
            if wid not in self.trees:
                self.trees[wid] = cKDTree(xyz[:, :2])
            pick = np.flatnonzero(wids == wid)
            p = pts[pick]
            _, i = self.trees[wid].query(p)
            # on the nearer of the two segments at the nearest point
            best, z = np.full(len(p), np.inf), np.zeros(len(p))
            for a in (np.maximum(i - 1, 0), np.minimum(i, len(xyz) - 2)):
                d = xyz[a + 1, :2] - xyz[a, :2]
                t = np.clip(np.einsum('ij,ij->i', p - xyz[a, :2], d) / np.maximum(np.einsum('ij,ij->i', d, d), 1e-12), 0, 1)
                dist = np.linalg.norm(xyz[a, :2] + t[:, None] * d - p, axis=1)
                better = dist < best
                best = np.where(better, dist, best)
                z = np.where(better, xyz[a, 2] + t * (xyz[a + 1, 2] - xyz[a, 2]), z)
            out[pick] = z
        return out


def off_ground(tags):
    """Off the ground: on a bridge, in a tunnel, under a cover."""
    return any(tags.get(k, 'no') != 'no' for k in ('bridge', 'tunnel', 'covered')) or tags.get('location') == 'underground'


def extend(start, heading, at_node, nodes, ways, used):
    """From node `start`, going `heading` (unit e, n), the segments (node before, node after, way)
    of the ways it goes on into as straight as a train can, outward, until CONTEXT m of them lie on
    the ground (a viaduct of many ways is passed), at most LONGEST m."""
    out, node, length, on_ground, seen = [], start, 0.0, 0.0, set(used)
    while on_ground < CONTEXT and length < LONGEST:
        best, best_cos = None, math.cos(math.radians(TURN['rail']))
        for wid in at_node.get(node, ()):
            if wid in seen:
                continue
            nds = ways[wid][1]
            for path in (nds, nds[::-1]):
                if path[0] != node:
                    continue
                (e0, n0), (e1, n1) = nodes[path[0]], nodes[path[1]]
                d = math.hypot(e1 - e0, n1 - n0)
                if d < 1e-6:
                    continue
                cos = ((e1 - e0) * heading[0] + (n1 - n0) * heading[1]) / d
                if cos >= best_cos:
                    best, best_cos = (wid, path), cos
        if best is None:
            break
        wid, path = best
        seen.add(wid)
        for a, b in zip(path, path[1:]):
            out.append((a, b, wid))
            (e0, n0), (e1, n1) = nodes[a], nodes[b]
            d = math.hypot(e1 - e0, n1 - n0)
            length += d
            on_ground += 0 if off_ground(ways[wid][0]) else d
            if d > 1e-6:
                heading = ((e1 - e0) / d, (n1 - n0) / d)
            if on_ground >= CONTEXT:
                break
        node = out[-1][1]
    return out


def line(wid, nodes, ways, at_node):
    """The route shape() takes for a way, with the ways before and after it (extend()), and the
    part that is the way's own."""
    nds = [n for n in ways[wid][1] if n in nodes]
    if len(nds) < 2:
        return None, None
    def heading(a, b):
        (e0, n0), (e1, n1) = nodes[a], nodes[b]
        d = max(math.hypot(e1 - e0, n1 - n0), 1e-9)
        return ((e1 - e0) / d, (n1 - n0) / d)
    after = extend(nds[-1], heading(nds[-2], nds[-1]), at_node, nodes, ways, {wid})
    before = extend(nds[0], heading(nds[1], nds[0]), at_node, nodes, ways, {wid})
    # before, turned round: each point carries the way of the segment that leaves it, forward
    route = [(*nodes[b], w) for a, b, w in before[::-1]]
    start = len(route)
    route += [(*nodes[n], wid) for n in nds]
    if after:
        route[-1] = (*nodes[nds[-1]], after[0][2])
    # after: each point with the way of the segment that leaves it, the last its own
    route += [(*nodes[b], (after[i + 1] if i + 1 < len(after) else after[i])[2]) for i, (a, b, w) in enumerate(after)]
    return route, (start, start + len(nds) - 1)
