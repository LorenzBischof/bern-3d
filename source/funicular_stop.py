"""The bridges over the Gurtenbahn and the platform where its cars pass, for source/streetfurniture.py: the
scan has the bridges' decks (bernstructures.py) but not their railings, and the platform not at all. Where they
are is OpenStreetMap's; the railings' and supports' shapes are from photos, their sizes a guess."""
import math

import numpy as np
import shapely

NEAR = 12                  # m from its track: a bridge over it, or one that leads from such a bridge to the platform
RAIL_H, HALF = 1.05, 0.6  # m: a railing's height, and half the footbridge's width
# the footbridge from the middle of the road's bridge down to the platform (OpenStreetMap), and the height of its
# arch, m above the sea, by m along it: swissSURFACE3D's points on it, but for the last, the platform's
FOOTBRIDGE = [(2600314.7, 1196997.0), (2600305.0, 1196975.8)]
ARCH = [(0, 686.25), (2.9, 686.36), (10.2, 687.98), (13.1, 688.30), (16.0, 688.49), (19.0, 688.45), (20.5, 688.30)]
FOOT, STRUTS = 12.0, (6.5, 10.2, 13.8, 17.5)   # m along it: where its supports stand between the tracks, and hold it
ROAD_HALF = 2.4            # m: half the road's bridge, which the scan's deck is kept for
PLATFORM = 0.7, 0.72       # m: half its width, and its top over the ballast (level with a car's floor)
FILTER = ['w/bridge=yes', 'w/railway=platform']


def sampled(line, step):
    pts = np.array(line, float)
    along = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
    s = np.linspace(0, along[-1], max(2, math.ceil(along[-1] / step) + 1))
    pts = np.column_stack([np.interp(s, along, pts[:, k]) for k in range(2)])
    way = np.gradient(pts, axis=0)
    way /= np.linalg.norm(way, axis=1)[:, None]
    return pts, np.column_stack([way[:, 1], -way[:, 0]])


def bar(a, b, t, solid):
    """A square bar between two points in space."""
    a, b = np.array(a, float), np.array(b, float)
    d = (b - a) / np.linalg.norm(b - a)
    u = np.cross(d, [0, 0, 1.0]) if abs(d[2]) < 0.95 else np.array([1.0, 0, 0])
    u *= t / 2 / np.linalg.norm(u)
    v = np.cross(d, u)
    ring = lambda p: [tuple(p + u * i + v * j) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    return solid(ring(a), ring(b))


def drawn_here(cells):
    """Which of the scan's points on bridges are the footbridge's, or on the platform: those are drawn by stop()."""
    own = shapely.dwithin(shapely.LineString(FOOTBRIDGE), shapely.points(cells), 2.2)
    (e0, n0), (e1, n1) = FOOTBRIDGE
    along = (cells - [e0, n0]) @ np.array([e1 - e0, n1 - n0]) / math.dist(*FOOTBRIDGE)
    return own & (along > ROAD_HALF)


def railings(line, deck, solid, slab=None):
    """Both railings along a bridge, at the edges of the deck: deck(point, near) is its height or nan. Returns
    them, and with `slab`, the heights along the line, the deck itself, HALF m each side of it."""
    pts, right = sampled(line, 2.0)
    rail, floor = [], []
    if slab is not None:
        z = np.interp(np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))], *slab)
        for k in range(len(pts) - 1):
            ring = lambda down: [(*(pts[i] + right[i] * o), z[i] - down) for i, o in ((k, HALF), (k + 1, HALF), (k + 1, -HALF), (k, -HALF))]
            floor += solid(ring(0.22), ring(-0.03))
        edges = {side: HALF for side in (-1, 1)}
    else:
        z = np.array([deck(p, None) for p in pts])
        if np.isfinite(z).sum() < 3:
            return [], [], None
        on = np.flatnonzero(np.isfinite(z))
        pts, right, z = pts[on], right[on], z[on]
        edges = {}
        for side in (-1, 1):
            reach = [next((o for o in np.arange(0.4, 5, 0.1) if not math.isfinite(deck(p + r * side * o, h))), 5) for p, r, h in zip(pts, right, z)]
            edges[side] = float(np.median(reach)) - 0.15
    for side, edge in edges.items():
        at = pts + right * side * edge
        for k in range(len(at)):
            foot = (*at[k], z[k] - 0.1)
            rail += bar(foot, (*at[k], z[k] + RAIL_H), 0.05, solid)
            if k + 1 < len(at) and math.dist(at[k], at[k + 1]) < 4:
                for h in (0.15, 0.45, 0.75, RAIL_H):
                    rail += bar((*at[k], z[k] + h), (*at[k + 1], z[k + 1] + h), 0.05 if h == RAIL_H else 0.025, solid)
    return rail, floor, (pts, z)


def stop(nodes, ways, ground, decks, solid):
    """The parts, as (metal's surfaces, floors' surfaces, a point), of each bridge and platform by the track."""
    line = lambda ids: [nodes[i][:2] for i in ids if i in nodes]
    tracks = [line(ids) for tags, ids in ways if tags.get('railway') == 'funicular' and tags.get('gauge') == '1000']
    tracks = [t for t in tracks if len(t) > 1 and ground.inside(*t[0])]
    if not tracks:
        return
    track = shapely.union_all([shapely.LineString(t) for t in tracks])
    near = [(tags, line(ids), ids) for tags, ids in ways if len(line(ids)) > 1 and shapely.dwithin(track, shapely.LineString(line(ids)), NEAR)]
    platforms = [(p, ids) for tags, p, ids in near if tags.get('railway') == 'platform' and len(p) < 5 and shapely.LineString(p).length < 40]
    platform_top = lambda p: ground.heights(np.array([p], float))[0] + PLATFORM[1]
    def deck(p, h):
        floor = ground.heights(np.array([p], float))[0]
        return decks.height(*p, floor + 4 if h is None else h, 3 if h is None else 0.8)
    for tags, p, ids in near:
        if 'highway' not in tags or tags.get('bridge') != 'yes':
            continue
        # one that ends at the platform has its own deck, drawn whole: the scan has it as one with what is under it
        end = next((q for q, other in platforms for a in (ids[0], ids[-1]) if a in other), None)
        if end is not None:
            if ids[0] in next(other for q, other in platforms if q is end):
                p = p[::-1]
            if math.dist(p[0], FOOTBRIDGE[0]) > 3 or math.dist(p[-1], FOOTBRIDGE[1]) > 3:
                continue    # not the one that ARCH measures
            length = math.dist(p[0], p[-1])
            along, height = (np.array(v) for v in zip(*ARCH, (length, platform_top(p[-1]))))
            metal, floor, _ = railings(p, deck, solid, slab=(along, height))
            point = lambda s: np.array(p[0]) + (np.array(p[-1]) - p[0]) * s / length
            foot = point(FOOT)
            for s in STRUTS:
                metal += bar((*foot, ground.heights(foot[None])[0] - 0.2), (*point(s), np.interp(s, along, height) - 0.2), 0.14, solid)
        else:
            metal, floor, _ = railings(p, deck, solid)
        if metal:
            yield metal, floor, p[0]
    for p, _ in platforms:
        pts, right = sampled(p, 2.0)
        z, half = ground.heights(pts), PLATFORM[0]
        floor = []
        for k in range(len(pts) - 1):
            ring = lambda up: [(*(pts[i] + right[i] * o), z[i] + up) for i, o in ((k, half), (k + 1, half), (k + 1, -half), (k, -half))]
            floor += solid(ring(PLATFORM[1] - 0.15), ring(PLATFORM[1]))
            for o in (-half + 0.1, half - 0.1):
                q = pts[k] + right[k] * o
                floor += bar((*q, z[k] - 0.3), (*q, z[k] + PLATFORM[1] - 0.1), 0.12, solid)
        yield [], floor, p[0]
