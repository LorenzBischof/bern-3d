"""The shelters (Unterstände) of the City of Bern's 3D city model, for squares of 1 km on the LV95
grid, into tiles/shelters/: one file a square, in the buildings' format (pack.py), each
shelter with EGID 0, its roof coloured from SWISSIMAGE as a building's.

    nix develop -c python3 source/bernshelters.py

Read from the city's I3S scene layer as source/bernstructures.py reads the bridges. The layer has
the roofs only, mostly as closed slabs some 20 cm thick at their height above the ground, as
swissBUILDINGS3D has the shelters it knows: what holds them up is not in the data. About half of
them swissBUILDINGS3D has already, often 0.5 m higher or lower or a metre aside, and not as one
kind of object (as Flugdach, Offenes Gebaeude, Gebaeude Einzelhaus, each of which holds other
things too), so the script runs after source/swissbuildings.py and leaves out a shelter whose roof
lies on a building's upward faces (ALREADY, within NEAR). Of the rest each triangle is kept once
(one shelter has its triangles up to 153 times), a closed slab wound inside out is turned, and an
open one is drawn from both sides. Squares without a shelter have no file."""
import hashlib, math, sys
from collections import Counter, defaultdict

import numpy as np
from scipy.spatial import cKDTree

from bernstructures import structures
from pack import pack, unpack
from swissbuildings import PHOTO, PHOTO_SIZE, roof_colour
from swissdata import MADE, TILES, fetch, read_png, write_index

LAYER = 'https://gisapp.bern.ch/server/rest/services/Hosted/StadtBern_Unterstaende_2023/SceneServer/layers/0'
SOURCES = {
    '3D-Stadtmodell der Stadt Bern, Unterstände': {
        'url': 'https://map.bern.ch/geoportal/#/produkt/3D_Stadtmodell',
        'licence': 'Geodaten Stadt Bern: Freie Nutzung. Quellenangabe ist Pflicht (free use, the source must be named)'},
    'SWISSIMAGE (roof colours)': {
        'url': 'https://www.swisstopo.admin.ch/en/orthoimage-swissimage-10',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}
UP = 0.5        # a face is the roof's when its normal is within 60° of straight up
NEAR = 1.2      # m: a point of a roof this close to a building's upward face is on it
ALREADY = 0.5   # the share of a roof's points on a building's surface for swissBUILDINGS3D to have it
STEP = 0.5      # m between the points tried on a roof and on the buildings' faces


def clean(triangles):
    """The shelter's triangles each once, those no more than a line at a mm dropped, wound
    outwards if they close up, else each also the other way round."""
    seen, tris = set(), []
    for tri in triangles:
        k = [tuple(round(c * 1000) for c in p) for p in tri]
        if len(set(k)) < 3:
            continue
        i = k.index(min(k))
        key = tuple(k[i:] + k[:i])
        if key not in seen:
            seen.add(key)
            tris.append(tri)
    edges = Counter()
    for tri in tris:
        k = [tuple(round(c * 1000) for c in p) for p in tri]
        edges.update(frozenset((k[i], k[(i + 1) % 3])) for i in range(3))
    if all(n % 2 == 0 for n in edges.values()):
        a = np.array(tris)
        a = a - a.reshape(-1, 3).mean(0)
        if np.einsum('ij,ij->i', a[:, 0], np.cross(a[:, 1], a[:, 2])).sum() < 0:
            tris = [(p, r, q) for p, q, r in tris]
        return tris, True
    return tris + [(p, r, q) for p, q, r in tris], False


def normal_z(tri):
    (ax, ay, az), (bx, by, bz), (cx, cy, cz) = tri
    u, v = (bx - ax, by - ay, bz - az), (cx - ax, cy - ay, cz - az)
    n = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
    length = math.hypot(*n)
    return n[2] / length if length else 0


def points(tris):
    """Points on the triangles, some STEP apart, as (east, north, height) rows."""
    out = []
    for a, b, c in map(np.array, tris):
        m = max(2, int(max(np.linalg.norm(b - a), np.linalg.norm(c - a)) / STEP) + 1)
        for i in range(m):
            for j in range(m - i):
                u, v = (i + 1 / 3) / m, (j + 1 / 3) / m
                out.append(a + u * (b - a) + v * (c - a))
    return np.array(out)


def building_triangles(name):
    """The triangles of swissBUILDINGS3D's buildings in the square, as an array (n, 3, 3) in m."""
    path = MADE / 'buildings' / f'{name}.bin'
    if not path.exists():
        return np.zeros((0, 3, 3))
    return np.concatenate([np.zeros((0, 3, 3)), *(triangles for _, triangles, _ in unpack(path))])


def on_buildings(pts, tris):
    """The share of the points that have an upward face of a building within NEAR: swissBUILDINGS3D
    has many of the shelters some 0.5 m higher or lower, or shifted by a metre or so."""
    lo, hi = pts.min(0) - NEAR, pts.max(0) + NEAR
    near = tris[(tris[:, :, 0].max(1) >= lo[0]) & (tris[:, :, 0].min(1) <= hi[0])
                & (tris[:, :, 1].max(1) >= lo[1]) & (tris[:, :, 1].min(1) <= hi[1])]
    up = [tri for tri in near if normal_z(tri) > UP]
    if not up or not len(pts):
        return 0
    found = cKDTree(points(up)).query(pts, distance_upper_bound=NEAR)[0]
    return np.isfinite(found).mean()


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    if not (MADE / 'buildings').is_dir():
        sys.exit('no tiles/made/buildings: run source/swissbuildings.py first, the shelters it has are left out')
    version, found = structures(LAYER, 'bern-unterstaende')
    squares, known, opened = defaultdict(list), 0, 0
    buildings = {}
    for fid, triangles in sorted(found.items()):
        tris, closed = clean(triangles)
        if not tris:
            continue
        pts = np.array([p for tri in tris for p in tri])
        # in the square of the middle of its box, as the build puts it in a leaf
        middle = (pts.min(0) + pts.max(0)) / 2
        square = (math.floor(middle[0] / 1000), math.floor(middle[1] / 1000))
        roof = [tri for tri in tris if normal_z(tri) > UP]
        # a building is filed in the square of its middle too, so one that reaches here can be in the next
        if square not in buildings:
            buildings[square] = np.concatenate([building_triangles(f'{square[0] + i}-{square[1] + j}')
                                                for i in (-1, 0, 1) for j in (-1, 0, 1)])
        if roof and on_buildings(points(roof), buildings[square]) >= ALREADY:
            known += 1
            continue
        opened += not closed
        surfaces = [('RoofSurface' if normal_z(tri) > UP else 'WallSurface', list(tri)) for tri in tris]
        squares[square].append((fid, surfaces))
    print(f'{sum(map(len, squares.values()))} shelters taken, {known} left out as swissBUILDINGS3D has them, '
          f'{opened} of them open (drawn from both sides)', file=sys.stderr)
    folder = TILES / 'shelters'
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob('*.bin'):
        old.unlink()
    tiles = {}
    for (e, n), items in sorted(squares.items()):
        name = f'{e}-{n}'
        box = (e * 1000, n * 1000, e * 1000 + 1000, n * 1000 + 1000)
        photo = read_png(fetch(PHOTO.format(*box, size=PHOTO_SIZE), f'photo-{name}-{PHOTO_SIZE}.png'))
        # by the layer's id for each, so that the order is fixed
        data = pack([(0, s, roof_colour(s, photo, box)) for _, s in items], box[:2])
        (folder / f'{name}.bin').write_bytes(data)
        triangles = sum(len(s) for _, s in items)
        tiles[name] = {'shelters': len(items), 'triangles': triangles, 'bytes': len(data),
                       'sha256': hashlib.sha256(data).hexdigest(),
                       'sources': {'3D-Stadtmodell der Stadt Bern, Unterstände': f'{LAYER}, version {version}',
                                   'SWISSIMAGE (roof colours)': 'WMS of geo.admin.ch, the current image'}}
        print(f'{name}: {len(items)} shelters, {triangles} triangles, {len(data) // 1024} KB', file=sys.stderr)
    write_index('shelters', tiles, {'sources': SOURCES}, replace=True)


if __name__ == '__main__':
    main()
