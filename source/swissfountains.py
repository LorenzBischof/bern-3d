"""The fountains of the cadastral survey and those only OpenStreetMap has, for squares of 1 km on the LV95 grid, into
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
partition, a spout?) are left out. The survey has about a third of the city's fountains; the others come from
OpenStreetMap (osmfountains.py), which has their parts too, and drinking fountains as points.

The heights are measured in swissSURFACE3D's point cloud (2023): the rim's top is the median
of the points on it, a column's the highest point on it, a wider block's the median, the ground the median of the ground's
points round the fountain. swissSURFACE3D's raster has street furniture taken out: it is flat over
the fountains. A rim that the laser saw no higher than the ground is LOW; and a pond without a rim that the survey's
land cover has as water is the ground's already, and left out. What the points can't tell (the laser sees no water, the
rim's thickness and the column's shape at 10 points a m²) is taken as in WATER_DOWN, RIM and the columns' straight sides,
and a fountain with too few points on it gets GUESS's heights; the script counts those.

The point cloud comes as 120 to 150 MB a km² zipped (LAS), kept in ~/.cache/bern-3d/downloads
(swissground.py reads it too), and the points near a square's fountains beside it."""
import argparse, functools, hashlib, os, sys
from dataclasses import replace

import numpy as np
import shapely

import osm, osmfountains
from osmfountains import Shape, width
from pack import pack
from scan import STEP, las_points, scan_ground, scan_item
from survey import SOURCE as SURVEY, objects as survey_objects
from swissdata import CACHE, TILES, fetch, squares_asked, write_index

MARGIN = 40          # m of survey round a square
REACH = 2.0          # m round a fountain whose points are kept
RIM = 0.2            # m, the rim's thickness: not measurable at the scan's density (guess)
WATER_DOWN = 0.15    # m from the rim's top down to the water: the laser sees no water (guess)
COLUMN = 1.0         # m, an outline no wider than this inside or without a basin is a column
EDGE = 1.0           # m: an outline inside a basin's, nowhere further from it than this, is the
                     # rim's inner edge (the survey draws some rims as two lines), not a basin
LOW = 0.12           # m, the rim of a basin that the scan sees no higher than the ground (guess)
LOW_POINTS = 3       # points a m² on a rim that show that it is as low as that
TOWER = 2.0          # m: a column no wider than this may be outlined as a basin
HIGHEST_RIM = 1.4    # m: above it nobody could drink, so what the laser saw there is a figure or a bush
ROUND = 0.6          # the share of a pond's edge with a rim from which on it stands above the ground
GUESS = {'rim': 0.7, 'column': 1.5}   # m above the ground where the scan has too few points
BELOW = 0.3          # m the sides reach under the lowest ground, so that none stands in the air
STONE = (0xa1, 0x9f, 0x99)   # the tops of rims and columns: the outdoor steps' colour (COVER.Treppe)
WATER = (0x96, 0xa2, 0xa9)   # the survey's basins in the aerial photo (COVER.Wasserbecken)
COLOURS = {'stone': STONE, 'metal': (138, 141, 143), 'wood': (156, 123, 91)}   # the last two the street furniture's
OBJECT, GROUND = 1, 2   # the scan's classes: unclassified (street furniture), ground
GROUND_CELLS = 10    # m round a fountain whose ground is taken where the laser saw none beside it
WATER_COVER = {'Wasserbecken', 'Gewaesser_stehendes', 'Gewaesser_fliessendes'}
COUNTS = ('basins', 'columns', 'inner edges', 'rim guessed', 'rim low', 'in the ground', 'column guessed', 'no ground')
SOURCES = {
    'OpenStreetMap (fountains the survey lacks)': {'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    'Cadastral survey, single objects (amtliche Vermessung)': SURVEY,
    'swissSURFACE3D': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}


@functools.cache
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


def largest(area):
    return max(getattr(area, 'geoms', [area]), key=lambda g: g.area, default=shapely.Polygon())


def lid(poly, height):
    """A flat polygon (holes too) at a height as triangles facing up."""
    out = []
    for t in shapely.constrained_delaunay_triangles(poly).geoms:
        ring = list(shapely.orient_polygons(t).exterior.coords)[:3]
        out.append(('RoofSurface', [(*p, height) for p in ring]))
    return out


def ground_near(square, point):
    """The scan's ground round a point: the median of the cells within GROUND_CELLS; None without any."""
    grid = scan_ground(square)[1]
    i, j = int((point.x - square[0] * 1000) / STEP), int((point.y - square[1] * 1000) / STEP)
    cells = grid[max(j - GROUND_CELLS, 0):j + GROUND_CELLS + 1, max(i - GROUND_CELLS, 0):i + GROUND_CELLS + 1]
    return float(np.nanmedian(cells)) if np.isfinite(cells).any() else None


def plane(ground, base):
    """The height of the ground's slope at (east, north) points, from its points; level at `base` with too few."""
    if len(ground) < 10:
        return lambda at: np.full(len(at), base)
    middle = ground[:, :2].mean(0)
    fit = np.linalg.lstsq(np.c_[ground[:, :2] - middle, np.ones(len(ground))], ground[:, 2])[0]
    return lambda at: np.c_[at - middle, np.ones(len(at))] @ fit


def survey_shapes(polys, counts):
    """The survey's outlines as shapes to draw, in their order."""
    basins = [p for p in polys if width(p) > COLUMN]
    # a basin's inner edge, where the survey draws one: the water's outline, not a basin of its own
    edges = {}
    for poly in basins:
        for q in basins:
            if (q is not poly and q.area < poly.area and poly.contains(q)
                    and poly.exterior.hausdorff_distance(q.exterior) <= EDGE
                    and (id(poly) not in edges or q.area > edges[id(poly)].area)):
                edges[id(poly)] = q
    inner = {id(q) for q in edges.values()}
    counts['inner edges'] += len(inner)
    return [Shape(p, width(p) <= COLUMN, [edges[id(p)]] if id(p) in edges else [])
            for p in polys if id(p) not in inner]


def solid_top(shape, points, base, slope, counts):
    """The height of a solid's top."""
    e, n, h, c = points
    poly = shape.outline
    if width(poly) <= COLUMN:
        on = shapely.contains_xy(shapely.buffer(poly, 0.25), e, n) & (c == OBJECT) & (h > base + 0.2)
        if on.any() and h[on].max() - base <= shape.highest:
            return h[on].max()
        guess = GUESS['column']
    else:   # its top, not that of what stands on it
        on = shapely.contains_xy(poly, e, n) & ((c == OBJECT) | (c == GROUND))
        if np.count_nonzero(on) >= 3:
            up = h[on] - slope(np.c_[e, n][on]) > 0.2
            # hardly above the ground: over its highest point there, so that no lawn shows through
            return np.median(h[on]) if np.median(up) else h[on][~up].max() + LOW
        guess = GUESS['rim']
    counts['column guessed'] += 1
    return base + (shape.usual or guess)


def is_tower(poly, points, base):
    """Whether a small outline is a column's: all the laser saw on it is above a rim (the Meret Oppenheim fountain)."""
    e, n, h, c = points
    on = h[shapely.contains_xy(poly, e, n) & (c == OBJECT)]
    return width(poly) <= TOWER and len(on) >= 5 and np.percentile(on, 10) > base + HIGHEST_RIM


def rim_top(poly, standing, points, base, slope, covered, counts):
    """The heights of a basin's rim and of its water under it; None for a pond the ground has already."""
    e, n, h, c = points
    # the points on the outline's band, not on a solid standing in the basin
    band = shapely.difference(shapely.buffer(poly.exterior, 0.3), shapely.union_all([shapely.buffer(q, 0.3) for q in standing]))
    raised = shapely.contains_xy(band, e, n) & (c == OBJECT) & (h > base + 0.2) & (h < base + 2.5)
    metres = np.unique(shapely.line_locate_point(poly.exterior, shapely.points(e[raised], n[raised])).astype(int))
    if shapely.intersection(poly, covered).area > poly.area / 2 and len(metres) < ROUND * poly.length:
        counts['in the ground'] += 1
        return None
    rim = h[raised]
    # what is above the ground's slope on the rim itself: the scan takes some troughs for the ground
    edge = shapely.intersection(band, poly)
    on = shapely.contains_xy(edge, e, n) & ((c == GROUND) | (c == OBJECT)) & (h < base + 2.5)
    up = h[on] - slope(np.c_[e, n][on]) > 0.2
    # a bush over a flat basin is on one side of it. (In many a basin the laser sees the floor, and some of the survey's
    # outlines are the step round it, so flat points alone don't make a rim low)
    sides = np.unique(np.c_[e > poly.centroid.x, n > poly.centroid.y][raised], axis=0)
    if len(sides) == 1 and np.count_nonzero(~up) > 2 * len(rim):
        rim = rim[:0]
    elif len(rim) < 3 and np.count_nonzero(up) >= max(3, len(up) / 4):
        rim = h[on][up]
    drinkable = rim < base + HIGHEST_RIM
    if len(rim) / 4 <= np.count_nonzero(drinkable) < len(rim) / 2:    # with fewer, it is a wall
        rim = rim[drinkable]
    flat = h[on][~up]
    if len(rim) >= 3:   # on a slope not under its upper end
        return float(max(np.median(rim), flat.max(initial=0) + LOW)), WATER_DOWN
    if len(up) >= max(3, LOW_POINTS * edge.area):    # the laser saw it, hardly above the ground
        counts['rim low'] += 1
        return float(flat.max()) + LOW, LOW / 2
    counts['rim guessed'] += 1
    return base + GUESS['rim'], WATER_DOWN


def fountain_parts(shapes, points, ground_below, covered, counts):
    """The parts to draw, as (surfaces, roof colour) in the order of the shapes: for a basin its
    rim (sides and top) and its water, for a solid its sides and top. `ground_below(point)`: the ground's height
    from further round, for a fountain whose own the laser didn't see; `covered`: the water the ground has already."""
    e, n, h, c = points
    drawn = []
    for shape in shapes:
        poly = shape.outline
        at = shapely.contains_xy(shapely.buffer(poly, REACH), e, n) & (c == GROUND) & ~shapely.contains_xy(poly, e, n)
        ground = h[at]
        if not len(ground):
            below = ground_below(poly.centroid)
            if below is None:
                counts['no ground'] += 1
                continue
            ground = np.array([below])
        base, slope = float(np.median(ground)), plane(np.c_[e, n, h][at], np.median(ground))
        if not shape.solid and is_tower(poly, points, base):
            shape = replace(shape, solid=True)
        if shape.solid:
            counts['columns'] += 1
            top, water_down = solid_top(shape, points, base, slope, counts), 0
        else:
            standing = [s.outline for s in shapes if s.solid and poly.contains(s.outline.centroid)]
            heights = rim_top(poly, standing, points, base, slope, covered, counts)
            if heights is None:
                continue
            counts['basins'] += 1
            top, water_down = heights
        drawn.append((shape, ground.min() - BELOW, top, top - water_down))
    parts = []
    for shape, bottom, top, level in drawn:
        poly, colour = shape.outline, COLOURS[shape.material]
        waters = [] if shape.solid else shape.waters or [shapely.buffer(poly, -RIM, join_style='mitre')]
        # what stands in the basin (a column, a smaller basin) has a hole in the water, unless the water is over it
        within = [s.outline for s, _, height, _ in drawn
                  if height > level and s.outline.area < poly.area and poly.contains(s.outline.centroid)]
        waters = [largest(shapely.difference(w, shapely.union_all(within)) if within else w) for w in waters]
        waters = [w for w in waters if w.area >= 0.05]
        sides = prism(poly.exterior.coords, bottom, top)
        for water in waters:
            sides += prism(water.exterior.coords, level, top, inward=True)
        parts.append((sides + lid(shapely.difference(poly, shapely.union_all(waters)) if waters else poly, top), colour))
        parts += [(lid(water, level), WATER) for water in waters]
    return parts


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    _, chosen, whole = squares_asked(parser)
    folder = TILES / 'fountains'
    folder.mkdir(parents=True, exist_ok=True)
    done, total = {}, {}
    mapped, points = osmfountains.read(osm.only('fountains', *osmfountains.FILTER))
    for square in sorted(chosen):
        name = '{}-{}'.format(*square)
        old = folder / f'{name}.bin'
        surveyed = outlines(square)
        near = [p for east in (-1, 0, 1) for north in (-1, 0, 1) for p in outlines((square[0] + east, square[1] + north))]
        counts = dict.fromkeys(COUNTS, 0)
        groups = [survey_shapes(surveyed, counts)] if surveyed else []
        groups += osmfountains.fountains(square, near, mapped)
        groups += [[post] for post in osmfountains.posts(square, near, mapped, points)]
        polys = [s.outline for g in groups for s in g]
        if not polys:
            old.unlink(missing_ok=True)
            done[name] = None
            continue
        item, _ = scan_item(square)
        scanned = scan_points(square, polys)
        covered = osmfountains.cover(shapely.union_all(polys).bounds, WATER_COVER)
        parts = [p for g in groups for p in fountain_parts(g, scanned, lambda at: ground_near(square, at), covered, counts)]
        data = pack([(0, surfaces, colour) for surfaces, colour in parts if surfaces], (square[0] * 1000, square[1] * 1000))
        old.write_bytes(data)
        sources = {'single objects': 'source/survey'} if surveyed else {}
        if len(groups) > bool(surveyed):
            sources['OpenStreetMap'] = osm.FILE.name
        done[name] = {**{k: v for k, v in counts.items() if v}, 'bytes': len(data),
                      'sha256': hashlib.sha256(data).hexdigest(),
                      'sources': {**sources, 'swissSURFACE3D': item}}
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
