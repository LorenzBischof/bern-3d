"""The bridges and other engineering structures (Kunstbauten) of the City of Bern's 3D city model,
for squares of 1 km on the LV95 grid, into tiles/made/structures/: one file a square, in the
buildings' format (pack.py), each structure with EGID 0 and no roof colour: the build
gives the deck the streets' colour.

    nix develop -c python3 source/bernstructures.py

The city publishes the model for download in its geoportal (DWG, IFC, Esri GDB, by area) and
streams the same layers as I3S scene layers for its 3D viewer; this reads the layer `Kunstbauten`
from there, the full detail of each structure (the leaves of its tree). Squares without a structure
have no file. Downloads are kept in ~/.cache/bern-3d/downloads, by the layer's version, so
that a new edition of the layer is downloaded anew.

The city's model leaves some bridges out, or parts of them: the motorway's, footbridges, the
Tiefenau bridge's span over the land at its south end. swissSURFACE3D's laser scan classes the
points on a bridge as such (scan.py's scan_ground, for the squares of tiles/made/ground), and
where it has them but the city's model has no structure, a deck is made from them (scan_decks):
its top the scan's, its sides and underside DECK_DEPTH (a small one's SMALL_DEPTH) under it, as the scan can't see them."""
import gzip, hashlib, json, math, struct, sys, urllib.request
from collections import defaultdict

import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from pack import pack
from city_ground import Ground
from scan import BRIDGE, STEP, scan_ground
import funicular_stop
import transit_network
from swissdata import MADE, AGENT, fetch, read_index, write_index

LAYER = 'https://gisapp.bern.ch/server/rest/services/Hosted/StadtBern_Kunstbauten/SceneServer/layers/0'
DECK_AREA = 20    # m²: the least of a deck made from the scan
DECK_WIDTH = 2    # m: nor narrower (the scan's bridge points on a railing beside the city's deck)
DECK_DEPTH = 1.0  # m from a deck's top to its underside (a guess: the scan sees only the top)
SMALL_DEPTH = 0.3   # m, a small one's (a footbridge, a path over a track), of up to SMALL_AREA m² (a guess)
SMALL_AREA = 100
CAR_SIDE = 1.6    # m from the middle of a funicular's track, half a car and room beside it
CAR_ROOM = 3.95   # m over the ground there that its cars need (3.3 m on their rails) with a small deck's depth
DECK_EDGE = 2     # m: the most between the corners of its outline, whose heights its top takes
DECK_SMOOTH = 1.5 # m: its top at a point is the mean of the scan's cells this near
DECK_STEP = 0.5   # m: neighbouring cells further apart in height are on different decks (one over
                  # or beside the other, or a deck and its railing)
DECK_HIDDEN = 8   # m: a deck goes on under a higher one across a gap up to twice this
DECK_CLEAR = 2    # m: what is this far over a deck is higher, and hides it from the scan
SOURCES = {
    '3D-Stadtmodell der Stadt Bern, Kunstbauten': {
        'url': 'https://map.bern.ch/geoportal/#/produkt/3D_Stadtmodell',
        'licence': 'Geodaten Stadt Bern: Freie Nutzung. Quellenangabe ist Pflicht (free use, the source must be named)'},
    'swissSURFACE3D': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}


def get(url, name):
    """A file of the layer, unpacked: the server sends I3S's resources gzipped."""
    data = fetch(url, name).read_bytes()
    return gzip.decompress(data) if data[:2] == b'\x1f\x8b' else data


def structures(layer=LAYER, cached='bern-kunstbauten'):
    """The layer's version and {feature id: [triangle, ...]} with each triangle three (east,
    north, height) in m, LV95 and LN02 as swissBUILDINGS3D. Downloads are cached under the name
    `cached`, by the layer's version."""
    with urllib.request.urlopen(urllib.request.Request(f'{layer}?f=json', headers={'User-Agent': AGENT}), timeout=60) as r:
        info = json.load(r)
    if info['spatialReference'].get('latestWkid') != 2056 or info['spatialReference'].get('latestVcsWkid') != 5728:
        sys.exit(f'the layer is no longer in LV95 / LN02: {info["spatialReference"]}')
    buffer = info['geometryDefinitions'][0]['geometryBuffers'][0]
    if [k for k in buffer if k != 'offset'] != ['position', 'normal', 'uv0', 'color', 'featureId', 'faceRange']:
        sys.exit(f'the layer\'s geometry is laid out otherwise: {buffer}')
    version = info['version']
    nodes, page = [], 0
    while True:
        found = json.loads(get(f'{layer}/nodepages/{page}', f'{cached}-{version}-nodes-{page}.json'))['nodes']
        nodes += found
        if len(found) < info['nodePages']['nodesPerPage']:
            break
        page += 1
    out = defaultdict(list)
    for node in nodes:
        if node.get('children') or 'mesh' not in node:
            continue   # the coarser levels; the leaves have each structure in full
        r = node['mesh']['geometry']['resource']
        data = get(f'{layer}/nodes/{r}/geometries/0', f'{cached}-{version}-{r}.bin')
        vertices, features = struct.unpack_from('<II', data, 0)
        position = struct.unpack_from(f'<{3 * vertices}f', data, 8)
        at = 8 + (12 + 12 + 8 + 4) * vertices   # past position, normal, uv0 and colour
        ids = struct.unpack_from(f'<{features}Q', data, at)
        ranges = struct.unpack_from(f'<{2 * features}I', data, at + 8 * features)
        # the corners are offsets from the middle of the node's box, in the layer's frame
        ce, cn, ch = node['obb']['center']
        for k, fid in enumerate(ids):
            for t in range(ranges[2 * k], ranges[2 * k + 1] + 1):
                out[fid].append(tuple((ce + position[3 * v], cn + position[3 * v + 1], ch + position[3 * v + 2])
                                      for v in range(3 * t, 3 * t + 3)))
    print(f'{layer.split("/")[-4]} {version}: {len(out)} features, {sum(map(len, out.values()))} triangles', file=sys.stderr)
    return version, out


def surfaces(triangles):
    """The triangles as walls, those that are no more than a line at a mm dropped: the build
    decides what is the deck, after simplifying (build/build.mjs, `structurePieces`)."""
    return [('WallSurface', list(tri)) for tri in triangles
            if len({tuple(round(c * 1000) for c in p) for p in tri}) == 3]


def in_the_way(cells, heights):
    """Which of the scan's cells of bridges are in the way of a funicular's cars: beside its track (not one of
    its own bridges) and over it by less than its cars need. The scan has a footbridge's stairs and what else
    stands by a track as one with the bridge."""
    nodes, ways, *_ = transit_network.read()
    lines = [shapely.LineString([nodes[n] for n in nds]) for tags, nds in ways.values()
             if tags.get('railway') == 'funicular' and tags.get('gauge') == '1000' and 'bridge' not in tags]
    if not lines:
        return np.zeros(len(cells), bool)
    near = shapely.dwithin(shapely.union_all(lines), shapely.points(cells), CAR_SIDE)
    over = np.full(len(cells), np.nan)
    over[near] = heights[near] - Ground(MADE / 'ground').heights(cells[near])
    return near & (over > 1) & (over < CAR_ROOM) | funicular_stop.drawn_here(cells)


def scan_decks(city, sheets):
    """The decks of the bridges the scan sees in the sheets (E, N in km) where the city's
    structures (lists of triangles) aren't: for each its triangles and the scan's items it is from."""
    cells, heights, items = [], [], {}
    for sheet in sheets:
        item, z = scan_ground(sheet, BRIDGE)
        j, i = np.nonzero(np.isfinite(z))
        if len(i):
            items[sheet] = item
            cells.append(np.stack([sheet[0] * 1000 + (i + 0.5) * STEP, sheet[1] * 1000 + (j + 0.5) * STEP], 1))
            heights.append(z[j, i])
    if not cells:
        return []
    cells, heights = np.concatenate(cells), np.concatenate(heights)
    free = ~in_the_way(cells, heights)
    cells, heights = cells[free], heights[free]
    # the city's triangles that aren't walls, in plan, with their lowest and highest point
    tris = np.array([t for ts in city for t in ts])
    u, v = tris[:, 1, :2] - tris[:, 0, :2], tris[:, 2, :2] - tris[:, 0, :2]
    tris = tris[np.abs(u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0]) > 2e-6]
    plan, low, high = shapely.polygons(tris[..., :2]), tris[..., 2].min(1), tris[..., 2].max(1)
    middle, city = tris[..., :2].mean(1), shapely.STRtree(plan)
    # the cells of a deck: neighbours without a step between them
    a, b = cKDTree(cells).query_pairs(STEP * 1.01, output_type='ndarray').T
    a, b = (x[np.abs(heights[a] - heights[b]) < DECK_STEP] for x in (a, b))
    _, label = connected_components(coo_matrix((np.ones(len(a)), (a, b)), (len(cells),) * 2), directed=False)
    decks = []
    for group in np.split(np.argsort(label), np.cumsum(np.bincount(label))[:-1]):
        if len(group) * STEP ** 2 < DECK_AREA:
            continue
        # around it, by the height of the nearest of its cells: what is over it (higher decks'
        # cells, the city's bridges), and what the city has at its height
        own, top, tree = cells[group], heights[group], cKDTree(cells[group])
        lo, hi = own.min(0) - DECK_HIDDEN, own.max(0) + DECK_HIDDEN
        near = np.flatnonzero(((cells >= lo) & (cells <= hi)).all(1))
        over = near[heights[near] > top[tree.query(cells[near])[1]] + DECK_CLEAR]
        t = city.query(shapely.box(*lo, *hi))
        at = top[tree.query(middle[t])[1]]
        hidden = shapely.union_all([*shapely.box(*(cells[over] - STEP / 2).T, *(cells[over] + STEP / 2).T),
                                    *plan[t[low[t] > at + DECK_CLEAR]]])
        footprint = shapely.union_all(plan[t[(low[t] <= at + DECK_CLEAR) & (high[t] > at - DECK_CLEAR)]])
        decks += deck(own, tree, top, hidden, footprint)
    return [(faces, [items[s] for s in sheets_of(faces) if s in items]) for faces in decks]


def sheets_of(faces):
    """The sheets of 1 km (E, N in km) that faces' box touches."""
    corners = np.array([p[:2] for f in faces for p in f])
    (e0, n0), (e1, n1) = corners.min(0), corners.max(0)
    return [(e, n) for e in range(math.floor(e0 / 1000), math.floor(e1 / 1000) + 1)
            for n in range(math.floor(n0 / 1000), math.floor(n1 / 1000) + 1)]


def deck(cells, tree, heights, hidden, footprint):
    """The triangles of the decks from a deck's cells (centres, and a cKDTree of them) and their
    heights: the cells as one area, on under what is over it (`hidden`) where that hides it from the
    scan, its outline straightened (not the cells' steps), without what is too narrow or small, and
    without what the city has (`footprint`)."""
    area = shapely.union_all(shapely.box(*(cells - STEP / 2).T, *(cells + STEP / 2).T))
    closed = shapely.buffer(shapely.buffer(area, DECK_HIDDEN, join_style='mitre'), -DECK_HIDDEN, join_style='mitre')
    area = shapely.union(area, shapely.intersection(closed, hidden))
    area = shapely.difference(shapely.simplify(area, STEP), footprint)
    area = shapely.difference(shapely.buffer(shapely.buffer(area, -DECK_WIDTH / 2), DECK_WIDTH / 2), footprint)
    decks = []
    for poly in shapely.get_parts(area):
        if poly.area < DECK_AREA:
            continue
        poly = shapely.segmentize(shapely.Polygon(poly.exterior, [r for r in poly.interiors if shapely.Polygon(r).area >= DECK_AREA]), DECK_EDGE)
        # the top between the outline's corners (a constrained triangulation keeps it within the
        # outline and on the sides' edges), facing up
        top = shapely.orient_polygons(shapely.get_parts(shapely.constrained_delaunay_triangles(poly)))
        corners = {tuple(c) for t in top for c in shapely.get_coordinates(t)[:3]}
        near = tree.query_ball_point(list(corners), DECK_SMOOTH)
        height = {c: float(heights[k].mean() if k else heights[tree.query(c)[1]]) for c, k in zip(corners, near)}
        depth = SMALL_DEPTH if poly.area <= SMALL_AREA else DECK_DEPTH
        corner = lambda c, down=0: (float(c[0]), float(c[1]), height[tuple(c)] - down)
        faces = []
        for t in top:
            ring = [tuple(c) for c in shapely.get_coordinates(t)[:3]]
            faces += [tuple(corner(c) for c in ring), tuple(corner(c, depth) for c in ring[::-1])]
        # the sides, facing out (the outline counter-clockwise, holes clockwise)
        poly = shapely.orient_polygons(poly)
        for r in [poly.exterior, *poly.interiors]:
            ring = [tuple(c) for c in shapely.get_coordinates(r)]
            for p, q in zip(ring, ring[1:]):
                faces += [(corner(p, depth), corner(q, depth), corner(q)), (corner(p, depth), corner(q), corner(p))]
        decks.append(faces)
    return decks


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    version, found = structures()
    sheets = sorted(tuple(map(int, k.split('-'))) for k in read_index()['ground']['squares'])
    decks = scan_decks(found.values(), sheets)
    print(f'swissSURFACE3D: {len(decks)} decks the city\'s model doesn\'t have, {sum(len(d) for d, _ in decks)} triangles', file=sys.stderr)
    squares = defaultdict(list)
    for fid, triangles in sorted(found.items()) + [(('scan', used), d) for d, used in decks]:
        s = surfaces(triangles)
        if not s:
            continue
        pts = [p for _, tri in s for p in tri]
        # in the square of the middle of its box, as the build puts it in a leaf
        middle = [(min(p[k] for p in pts) + max(p[k] for p in pts)) / 2 for k in (0, 1)]
        squares[(math.floor(middle[0] / 1000), math.floor(middle[1] / 1000))].append((fid, s))
    folder = MADE / 'structures'
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob('*.bin'):
        old.unlink()
    tiles = {}
    for (e, n), items in sorted(squares.items()):
        name = f'{e}-{n}'
        # by the layer's id for each, so that the order is fixed
        data = pack([(0, s, None) for _, s in items], (e * 1000, n * 1000))
        (folder / f'{name}.bin').write_bytes(data)
        triangles = sum(len(s) for _, s in items)
        scanned = sorted({i for fid, _ in items if isinstance(fid, tuple) for i in fid[1]})
        sources = {}
        if any(not isinstance(fid, tuple) for fid, _ in items):
            sources['3D-Stadtmodell der Stadt Bern, Kunstbauten'] = f'{LAYER}, version {version}'
        if scanned:
            sources['swissSURFACE3D'] = scanned
        tiles[name] = {'structures': len(items), 'triangles': triangles, 'bytes': len(data),
                       'sha256': hashlib.sha256(data).hexdigest(), 'sources': sources}
        print(f'{name}: {len(items)} structures, {triangles} triangles, {len(data) // 1024} KB', file=sys.stderr)
    write_index('structures', tiles, {'sources': SOURCES}, replace=True)


if __name__ == '__main__':
    main()
