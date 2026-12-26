"""The trees of the city of Bern's tree register, for squares of 1 km on the LV95 grid, into
tiles/trees/: one file a square, each tree with its place, the ground under it, its height and the
radius of its crown, and the kind of tree to draw (KINDS).

    nix develop -c python3 source/swisstrees.py --bfs 351
    nix develop -c python3 source/swisstrees.py 2600-1200 2601-1201

As swissbuildings.py: the first builds every square that touches the municipality with that BFS
number (351 is Bern) and removes the others, the second the squares from the first to the second
and leaves the others. Squares without a tree have no file.

The register (Baumkataster) has the trees the city looks after, in streets, parks and its own
grounds, with genus and species; not the forests' trees nor those in private gardens. Its
positions are "from the aerial photo or a plan" for most trees, to a metre or two.

The sizes are measured in swissSURFACE3D's point cloud (2023): its vegetation (class 3) as the
highest point in each cell of CELL m, less the ground (swissALTI3D, 2 m, as the ground's tiles), is
the height of what grows there. A tree's height is the highest of that within REACH of its place;
its crown's radius the median, over 16 directions, of how far that stays above CROWN_SHARE of the
height, across gaps up to GAP (the scan was flown with the leaves off: a point every few dm), at most MAX_CROWN and no further than SPACING times the way to the next tree of the
register. Where the scan has less than YOUNG m there (a young tree, one felled since, or one under
a roof), it gets GUESS's sizes; the script counts those. The vegetation of each sheet of the scan is
kept in ~/.cache/bern-3d/downloads (the download is kept too: other layers read it).

Each square's file: per tree, as little-endian 16 bytes
  uint16 east, north   decimetres from the square's south-west corner
  float32 ground       m above the sea, the ground at the trunk
  uint16 height        cm, from the ground to the crown's top
  uint16 crown         cm, the crown's radius
  uint8 kind           index into KINDS
  uint8 variant        0-255, the same for a tree at each build (from its number in the register)
  2 bytes spare
"""
import argparse, hashlib, os, re, sys, xml.etree.ElementTree as ET
from concurrent.futures import ProcessPoolExecutor, as_completed

import numpy as np
from scipy.spatial import cKDTree

from scan import las_points, scan_item
from swissdata import CACHE, TILES, Grid, alti_items, fetch, squares_asked, write_index

REGISTER = ('https://map.bern.ch/arcgis/services/Geoportal/Baumkataster/MapServer/WFSServer?SERVICE=WFS'
            '&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=Geoportal_Baumkataster:Baumkataster')
CELL = 0.5           # m, the vegetation's grid
VEGETATION = 3       # the scan's class for what grows
MARGIN = 20          # m of scan read round a square, for the crowns at its edge
REACH = 2.0          # m round a tree's place where its top is looked for (the place is to a metre or two)
CROWN_SHARE = 0.4    # the crown reaches as far as the vegetation is at least this share of the height
GAP = 2.0            # m, a gap in the crown's points no wider than this is within the crown
MAX_CROWN = 12.0     # m, the widest crown's radius
SPACING = 0.75       # a crown reaches at most this share of the way to the next tree
YOUNG = 2.5          # m: below this the scan doesn't see the tree
GUESS = (5.0, 1.5)   # m, height and crown's radius where the scan doesn't see the tree (guess)
# The kinds of tree drawn (viewer/trees.js has a model of each), by the register's genus; a genus
# not listed by its type (Laubbaum, Nadelbaum, Obstbaum): most broadleaf trees are 'broad' that way.
KINDS = ['broad', 'oak', 'slender', 'small', 'spruce', 'pine']
GENUS = {
    'oak': 'Quercus Aesculus Platanus Castanea Juglans Fagus Carya Pterocarya Gymnocladus Catalpa Paulownia',
    'slender': 'Betula Populus Salix Alnus Sorbus',
    'small': 'Malus Pyrus Prunus Cydonya Mirabelle Reineclaude Crataegus Amelanchier Corylus Cornus Magnolia '
             'Cercis Parrotia Ilex Sambucus Elaeagnus Mespilus Laburnum Buxus Rhus Chitalpa x',
    'spruce': 'Picea Abies Taxus Tsuga Chamaecyparis Pseudotsuga Thuja Xanthocyparis Cryptomeria Sequoiadendron '
              'Sequoia Calocedrus Thujopsis Sciadopitys Juniperus Metasequoia Taxodium',
    'pine': 'Pinus Larix Cedrus Pseudolarix',
    'broad': 'Ginkgo',
}
BY_GENUS = {g: k for k, names in GENUS.items() for g in names.split()}
BY_TYPE = {'Laubbaum': 'broad', 'Nadelbaum': 'spruce', 'Obstbaum': 'small'}
# a tree in the file, as above
RECORD = np.dtype([('e', '<u2'), ('n', '<u2'), ('ground', '<f4'), ('height', '<u2'), ('crown', '<u2'),
                   ('kind', 'u1'), ('variant', 'u1'), ('spare', '<u2')])
SOURCES = {
    'Baumkataster der Stadt Bern': {
        'url': 'https://opendata.swiss/en/dataset/baumkataster1',
        'licence': 'Open use (opendata.swiss terms_open), source: Geodaten Stadt Bern. '
                   'https://opendata.swiss/terms-of-use#terms_open'},
    'swissSURFACE3D': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'swissALTI3D': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swissalti3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}


def register():
    """Every tree of the register: (east, north, kind, variant) arrays and the genera not in GENUS."""
    kept = fetch(REGISTER, 'trees-register-bern.xml')
    try:
        found = list(ET.parse(kept).getroot().iter())
    except ET.ParseError:   # an error page
        found = []
    e, n, kind, variant, unknown, places = [], [], [], [], {}, set()
    for f in found:
        if not f.tag.endswith('}Baumkataster'):
            continue
        d = {c.tag.split('}')[1]: c.text for c in f}
        place = float(d['HKOORD']), float(d['VKOORD'])
        # some trees are in it twice at the same place (to the decimetre, as in the files): the first
        if (dm := tuple(round(10 * v) for v in place)) in places:
            continue
        places.add(dm)
        genus = re.split(r'[ ,-]+', (d.get('GATTUNG_BESCHRIEB') or '').strip())
        k = BY_GENUS.get(genus[0] if genus else '')
        if k is None:
            k = BY_TYPE.get(d.get('TYP_BESCHRIEB'), 'broad')
            if genus[0] and d.get('TYP_BESCHRIEB') != 'Laubbaum':   # a broadleaf tree is 'broad' unless listed
                unknown[genus[0]] = unknown.get(genus[0], 0) + 1
        e.append(place[0])
        n.append(place[1])
        kind.append(KINDS.index(k))
        variant.append(hashlib.md5((d.get('NUMMER') or d['OBJECTID']).encode()).digest()[0])
    if not e:
        kept.unlink()
        sys.exit('the tree register gave no trees: try again later')
    return np.array(e), np.array(n), np.array(kind, np.uint8), np.array(variant, np.uint8), unknown


def vegetation(sheet):
    """The highest vegetation point in each CELL of the scan's sheet (east, north in km), as a
    float32 grid from its south-west corner, rows northwards; NaN where there is none."""
    item, url = scan_item(sheet)
    kept = CACHE / f'{item}-class{VEGETATION}-max-{int(CELL * 100)}cm.npy'
    if not kept.exists():
        size = int(1000 / CELL)
        grid = np.full(size * size, -np.inf, np.float32)
        x0, y0 = sheet[0] * 1000, sheet[1] * 1000
        for e, n, h, c in las_points(fetch(url, f'{item}.las.zip')):
            v = (c == VEGETATION) & (e >= x0) & (e <= x0 + 1000) & (n >= y0) & (n <= y0 + 1000)
            i = np.clip(((e[v] - x0) / CELL).astype(int), 0, size - 1)
            j = np.clip(((n[v] - y0) / CELL).astype(int), 0, size - 1)
            np.maximum.at(grid, j * size + i, h[v].astype(np.float32))
        grid[np.isinf(grid)] = np.nan
        tmp = kept.with_suffix(f'.{os.getpid()}.npy')
        np.save(tmp, grid.reshape(size, size))
        tmp.rename(kept)
    return np.load(kept)


def heights(square, items):
    """The vegetation's height above the ground in each CELL of the square and MARGIN round it (NaN
    where the scan has no vegetation point), rows northwards from its south-west corner, and the
    ground (swissALTI3D) as a Grid."""
    x0, y0 = square[0] * 1000, square[1] * 1000
    # the vegetation's heights round the square, from the sheets it meets
    size, pad = int(1000 / CELL), int(MARGIN / CELL)
    canopy = np.full((size + 2 * pad, size + 2 * pad), np.nan, np.float32)
    for dj in (-1, 0, 1):
        for di in (-1, 0, 1):
            g = vegetation((square[0] + di, square[1] + dj))
            r0, c0 = pad + dj * size, pad + di * size
            rs, cs = slice(max(r0, 0), min(r0 + size, canopy.shape[0])), slice(max(c0, 0), min(c0 + size, canopy.shape[1]))
            canopy[rs, cs] = g[rs.start - r0:rs.stop - r0, cs.start - c0:cs.stop - c0]
    # less the ground, at the cells' middles
    reach = (x0 - MARGIN - 4, y0 - MARGIN - 4, x0 + 1000 + MARGIN + 4, y0 + 1000 + MARGIN + 4)
    tiles = sorted({f'{a}-{b}' for a in range(int(reach[0] // 1000), int(reach[2] // 1000) + 1)
                    for b in range(int(reach[1] // 1000), int(reach[3] // 1000) + 1)} & set(items))
    alti = Grid([fetch(items[t][1], f'{items[t][0]}.xyz.zip') for t in tiles], reach, 2)
    cx = x0 - MARGIN + (np.arange(canopy.shape[1]) + 0.5) * CELL
    cy = y0 - MARGIN + (np.arange(canopy.shape[0]) + 0.5) * CELL
    gx, gy = np.meshgrid(cx, cy)
    ground = alti.at_many(np.stack([gx.ravel(), gy.ravel()], 1)).reshape(canopy.shape)
    return canopy - ground, alti


def build_square(square, trees, items):
    """The square's file and what to know about it, or None without a tree."""
    e, n, kind, variant = trees
    x0, y0 = square[0] * 1000, square[1] * 1000
    inside = (e >= x0) & (e < x0 + 1000) & (n >= y0) & (n < y0 + 1000)
    if not inside.any():
        return None, {}
    above, alti = heights(square, items)
    above = np.nan_to_num(above, nan=0.0)

    # the register's trees round the square, for the spacing
    near = (e >= x0 - MARGIN) & (e < x0 + 1000 + MARGIN) & (n >= y0 - MARGIN) & (n < y0 + 1000 + MARGIN)
    pts = np.stack([e[near], n[near]], 1)
    nearest = cKDTree(pts).query(np.stack([e[inside], n[inside]], 1), k=2)[0][:, 1] if len(pts) > 1 else np.full(inside.sum(), np.inf)

    rows, guessed = [], 0
    angles = np.linspace(0, 2 * np.pi, 16, endpoint=False)
    steps = np.arange(CELL, MAX_CROWN + CELL / 2, CELL)
    ring = np.stack([np.cos(angles)[:, None] * steps, np.sin(angles)[:, None] * steps], -1)   # (16, steps, 2)
    disc = np.mgrid[-int(REACH / CELL):int(REACH / CELL) + 1, -int(REACH / CELL):int(REACH / CELL) + 1].reshape(2, -1).T
    disc = disc[np.hypot(*disc.T) * CELL <= REACH]
    look = lambda x, y: above[np.clip(((y - y0 + MARGIN) / CELL).astype(int), 0, above.shape[0] - 1),
                              np.clip(((x - x0 + MARGIN) / CELL).astype(int), 0, above.shape[1] - 1)]
    for te, tn, tk, tv, nn in zip(e[inside], n[inside], kind[inside], variant[inside], nearest):
        ci, cj = int((te - x0 + MARGIN) / CELL), int((tn - y0 + MARGIN) / CELL)
        tops = above[np.clip(cj + disc[:, 1], 0, above.shape[0] - 1), np.clip(ci + disc[:, 0], 0, above.shape[1] - 1)]
        top = int(np.argmax(tops))
        height = float(tops[top])
        g = float(alti.at(te, tn))
        if height < YOUNG:
            height, crown = GUESS
            guessed += 1
        else:
            # from the highest point, which may stand a metre or two off the register's place
            px, py = te + disc[top, 0] * CELL, tn + disc[top, 1] * CELL
            h = look(px + ring[..., 0], py + ring[..., 1])                     # (16, steps)
            # out along each direction to the last point of the crown before a gap wider than GAP:
            # the scan has gaps inside a crown too (leaves off, a point every few dm)
            high = h >= CROWN_SHARE * height
            last = np.zeros(16)
            for k, step in enumerate(steps):
                last = np.where(high[:, k] & (step - last <= GAP + CELL), step, last)
            crown = float(np.median(last))
            crown = max(min(crown, MAX_CROWN, SPACING * nn), 1.0)
        rows.append((round((te - x0) * 10), round((tn - y0) * 10), g, round(height * 100), round(crown * 100), tk,
                     tv, 0))
    data = np.array(rows, RECORD).tobytes()
    return data, {'trees': len(rows), 'guessed': guessed}


def write_square(square, trees, items):
    name = '{}-{}'.format(*square)
    path = TILES / 'trees' / f'{name}.bin'
    data, counts = build_square(square, trees, items)
    if data is None:
        path.unlink(missing_ok=True)
        return name, None
    path.write_bytes(data)
    return name, {**counts, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--jobs', type=int, default=os.cpu_count())
    args, chosen, whole = squares_asked(parser)
    *trees, unknown = register()
    if unknown:
        print(f'genera not in GENUS, drawn by their type: {unknown}', file=sys.stderr)
    box = (min(e for e, _ in chosen) * 1000 - MARGIN - 10, min(n for _, n in chosen) * 1000 - MARGIN - 10,
           (max(e for e, _ in chosen) + 1) * 1000 + MARGIN + 10, (max(n for _, n in chosen) + 1) * 1000 + MARGIN + 10)
    items = alti_items(box)
    (TILES / 'trees').mkdir(parents=True, exist_ok=True)
    if whole:
        for old in (TILES / 'trees').glob('*.bin'):
            if tuple(map(int, old.stem.split('-'))) not in chosen:
                old.unlink()
    done, total = {}, {}
    with ProcessPoolExecutor(args.jobs) as pool:
        pending = [pool.submit(write_square, square, trees, items) for square in sorted(chosen)]
        for job in as_completed(pending):
            name, entry = job.result()
            done[name] = entry
            if entry is None:
                continue
            for k in ('trees', 'guessed'):
                total[k] = total.get(k, 0) + entry[k]
            print(f'{name}: {entry["trees"]} trees, {entry["guessed"]} guessed', file=sys.stderr)
    print(f'all: {total}', file=sys.stderr)
    write_index('trees', done, {'sources': SOURCES, 'kinds': KINDS}, replace=whole)


if __name__ == '__main__':
    main()
