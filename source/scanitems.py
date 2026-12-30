"""What the laser scan measures of the small things in the streets (street_items.py), into tiles/street-items.json: a line for each,
by its OpenStreetMap id, with its place, the axis it lies along (degrees from east to north), its length and its top in m.
streetfurniture.py takes them from there, as reading the scan takes some minutes and 19 GB.

    nix develop -c python3 source/scanitems.py

A thing is a group of the scan's points that are nothing else (class 1), no further than LINK apart, within reach of the
map's point and as long, wide and high as its kind is (KINDS). So one under a tree, against a wall or thinner than
the 20 cm between the scan's points isn't found, and a row of posters is one group: the nearest of
its things takes the place and size, the others only the axis. Laid over SWISSIMAGE, most lie within some 30 cm of theirs."""
import math, sys
from collections import Counter

import numpy as np
import shapely
from scipy.spatial import cKDTree

import osm
import street_items
from bernsignals import linked, scanned_near
from city_ground import Ground
from streetfurniture import SOURCES, read_osm
from swissdata import MADE, check_made, write_index, write_rows

LINK = 0.5      # m between points of one thing
POINTS = 5      # at least
# the points taken, m over the ground (from, to); how far the middle may be from the map's point; and the least and most
# length, width and top in m, as the scan has them (a little less than they are)
KINDS = {'table_tennis': ((0.45, 1.05), 1.5, (1.9, 3.2), (1.0, 2.0), (0.6, 0.95)),
         'street_cabinet': ((0.4, 2.6), 1.2, (0.5, 2.6), (0.25, 1.1), (0.7, 2.2)),
         'column': ((0.4, 5.0), 1.5, (0.6, 1.7), (0.5, 1.7), (1.6, 4.5)),
         'billboard': ((0.6, 5.0), 1.5, (0.8, 6.0), (0.0, 0.6), (1.4, 5.0)),
         'poster_box': ((0.6, 5.0), 1.5, (0.8, 3.0), (0.0, 0.6), (1.4, 4.0)),
         'swing': ((1.6, 3.6), 2.0, (1.5, 7.0), (0.0, 0.9), (1.9, 3.4)),
         'basketswing': ((1.6, 3.6), 2.0, (1.5, 7.0), (0.0, 0.9), (1.9, 3.4)),
         'lift_gate': ((0.7, 1.4), 2.0, (3.0, 8.0), (0.0, 0.7), (0.8, 1.35)),
         'flagpole': ((2.0, 14.0), 1.5, (0.0, 3.0), (0.0, 2.0), (5.0, 13.5))}
REACH = 7.0     # m round the map's points that are looked at
ROUND = {'column', 'flagpole'}   # without an axis
SIZED = {'table_tennis': (), 'column': ('top',), 'flagpole': ('top',), 'lift_gate': ('length',)}   # else both


def rectangle(points):
    """The smallest rectangle round points in plan: its middle, its longer side's direction in degrees, its length and width."""
    box = shapely.oriented_envelope(shapely.MultiPoint(points))
    if box.geom_type != 'Polygon':
        return None
    _, across, along = street_items.sides(box)
    return (shapely.get_coordinates(box.centroid)[0], math.degrees(math.atan2(along[1], along[0])) % 180,
            float(np.hypot(*along)), float(np.hypot(*across)))


def table(points):
    """As rectangle(), for a table tennis table: the direction in which the points reach as far as a table is long and wide."""
    length, width = street_items.TABLE_SIZE[:2]
    def spans(degrees):
        c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
        turned = (points - points.mean(0)) @ np.array([(c, -s), (s, c)])
        return turned.min(0), turned.max(0), np.array([(c, s), (-s, c)])
    def miss(degrees):
        low, high, _ = spans(degrees)
        return abs(high[0] - low[0] - length + 0.1) + abs(high[1] - low[1] - width + 0.1)
    best = min(range(0, 180, 2), key=miss)
    low, high, axes = spans(best)
    return points.mean(0) + (low + high) / 2 @ axes, best, *(high - low)


def fits(kind, at, points):
    """The groups of points (east, north, m over the ground) that can be the thing, the nearest first: [(how far, the group's
    first point, its middle, direction, length, top)]."""
    (low, high), reach, *limits = KINDS[kind]
    points = points[(points[:, 2] > low) & (points[:, 2] < high)]
    found = []
    label = linked(points, LINK) if len(points) else np.zeros(0)
    for k in np.unique(label):
        group = points[label == k]
        if len(group) < POINTS or not (box := (table if kind == 'table_tennis' else rectangle)(group[:, :2])):
            continue
        middle, along, length, width = box
        top = float(group[:, 2].max())
        off = math.dist(middle, at)
        if off <= reach and all(least <= v <= most for v, (least, most) in zip((length, width, top), limits)):
            found.append((off, tuple(np.round(group.min(0), 2)), middle, along, length, top))
    return sorted(found, key=lambda f: f[0])


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    check_made('ground')
    ground = Ground(MADE / 'ground')
    nodes, _ = read_osm(osm.only('street-items', *street_items.FILTER))
    items = [(kind, i, e, n) for i, (e, n, tags) in nodes.items()
             if tags and (kind := street_items.kind_of(tags)) in KINDS and ground.inside(e, n)]
    points = scanned_near([item[2:] for item in items], REACH, ground)
    tree = cKDTree(points[:, :2])

    candidates = []
    for kind, i, e, n in items:
        near = fits(kind, (e, n), points[tree.query_ball_point((e, n), REACH)])
        if near:
            candidates.append((near[0], kind, i))
    rows, taken = [], set()
    for (_, group, middle, along, length, top), kind, i in sorted(candidates, key=lambda c: (c[0][0], c[2])):
        row = {'id': f'n{i}', 'kind': kind}
        if kind not in ROUND:
            row['along'] = round(along)
        if group not in taken:   # else another thing's, in a row with this one
            row['at'] = [round(float(v), 2) for v in middle]
            row |= {name: round(value, 2) for name, value in (('length', length), ('top', top)) if name in SIZED.get(kind, ('length', 'top'))}
            taken.add(group)
        if len(row) > 2:
            rows.append(row)
    there, seen = Counter(kind for kind, *_ in items), Counter(row['kind'] for row in rows)
    for kind in KINDS:
        sizes = [f'{name} {np.median(v):.2f}' for name in ('length', 'top') if (v := [r[name] for r in rows if r['kind'] == kind and name in r])]
        print(f'{kind}: {seen[kind]} of {there[kind]} points, median {", ".join(sizes)}', file=sys.stderr)
    write_rows(street_items.FOUND, rows)
    write_index('street-items', {'all': dict(sorted(seen.items()))}, {'sources': SOURCES}, replace=True)


if __name__ == '__main__':
    main()
