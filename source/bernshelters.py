"""The shelters (Unterstände) of the City of Bern's 3D city model, for squares of 1 km on the LV95
grid, into tiles/shelters/: one file a square, in the buildings' format (pack.py), each
shelter with EGID 0, its roof coloured from SWISSIMAGE as a building's.

    nix develop -c python3 source/bernshelters.py

Read from the city's I3S scene layer as source/bernstructures.py reads the bridges. The layer has
the roofs only, mostly as closed slabs some 20 cm thick at their height above the ground: what holds
them up is not in the data. Each triangle is kept once (one shelter has its triangles up to 153
times), a closed slab wound inside out is turned, and an open one is drawn from both sides. Squares
without a shelter have no file."""
import hashlib, math, sys
from collections import Counter, defaultdict

import numpy as np

from bernstructures import structures
from pack import pack
from swissbuildings import PHOTO, PHOTO_SIZE, roof_colour
from swissdata import TILES, fetch, read_png, write_index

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


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    version, found = structures(LAYER, 'bern-unterstaende')
    squares, opened = defaultdict(list), 0
    for fid, triangles in sorted(found.items()):
        tris, closed = clean(triangles)
        if not tris:
            continue
        pts = np.array([p for tri in tris for p in tri])
        # in the square of the middle of its box, as the build puts it in a leaf
        middle = (pts.min(0) + pts.max(0)) / 2
        square = (math.floor(middle[0] / 1000), math.floor(middle[1] / 1000))
        opened += not closed
        surfaces = [('RoofSurface' if normal_z(tri) > UP else 'WallSurface', list(tri)) for tri in tris]
        squares[square].append((fid, surfaces))
    print(f'{sum(map(len, squares.values()))} shelters, {opened} of them open (drawn from both sides)', file=sys.stderr)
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
