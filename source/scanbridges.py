"""What the laser scan measures on the bridges that the city's model lacks (the decks bernstructures.py makes from the
scan), into tiles/bridges.json for bridges.py: a line for each railing with the corners of its top (east, north, height) and its
height over the deck, and the chain over it on a suspension bridge; and which decks OpenStreetMap has as
wood or metal grid. Apart from what draws them, as this reads 19 GB of scan.

    nix develop -c python3 source/scanbridges.py

Needs tiles/made/ground and the timetable's network (tiles/made/transit-network.npz), as bernstructures.py does.

A railing is points that are nothing else (class 1) near a deck's edge, most of them at one height over it (BAND). Both
sides are looked at on their own: a deck's outline is taken apart where a street or path of the map leaves over it. A railing goes on over
gaps of up to LINK, such as one under a tree. The scan misses thin ones: on a deck with a path of the map on it, a side with DROP below
it and nothing beside it has a railing too, as high as the rest of the side's or else of the USUAL height, as nobody would leave it
open."""
import math, sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely
from scipy.spatial import cKDTree

import bernstructures
import osm
from bernsignals import scanned
from survey import objects as survey_objects
from streetfurniture import read_osm
from swissdata import check_made, read_index, write_index, write_rows
from bridges import DECKS, FOUND, LOOKS, Line, Paved
import under_bridges

SOURCES = {
    'swissSURFACE3D (the railings and chains)': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'OpenStreetMap (the paths and their paving)': {'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
}
EDGE = 1.3         # m from a deck's edge to a railing's points: the survey's outline can be wider than between the railings
OVER = (0.6, 1.7)  # m over the deck
BAND = 0.24        # m: a railing's points are within this in height
TOP = 0.6          # of the most points in a band: a higher band with as many is the railing's top
LINK = 5.0         # m
LEAST = 3.0        # m, the shortest railing
ALONE = 8.0        # m measured along a side, or half of it, at least: less is something else on a wide road
DENSE = 0.7        # points a m of a railing, at least
LOCAL = 3.0        # m to both sides that its height is the median of
CORNER = 1.0       # m: a railing that ends this near where a side does, ends there
TURN = 40          # degrees: where the outline turns more, a side ends
LEAVES = 1.5       # m to both sides of a path's middle that are open
DROP = 1.0         # m from the deck to the ground or water beside it, from which on the building norm (SIA 358) asks for one
USUAL = 1.1        # m, about the median of those measured
INSIDE = 0.1       # m from the edge to a railing that isn't measured
BESIDE = 0.7       # m from the edge where a street, another deck or a building would be
RESUMES = 1.5, 2.2 # m from the edge where the street can go on: the scan's deck ends up to so far before the abutment does
LEVEL = 0.4        # m in height between the two then
OFF = (-1.2, 0.25) # m from the edge that a railing is drawn at, at most (negative inside)
HANGS = 'suspension'
AWAY = 14          # m behind a mast that a chain reaches at most
TWICE = 0.6        # m in plan and height between two decks' railings that are the same one
MAST_OVER = 2.0    # m that a chain's masts are over the railing at least


def outline(faces):
    """A deck's rings, as arrays of corners (east, north, height of its top), from its faces (bernstructures.deck)."""
    top = [f for f in faces if np.cross(np.subtract(f[1], f[0]), np.subtract(f[2], f[0]))[2] > 1e-6]
    height = {tuple(np.round(p[:2], 3)): p[2] for f in top for p in f}
    area = shapely.union_all([shapely.Polygon([np.round(p[:2], 3) for p in f]) for f in top])
    for poly in shapely.get_parts(shapely.orient_polygons(area)):
        for ring in (poly.exterior, *poly.interiors):
            c = shapely.get_coordinates(ring)
            yield np.array([(*p, height.get(tuple(np.round(p, 3)), np.nan)) for p in c])


def turns(ring):
    """How far a closed ring turns at each of its corners but the last, in degrees."""
    way = np.degrees(np.arctan2(*np.diff(ring, axis=0).T[::-1]))
    return np.abs((np.diff(way, prepend=way[-1]) + 180) % 360 - 180)


def sides(ring, paths):
    """The parts of a ring, as arrays of its corners, between its corners of more than TURN and where a path leaves."""
    ring = ring[np.isfinite(ring[:, 2])]
    # from its sharpest corner on, so that no side is cut where the ring happens to start
    first = int(turns(ring[:, :2]).argmax())
    ring = np.concatenate([ring[first:-1], ring[:first + 1]])
    line = shapely.simplify(shapely.LineString(ring[:, :2]), 0.15)
    c = shapely.get_coordinates(line)
    corners = shapely.LineString(ring[:, :2])
    ends = {round(corners.project(shapely.Point(p)), 2) for p, turn in zip(c, turns(c)) if turn > TURN}
    length = corners.length
    cuts = sorted(ends | {0.0, length})
    open_ = []
    for path in paths:
        for p in shapely.get_coordinates(shapely.intersection(path, corners)):
            s = corners.project(shapely.Point(p))
            open_.append((s - LEAVES, s + LEAVES))
    at = np.r_[0, np.cumsum(np.hypot(*np.diff(ring[:, :2], axis=0).T))]
    parts = shapely.LineString([(0, 0), (length, 0)])
    if open_:
        parts = shapely.difference(parts, shapely.union_all([shapely.box(a, -1, b, 1) for a, b in open_]))
    for part in shapely.get_parts(parts):
        if part.is_empty:
            continue
        a, b = part.bounds[0], part.bounds[2]
        inner = [a, *(s for s in cuts if a < s < b), b]
        for s, t in zip(inner, inner[1:]):
            if t - s < LEAST:
                continue
            on = np.unique([s, *at[(at > s) & (at < t)], t])
            yield np.stack([np.interp(on, at, ring[:, k]) for k in range(3)], 1)


def railings(side, points):
    """The railings along a side (its corners east, north, height; the deck to its left) among the scan's points: for each its top's
    corners, its height over the deck, its distance from the edge (negative on the deck's side) and from where to where it goes, in m."""
    line = shapely.LineString(side[:, :2])
    at = np.r_[0, np.cumsum(np.hypot(*np.diff(side[:, :2], axis=0).T))]
    xy = shapely.points(points[:, :2])
    s = shapely.line_locate_point(line, xy)
    near = (shapely.distance(line, xy) < EDGE) & (s > 0) & (s < line.length)
    s, p = s[near], points[near]
    over = p[:, 2] - np.interp(s, at, side[:, 2])
    keep = (over > OVER[0]) & (over < OVER[1])
    s, over, p = s[keep], over[keep], p[keep]
    if len(s) < 3:
        return []
    bands = np.arange(OVER[0], OVER[1] - BAND + 0.01, 0.04)
    counts = np.array([((over >= b) & (over < b + BAND)).sum() for b in bands])
    band = bands[np.flatnonzero(counts >= TOP * counts.max())[-1]]
    keep = (over >= band) & (over < band + BAND)
    order = np.argsort(s[keep])
    s, over, p = (v[keep][order] for v in (s, over, p))
    found = []
    for run in np.split(np.arange(len(s)), np.flatnonzero(np.diff(s) > LINK) + 1):
        a, b = s[run[0]], s[run[-1]]
        if b - a < LEAST or len(run) < DENSE * (b - a):
            continue
        a, b = 0.0 if a < CORNER else a, line.length if b > line.length - CORNER else b
        stations = np.linspace(a, b, max(2, round((b - a) / 2) + 1))
        # each point's distance from the edge, negative on the deck's side
        k = np.clip(np.searchsorted(at, s[run]) - 1, 0, len(side) - 2)
        way = side[k + 1, :2] - side[k, :2]
        rel = p[run, :2] - side[k, :2]
        off = -(way[:, 0] * rel[:, 1] - way[:, 1] * rel[:, 0]) / np.hypot(*way.T)
        off = float(np.clip(np.median(off), *OFF))
        whole = float(np.median(over[run]))
        top = []
        for t in stations:
            here = over[run][np.abs(s[run] - t) < LOCAL]
            top.append(np.interp(t, at, side[:, 2]) + (np.median(here) if len(here) > 3 else whole))
        found.append((straight(np.column_stack([beside(side, stations, off)[:, :2], top])), whole, off, (a, b)))
    return found if sum(b - a for *_, (a, b) in found) >= min(ALONE, line.length / 2) else []


def beside(side, stations, off):
    """The points (east, north, the side's height) at so many m along a side, `off` m out of it."""
    at = np.r_[0, np.cumsum(np.hypot(*np.diff(side[:, :2], axis=0).T))]
    on = np.stack([np.interp(stations, at, side[:, i]) for i in range(3)], 1)
    ahead = np.gradient(on[:, :2], axis=0)
    ahead /= np.hypot(*ahead.T)[:, None]
    on[:, :2] += off * np.stack([ahead[:, 1], -ahead[:, 0]], 1)
    return on


def unseen(side, found, open_at, street_at):
    """The railings that the scan doesn't have along a side, but for those it has (`found`, of railings()): where
    `open_at` says of points beside the deck (east, north, its height) that one could fall there, but not where
    `street_at` says of most of them that the street goes on a little further. For each its top's corners and height."""
    length = float(np.hypot(*np.diff(side[:, :2], axis=0).T).sum())
    height, off = (float(np.median([f[k] for f in found])) if found else usual for k, usual in ((1, USUAL), (2, -INSIDE)))
    ends = [0.0, *(v for f in sorted(found, key=lambda f: f[3]) for v in f[3]), length]
    for a, b in zip(ends[::2], ends[1::2]):
        if b - a < LEAST:
            continue
        stations = np.linspace(a, b, round(b - a) + 1)
        street = np.any([street_at(beside(side, stations, d)) for d in RESUMES], axis=0)
        free = np.r_[False, open_at(beside(side, stations, BESIDE)), False]
        for i, j in zip(np.flatnonzero(free[1:] & ~free[:-1]), np.flatnonzero(~free[1:] & free[:-1])):
            if stations[j - 1] - stations[i] >= LEAST and street[i:j].mean() <= 0.5:
                yield straight(beside(side, stations[i:j], off) + (0, 0, height)), height


def straight(points, within=0.04):
    """A line without the corners that are within so many m of it, also in height (Douglas-Peucker)."""
    if len(points) < 3:
        return points
    a, d = points[0], points[-1] - points[0]
    rel = points - a
    off = np.linalg.norm(rel - np.outer(rel @ d / (d @ d), d), axis=1) if d @ d else np.linalg.norm(rel, axis=1)
    k = int(off.argmax())
    return np.array([a, points[-1]]) if off[k] <= within else np.concatenate([straight(points[:k + 1], within)[:-1], straight(points[k:], within)])


def chain(rail, points, ground):
    """The chain over a railing of a suspension bridge (corners of its top) as bridges.chain takes it, or None: its masts where
    the points along it are highest near both ends, and between them the parabola that fits its points best."""
    a, b = rail[0], rail[-1]
    length = math.dist(a[:2], b[:2])
    u = (b[:2] - a[:2]) / length
    d = points[:, :2] - a[:2]
    s, w = d @ u, d @ [-u[1], u[0]]
    line = np.interp(s, [0, length], [a[2], b[2]])
    near = (np.abs(w) < 1.0) & (s > -AWAY) & (s < length + AWAY) & (points[:, 2] > line + 0.3) & (points[:, 2] < line + 7)
    s, z = s[near], points[near, 2]
    masts = []
    for end in (0, length):
        by = np.abs(s - end) < 5
        if by.sum() < 5 or (top := np.percentile(z[by], 95)) < np.interp(end, [0, length], [a[2], b[2]]) + MAST_OVER:
            return None
        masts.append((float(np.median(s[by & (z > top - 0.35)])), float(top)))
    (s0, z0), (s1, z1) = masts
    t = (s - s0) / (s1 - s0)
    curve, line = (2 * t - 1) ** 2, z0 + t * (z1 - z0)
    on = (t > 0.03) & (t < 0.97) & (curve > 0.2)
    if on.sum() < 10:
        return None
    # z = low + (line - low) * curve
    low = float(np.median((z[on] - line[on] * curve[on]) / (1 - curve[on])))
    place = lambda at: a[:2] + at * u
    anchors, off = [], float(np.median(w[near]))
    side = off * np.array([-u[1], u[0]])
    for (sm, zm), out in zip(masts, (-1, 1)):
        back = (out * (s - sm) > 1) & (z < zm)
        slope = float(np.median((zm - z[back]) / np.abs(s[back] - sm))) if back.sum() >= 5 else 4 * (zm - low) / (s1 - s0)
        slope = max(slope, 0.25)
        for far in np.arange(1, AWAY + 0.1, 0.25):
            foot = float(ground.heights((place(sm + out * far) + side)[None])[0])
            if zm - slope * far <= foot:
                break
        anchors.append([*(place(sm + out * far) + side), foot])
    tops = np.array([[*(place(sm) + side), zm] for sm, zm in masts])
    return {'chain': tops, 'low': low, 'anchors': anchors, 'feet': ground.heights(tops[:, :2])}


def once(found):
    """The railings (corners of the top, height, measured or not, number of the deck, ...) without what another deck has too,
    as where two meet: measured ones first, then the longest."""
    kept, lines = [], []
    for top, *about in sorted(found, key=lambda f: (not f[2], -shapely.LineString(f[0]).length)):
        line = Line(top)
        points = np.array([line(s) for s in line.steps(0.5)])
        free = np.ones(len(points), bool)
        xy, plan = shapely.points(points[:, :2]), shapely.LineString(top[:, :2])
        for other, other_plan, deck in lines:
            if deck != about[2] and shapely.dwithin(plan, other_plan, TWICE):
                there = np.interp(shapely.line_locate_point(other_plan, xy), other.at, other.corners[:, 2])
                free &= (shapely.distance(xy, other_plan) > TWICE) | (np.abs(there - points[:, 2]) > TWICE)
        ends = np.flatnonzero(np.diff(np.r_[False, free, False]))
        for i, j in zip(ends[::2], ends[1::2]):
            if free.all():
                kept.append((top, *about))
            elif line.steps(0.5)[j - 1] - line.steps(0.5)[i] >= LEAST:
                kept.append((straight(points[i:j]), *about))
        lines.append((line, plan, about[2]))
    return kept


def rounded(value):
    """Numbers to the cm, also in lists."""
    return np.round(value, 2).tolist()


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    check_made('ground')
    sheets = sorted(tuple(map(int, k.split('-'))) for k in read_index()['ground']['squares'])
    city = list(bernstructures.structures()[1].values())
    decks = [faces for faces, *_ in bernstructures.scan_decks(city, sheets, Paved([]))]
    areas = [shapely.union_all([shapely.Polygon([p[:2] for p in f]) for f in faces if np.ptp([p[2] for p in f]) < 5 and
                                abs(np.cross(np.subtract(f[1], f[0]), np.subtract(f[2], f[0]))[2]) > 1e-6]) for faces in decks]
    tree = shapely.STRtree(areas)
    nodes, ways = read_osm(osm.only('bridges', 'w/highway', 'w/man_made=bridge'))
    lines, hanging = [], []
    for tags, ids in ways:
        points = [nodes[i][:2] for i in ids if i in nodes]
        if len(points) < 2:
            continue
        line = shapely.LineString(points)
        if tags.get('bridge:structure') == HANGS:
            hanging.append(line)
        if 'highway' in tags and tags.get('area') != 'yes':
            lines.append((tags, line))
    ends = shapely.STRtree([line for _, line in lines])
    hanging = shapely.union_all(hanging)

    boxes = np.array([shapely.bounds(a) for a in areas])
    squares = sorted({(e, n) for w, s, e1, n1 in (boxes + (-AWAY - 5, -AWAY - 5, AWAY + 5, AWAY + 5)) // 1000
                      for e in range(int(w), int(e1) + 1) for n in range(int(s), int(n1) + 1)} & set(sheets))
    with ProcessPoolExecutor(3) as pool:
        points = np.concatenate(list(pool.map(scanned, squares)))
    grid = cKDTree(points[:, :2])
    ground = bernstructures.Ground(bernstructures.MADE / 'ground')
    # what can be beside a deck: another one, one of the city's, a building
    others = np.array([t for ts in city for t in ts])
    low, high = others[..., 2].min(1), others[..., 2].max(1)
    others = shapely.STRtree(shapely.polygons(others[..., :2]))
    cover = list(survey_objects((*boxes.min(0)[:2], *boxes.max(0)[2:]), 'LCSF'))
    houses = shapely.STRtree(under_bridges.areas_of(cover, 'Gebaeude'))
    streets = shapely.STRtree(under_bridges.areas_of(cover, 'Strasse_Weg'))

    def open_at(p):
        xy = shapely.points(p[:, :2])
        free = p[:, 2] - ground.heights(p[:, :2]) > DROP
        free[tree.query(xy, 'intersects')[0]] = False
        free[houses.query(xy, 'intersects')[0]] = False
        k, t = others.query(xy, 'intersects')
        free[k[(low[t] < p[k, 2] + DROP) & (high[t] > p[k, 2] - DROP)]] = False
        return free

    def street_at(p):
        on = np.zeros(len(p), bool)
        on[streets.query(shapely.points(p[:, :2]), 'intersects')[0]] = True
        return on & (np.abs(p[:, 2] - ground.heights(p[:, :2])) < LEVEL)

    rows, found, count = [], [], Counter()
    for number, (area, faces) in enumerate(zip(areas, decks)):
        # the paths on the deck: those that are a bridge on the map, the longest first
        own = [(tags, line) for tags, line in (lines[k] for k in ends.query(area, 'intersects')) if tags.get('bridge', 'no') != 'no']
        on = sorted(((shapely.intersection(line, area).length, tags) for tags, line in own), key=lambda p: -p[0])
        on = [tags for length, tags in on if length > 2]
        hangs = bool(on) and shapely.intersects(hanging, area)
        surfaces = {tags.get('surface') for tags in on}
        thin = bool(on) and on[0].get('name') in LOOKS
        if thin or len(surfaces) == 1 and surfaces & DECKS.keys():
            surface = {'surface': surfaces.pop()} if len(surfaces) == 1 else {}
            rows.append({'at': rounded(shapely.get_coordinates(shapely.point_on_surface(area))[0]), **surface, **({'thin': True} if thin else {})})
        # the streets and paths that leave over its edge: its own, and those that join them, not one that passes below
        joints = shapely.multipoints(shapely.get_coordinates([line for _, line in own]))
        leaving = [line for _, line in own] + [lines[k][1] for k in ends.query(joints, 'dwithin', distance=0.1)]
        w, s, e, n = shapely.bounds(area)
        near = points[grid.query_ball_point(((w + e) / 2, (s + n) / 2), math.hypot(e - w, n - s) / 2 + AWAY + 2)]
        about = number, on[0].get('name') if on else None, near if hangs else None
        before = len(found)
        for side in (side for ring in outline(faces) for side in sides(ring, leaving)):
            seen = railings(side, near)
            found += [(top, height, True, *about) for top, height, *_ in seen]
            found += [(top, height, False, *about) for top, height in unseen(side, seen, open_at, street_at)] if on else []
        count['decks'] += 1
        count['decks with a railing'] += len(found) > before
    for top, height, measured, _, name, near in once(found):
        length = shapely.LineString(top[:, :2]).length
        row = {'name': name} if name in LOOKS else {}
        row |= {'rail': rounded(top), 'height': rounded(height), **({} if measured else {'unseen': True})}
        if near is not None and length > 20 and (hung := chain(top, near, ground)):
            row |= {k: rounded(v) for k, v in hung.items()}
            count['chains'] += 1
        rows.append(row)
        count['railings'] += 1
        count['m of railings'] += round(length)
        count['m not seen'] += 0 if measured else round(length)
    print(dict(count), file=sys.stderr)
    write_rows(FOUND, rows)
    write_index('bridges', {'all': dict(count)}, {'sources': SOURCES}, replace=True)


if __name__ == '__main__':
    main()
