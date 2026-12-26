"""The fountains of the cadastral survey, for squares of 1 km on the LV95 grid, into
tiles/fountains/: one file a square, in the buildings' format (pack.py), each part
with EGID 0. A basin is a stone rim round water; a column stands where the survey draws one.

    nix develop -c python3 source/swissfountains.py --bfs 351
    nix develop -c python3 source/swissfountains.py 2600-1200 2601-1201

As swissbuildings.py: the first builds every square that touches the municipality with that BFS
number (351 is Bern) and removes the others, the second the squares from the first to the second
and leaves the others. Squares without a fountain have no file.

The survey's single objects (Einzelobjekte) of the kind `Brunnen` give the outlines: areas, and
closed lines, for basins and the columns in them. Some basins it draws twice, the rim's outer
and inner edge, and the inner one is then the water's outline (EDGE). Its open lines (a
partition, a spout?) are left out. The heights are measured in swissSURFACE3D's point cloud (2023): the rim's top is the median
of the points on it, a column's the highest point on it, the ground the median of the ground's
points round the fountain. swissSURFACE3D's raster has street furniture taken out: it is flat over
the fountains. What the points can't tell (the laser sees no water, the rim's thickness and the
column's shape at 10 points a m²) is taken as in WATER_DOWN, RIM and the columns' straight sides,
and a fountain with too few points on it gets GUESS's heights; the script counts those.

The point cloud comes as 120 to 150 MB a km² zipped (LAS), kept in ~/.cache/bern-3d/downloads
(swissground.py reads it too), and the points near a square's fountains beside it."""
import argparse, hashlib, math, os, sys

import numpy as np
import shapely

from pack import pack
from scan import las_points, scan_item
from survey import SOURCE as SURVEY, objects as survey_objects
from swissdata import CACHE, TILES, fetch, squares_asked, write_index

MARGIN = 40          # m of survey round a square
REACH = 2.0          # m round a fountain whose points are kept
RIM = 0.2            # m, the rim's thickness: not measurable at the scan's density (guess)
WATER_DOWN = 0.15    # m from the rim's top down to the water: the laser sees no water (guess)
COLUMN = 1.0         # m, an outline no wider than this inside or without a basin is a column
EDGE = 1.0           # m: an outline inside a basin's, nowhere further from it than this, is the
                     # rim's inner edge (the survey draws some rims as two lines), not a basin
GUESS = {'rim': 0.7, 'column': 1.5}   # m above the ground where the scan has too few points
BELOW = 0.3          # m the sides reach under the lowest ground, so that none stands in the air
STONE = (0xa1, 0x9f, 0x99)   # the tops of rims and columns: the outdoor steps' colour (COVER.Treppe)
WATER = (0x96, 0xa2, 0xa9)   # the survey's basins in the aerial photo (COVER.Wasserbecken)
OBJECT, GROUND, NOISE = 1, 2, 7   # the scan's classes: unclassified (street furniture), ground, low noise
SOURCES = {
    'Cadastral survey, single objects (amtliche Vermessung)': SURVEY,
    'swissSURFACE3D': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}


def outlines(square):
    """The survey's fountains whose middle is in the square, as shapely polygons (areas and closed
    lines), each once, in a fixed order."""
    e, n = square
    reach = (e * 1000 - MARGIN, n * 1000 - MARGIN, e * 1000 + 1000 + MARGIN, n * 1000 + 1000 + MARGIN)
    found = set()
    for layer in ('SOSF', 'SOLI'):
        for kind, rings in survey_objects(reach, layer):
            ring = rings[0]
            if kind != 'Brunnen' or len(ring) < 4 or ring[0] != ring[-1]:
                continue
            poly = shapely.make_valid(shapely.Polygon(ring))
            if poly.geom_type != 'Polygon' or poly.area < 0.01:
                continue
            m = poly.centroid
            if e * 1000 <= m.x < e * 1000 + 1000 and n * 1000 <= m.y < n * 1000 + 1000:
                found.add(shapely.normalize(shapely.set_precision(poly, 0.001)).wkb)
    return [shapely.from_wkb(w) for w in sorted(found)]


def scan_points(square, polys):
    """The scan's points within REACH of the fountains: (east, north, height, class) arrays."""
    item, url = scan_item(square)
    boxes = np.array([[p.bounds[0] - REACH, p.bounds[1] - REACH, p.bounds[2] + REACH, p.bounds[3] + REACH]
                      for p in polys])
    key = hashlib.sha256(boxes.round(3).tobytes()).hexdigest()[:12]
    kept = CACHE / f'{item}-fountains-{key}.npz'
    if not kept.exists():
        points = {k: [] for k in 'enhc'}
        lo, hi = boxes[:, :2].min(0), boxes[:, 2:].max(0)
        for e, n, h, c in las_points(fetch(url, f'{item}.las.zip')):
            near = (e >= lo[0]) & (e <= hi[0]) & (n >= lo[1]) & (n <= hi[1])
            near[near] = ((e[near, None] >= boxes[:, 0]) & (e[near, None] <= boxes[:, 2])
                          & (n[near, None] >= boxes[:, 1]) & (n[near, None] <= boxes[:, 3])).any(1)
            for k, v in zip('enhc', (e, n, h, c)):
                points[k].append(v[near])
        tmp = kept.with_suffix(f'.{os.getpid()}.npz')
        np.savez(tmp, **{k: np.concatenate(v) for k, v in points.items()})
        tmp.replace(kept)
    d = np.load(kept)
    return d['e'], d['n'], d['h'], d['c']


def prism(ring, bottom, top, inward=False):
    """The sides of a ring of (east, north) from bottom to top, facing out (in with `inward`)."""
    ring = list(shapely.LinearRing(ring).coords)[:-1]
    if shapely.LinearRing(ring).is_ccw == inward:
        ring.reverse()
    return [('WallSurface', [(*a, bottom), (*b, bottom), (*b, top), (*a, top)])
            for a, b in zip(ring, ring[1:] + ring[:1])]


def lid(poly, height):
    """A flat polygon (holes too) at a height as triangles facing up."""
    out = []
    for t in shapely.constrained_delaunay_triangles(poly).geoms:
        ring = list(shapely.orient_polygons(t).exterior.coords)[:3]
        out.append(('RoofSurface', [(*p, height) for p in ring]))
    return out


def fountain_parts(polys, points, counts):
    """The parts to draw, as (surfaces, roof colour) in the order of the outlines: for a basin its
    rim (sides and stone top) and its water, for a column its sides and top."""
    e, n, h, c = points
    columns = [p for p in polys if max(p.bounds[2] - p.bounds[0], p.bounds[3] - p.bounds[1]) <= COLUMN]
    basins = [p for p in polys if not any(p is q for q in columns)]
    # a basin's inner edge, where the survey draws one: the water's outline, not a basin of its own
    edges = {}
    for poly in basins:
        for q in basins:
            if (q is not poly and q.area < poly.area and poly.contains(q)
                    and poly.exterior.hausdorff_distance(q.exterior) <= EDGE
                    and (id(poly) not in edges or q.area > edges[id(poly)].area)):
                edges[id(poly)] = q
    inner = {id(q) for q in edges.values()}
    parts = []
    for poly in polys:
        if id(poly) in inner:
            counts['inner edges'] += 1
            continue
        shape = shapely.buffer(poly, REACH)
        inside = shapely.contains_xy(shape, e, n)
        ground = h[inside & (c == GROUND) & ~shapely.contains_xy(poly, e, n)]
        if not len(ground):
            ground = h[inside & (c != NOISE)]
        if not len(ground):
            counts['no ground'] += 1
            continue
        base, bottom = np.median(ground), ground.min() - BELOW
        on = shapely.contains_xy(shapely.buffer(poly, 0.25), e, n) & (c == OBJECT) & (h > base + 0.2)
        if any(poly is q for q in columns):
            top = h[on].max() if on.sum() >= 1 else math.nan
            if math.isnan(top) or top - base > 15:
                counts['column guessed'] += 1
                top = base + GUESS['column']
            counts['columns'] += 1
            parts.append((prism(poly.exterior.coords, bottom, top) + lid(poly, top), STONE))
            continue
        # the rim: the points on the outline's band, not on a column standing in the basin
        band = shapely.difference(shapely.buffer(poly.exterior, 0.3), shapely.union_all(
            [shapely.buffer(q, 0.3) for q in columns if poly.contains(q.centroid)] or [shapely.Polygon()]))
        rim = h[shapely.contains_xy(band, e, n) & (c == OBJECT) & (h > base + 0.2) & (h < base + 2.5)]
        if len(rim) >= 3:
            top = float(np.median(rim))
        else:
            counts['rim guessed'] += 1
            top = base + GUESS['rim']
        counts['basins'] += 1
        water = edges.get(id(poly)) or shapely.buffer(poly, -RIM, join_style='mitre')
        if water.is_empty or water.area < 0.05:
            parts.append((prism(poly.exterior.coords, bottom, top) + lid(poly, top), STONE))
            continue
        water = max(getattr(water, 'geoms', [water]), key=lambda g: g.area)
        # what stands in the basin (a column, a smaller basin) has a hole in the water
        within = [q for q in polys if q is not poly and q.area < poly.area and poly.contains(q.centroid)
                  and id(q) not in inner]
        if within:
            water = shapely.difference(water, shapely.union_all(within))
            water = max(getattr(water, 'geoms', [water]), key=lambda g: g.area)
        level = top - WATER_DOWN
        rim_top = shapely.difference(poly, water)
        sides = prism(poly.exterior.coords, bottom, top) + prism(water.exterior.coords, level, top, inward=True)
        parts.append((sides + lid(rim_top, top), STONE))
        parts.append((lid(water, level), WATER))
    return parts


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    _, chosen, whole = squares_asked(parser)
    folder = TILES / 'fountains'
    folder.mkdir(parents=True, exist_ok=True)
    done, total = {}, {}
    for square in sorted(chosen):
        name = '{}-{}'.format(*square)
        old = folder / f'{name}.bin'
        polys = outlines(square)
        if not polys:
            old.unlink(missing_ok=True)
            done[name] = None
            continue
        item, _ = scan_item(square)
        counts = dict.fromkeys(('basins', 'columns', 'inner edges', 'rim guessed', 'column guessed', 'no ground'), 0)
        parts = fountain_parts(polys, scan_points(square, polys), counts)
        data = pack([(0, surfaces, colour) for surfaces, colour in parts if surfaces],(square[0] * 1000, square[1] * 1000))
        old.write_bytes(data)
        done[name] = {**{k: v for k, v in counts.items() if v}, 'bytes': len(data),
                      'sha256': hashlib.sha256(data).hexdigest(),
                      'sources': {'single objects': 'source/survey', 'swissSURFACE3D': item}}
        for k, v in counts.items():
            total[k] = total.get(k, 0) + v
        print(f'{name}: {counts}', file=sys.stderr)
    if whole:
        for old in folder.glob('*.bin'):
            if not done.get(old.stem):
                old.unlink()
    print(f'all: {total}', file=sys.stderr)
    write_index('fountains', done, {'sources': SOURCES}, replace=whole)


if __name__ == '__main__':
    main()
