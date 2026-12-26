"""The trees that the tree register (swisstrees.py) doesn't have, in the forests and gardens, found
in swissSURFACE3D's point cloud, for squares of 1 km on the LV95 grid, into tiles/forest/ in the
same format as tiles/trees/.

    nix develop -c python3 source/swissforest.py --bfs 351
    nix develop -c python3 source/swissforest.py 2600-1200 2601-1201

Run after swisstrees.py: a tree found where the register has one is left out. `--bfs` and the range
work as in swisstrees.py.

The method is lidR's (locate_trees with lmf, then a crown segmentation as Silva et al. 2016):
- the canopy height model: the vegetation's height above the ground (swisstrees.heights, 0.5 m),
  the highest in each STEP m, the gaps of the scan closed (it was flown with the leaves off: a
  broadleaf crown has a point in only some of its cells) and smoothed over SMOOTH cells;
- a tree's top is a cell at least HMIN high that is the highest within a circle as wide as
  WINDOW(height), lidR's example of a window that grows with the tree (Popescu and Wynne 2004);
- each cell of the canopy belongs to the nearest top, if it is at least CROWN_SHARE of that top's
  height and within MAX_CROWN_FACTOR times that height of it; the crown's radius is that of a
  circle of the same area. The tree's height is the scan's highest point within STEP of its top.
Checked against the register's trees in five squares of the city centre: 60-81% of those the scan
sees (8 m or more) have a top found within 3 m, 2-3% two of them. In the forests nothing to check
against: some 160 tops a hectare, the trees of the upper storey (the scan doesn't see those below).

The kind: the share of broadleaf trees in BAFU's forest mix map (Waldmischungsgrad LFI, from
Sentinel-1 and -2, 10 m; it covers all stands of trees, not only the forests) at the tree, and the
scan's own shape: a conifer keeps its needles, so its crown has points round the top where a
broadleaf crown without its leaves has gaps (the share of cells with a point between 1.5 and 3.5 m
of the top, CONIFER_FILL; on the register's trees 56% of the conifers and 12% of the broadleaf trees
reach it, which makes the odds CONIFER_ODDS). Both are put together as odds, and a number drawn from
the tree's place decides. Where the map has nothing (gardens, single trees) the odds start from
GARDEN_BROAD, a guess. Which conifer and which broadleaf tree is a guess too, in the shares of
SPECIES (spruce and fir are most of the conifers of the Bernese Mittelland, beech of its broadleaf
trees, drawn as 'oak' as swisstrees.py does with Fagus).
"""
import argparse, hashlib, os, shutil, subprocess, sys, tempfile
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

from swissdata import CACHE, TILES, alti_items, squares_asked, write_index
from swisstrees import CELL, KINDS, MARGIN, MAX_CROWN, RECORD, SOURCES as TREE_SOURCES, heights

STEP = 1.0                # m, the canopy height model's cells
SMOOTH = 0.5              # cells, the canopy height model's Gaussian smoothing
HMIN = 5.0                # m, the lowest top that is a tree
WINDOW = lambda h: 0.07 * h + 3   # m, the window's width at a height (lidR's example)
CROWN_SHARE = 0.4         # a crown's cells are at least this share of its top's height (as swisstrees.py)
MAX_CROWN_FACTOR = 0.6    # and at most this share of its height from its top (Silva 2016's default)
REGISTER_REACH = 3.0      # m: a top this close to a register tree, or within its crown, is that tree
CONIFER_FILL = 0.9        # the share of cells round the top with a point from which it looks like a conifer
CONIFER_ODDS = (0.56 / 0.12, 0.44 / 0.88)   # how much that makes a conifer likelier, and not reaching it
GARDEN_BROAD = 0.75       # the share of broadleaf trees where the map has nothing (a guess)
SPECIES = {               # the kinds drawn, by their share (a guess)
    'conifer': {'spruce': 0.8, 'pine': 0.2},
    'forest': {'oak': 0.5, 'broad': 0.4, 'slender': 0.1},
    'garden': {'broad': 0.5, 'small': 0.3, 'slender': 0.2},
}
MIX = ('https://data.geo.admin.ch/ch.bafu.landesforstinventar-waldmischungsgrad/'
       'landesforstinventar-waldmischungsgrad/landesforstinventar-waldmischungsgrad_2056.tif')
SOURCES = {
    'swissSURFACE3D': TREE_SOURCES['swissSURFACE3D'],
    'swissALTI3D': TREE_SOURCES['swissALTI3D'],
    'Waldmischungsgrad LFI (BAFU)': {
        'url': 'https://opendata.swiss/en/dataset/waldmischungsgrad-lfi',
        'licence': 'Open use, must provide the source (opendata.swiss terms_by), source: BAFU. '
                   'https://opendata.swiss/terms-of-use#terms_by'},
}


def mix_map(box):
    """The share of broadleaf trees (0-100, -1 where there is none) in 10 m cells over the box (LV95
    m on whole 10 m), rows from the north, and the box's north-west corner; kept in the cache."""
    e0, n0, e1, n1 = box
    kept = CACHE / f'waldmischungsgrad-{e0}-{n0}-{e1}-{n1}.npy'
    if not kept.exists():
        if not shutil.which('gdal_translate'):
            sys.exit('gdal_translate is needed for the forest mix map: run in `nix develop`')
        with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
            tif, img = Path(tmp) / 'mix.tif', Path(tmp) / 'mix.img'
            # as GeoTIFF first: GDAL wrote no ENVI straight from the server (swissregion.py)
            subprocess.run(['gdal_translate', '-q', '--config', 'GDAL_DISABLE_READDIR_ON_OPEN', 'EMPTY_DIR', '-ot', 'Int16',
                            '-projwin', *map(str, (e0, n1, e1, n0)), '/vsicurl/' + MIX, str(tif)], check=True)
            subprocess.run(['gdal_translate', '-q', '-of', 'ENVI', str(tif), str(img)], check=True)
            z = np.fromfile(img, '<i2').reshape((n1 - n0) // 10, (e1 - e0) // 10)
        z = np.where((z < 0) | (z > 100), -1, z).astype(np.int8)
        np.save(kept, z)
    return np.load(kept), (e0, n1)


def register_trees(square):
    """The register's trees in and round the square (tiles/trees/, swisstrees.py): east, north,
    crown's radius."""
    e, n, r = [], [], []
    for dj in (-1, 0, 1):
        for di in (-1, 0, 1):
            path = TILES / 'trees' / f'{square[0] + di}-{square[1] + dj}.bin'
            if not path.exists():
                continue
            t = np.frombuffer(path.read_bytes(), RECORD)
            e.append((square[0] + di) * 1000 + t['e'] / 10)
            n.append((square[1] + dj) * 1000 + t['n'] / 10)
            r.append(t['crown'] / 100)
    return (np.concatenate(e), np.concatenate(n), np.concatenate(r)) if e else (np.zeros(0),) * 3


def disc(r):
    """A circle of radius r cells, as a footprint."""
    k = int(np.ceil(r))
    y, x = np.mgrid[-k:k + 1, -k:k + 1]
    return x * x + y * y <= r * r + 1e-6


def tops(chm):
    """lmf: the cells that are the highest within the window their height gives, and at least HMIN."""
    radius = WINDOW(chm) / 2 / STEP
    radii = np.arange(1, radius.max() + 0.5, 0.5)
    which = np.clip(np.searchsorted(radii, radius), 0, len(radii) - 1)
    found = np.zeros(chm.shape, bool)
    for k, r in enumerate(radii):
        here = (which == k) & (chm >= HMIN)
        if here.any():
            found |= here & (chm >= ndimage.maximum_filter(chm, footprint=disc(r), mode='nearest'))
    # a flat top of several cells: its middle
    labels, count = ndimage.label(found)
    j, i = np.array(ndimage.center_of_mass(found, labels, range(1, count + 1))).round().astype(int).T if count else ([], [])
    return np.asarray(i, int), np.asarray(j, int)


def pick(table, u):
    """The kind whose share in `table` u (0-1) falls in."""
    total = 0.0
    for name, share in table.items():
        total += share
        if u < total:
            return KINDS.index(name)
    return KINDS.index(name)


def draw(e, n, salt):
    """A number in 0-1 from a tree's place, the same at each build."""
    return int.from_bytes(hashlib.md5(f'{e:.1f} {n:.1f} {salt}'.encode()).digest()[:4], 'little') / 2 ** 32


def build_square(square, items, mix):
    x0, y0 = square[0] * 1000, square[1] * 1000
    above, alti = heights(square, items)
    raw = np.nan_to_num(above, nan=0.0).clip(0)
    # the canopy height model, STEP m from the square's corner less MARGIN
    k = int(STEP / CELL)
    h = raw[:raw.shape[0] // k * k, :raw.shape[1] // k * k]
    h = h.reshape(h.shape[0] // k, k, h.shape[1] // k, k).max((1, 3))
    chm = ndimage.gaussian_filter(ndimage.grey_closing(h, size=3), SMOOTH)
    i, j = tops(chm)
    te, tn = x0 - MARGIN + (i + 0.5) * STEP, y0 - MARGIN + (j + 0.5) * STEP
    if not len(te):
        return None, {}
    top_h = chm[j, i]
    # the crowns: each cell to the nearest top, within its share of the height and its reach
    cj, ci = np.nonzero(chm >= CROWN_SHARE * HMIN)
    d, owner = cKDTree(np.stack([i, j], 1)).query(np.stack([ci, cj], 1))
    mine = (chm[cj, ci] >= CROWN_SHARE * top_h[owner]) & (d * STEP <= MAX_CROWN_FACTOR * top_h[owner])
    area = np.bincount(owner[mine], minlength=len(te)) * STEP * STEP
    crown = np.clip(np.sqrt(area / np.pi), 1.0, MAX_CROWN)
    keep = (te >= x0) & (te < x0 + 1000) & (tn >= y0) & (tn < y0 + 1000)
    # not where the register has a tree
    re, rn, rr = register_trees(square)
    if len(re):
        near = cKDTree(np.stack([re, rn], 1))
        for t in np.nonzero(keep)[0]:
            for r in near.query_ball_point((te[t], tn[t]), max(REGISTER_REACH, MAX_CROWN)):
                if np.hypot(re[r] - te[t], rn[r] - tn[t]) <= max(REGISTER_REACH, rr[r]):
                    keep[t] = False
                    break
    in_register = int(((te >= x0) & (te < x0 + 1000) & (tn >= y0) & (tn < y0 + 1000)).sum() - keep.sum())
    # the scan's highest point near the top, and how full the crown is round it
    ring = np.mgrid[-7:8, -7:8].reshape(2, -1).T
    ring = ring[(np.hypot(*ring.T) * CELL >= 1.5) & (np.hypot(*ring.T) * CELL <= 3.5)]
    share, (me, mn) = mix
    rows, counts = [], {'trees': 0, 'conifers': 0, 'without map': 0, 'in register': in_register}
    for t in np.nonzero(keep)[0]:
        pi, pj = int((te[t] - x0 + MARGIN) / CELL), int((tn[t] - y0 + MARGIN) / CELL)
        height = max(float(raw[max(pj - 2, 0):pj + 3, max(pi - 2, 0):pi + 3].max()), float(top_h[t]))
        cells = above[np.clip(pj + ring[:, 1], 0, above.shape[0] - 1), np.clip(pi + ring[:, 0], 0, above.shape[1] - 1)]
        fill = float(np.mean(np.nan_to_num(cells, nan=0.0) > 0.3 * height))
        b = share[int((mn - tn[t]) // 10), int((te[t] - me) // 10)]
        broad = GARDEN_BROAD if b < 0 else min(max(b / 100, 0.02), 0.98)
        odds = (1 - broad) / broad * CONIFER_ODDS[0 if fill >= CONIFER_FILL else 1]
        conifer = draw(te[t], tn[t], 'kind') < odds / (1 + odds)
        table = SPECIES['conifer' if conifer else 'garden' if b < 0 else 'forest']
        kind = pick(table, draw(te[t], tn[t], 'species'))
        counts['trees'] += 1
        counts['conifers'] += int(conifer)
        counts['without map'] += int(b < 0)
        rows.append((round((te[t] - x0) * 10), round((tn[t] - y0) * 10), alti.at(te[t], tn[t]), round(height * 100),
                     round(float(crown[t]) * 100), kind, int(draw(te[t], tn[t], 'variant') * 256), 0))
    return (np.array(rows, RECORD).tobytes() if rows else None), counts


def write_square(square, items, mix):
    name = '{}-{}'.format(*square)
    path = TILES / 'forest' / f'{name}.bin'
    data, counts = build_square(square, items, mix)
    if data is None:
        path.unlink(missing_ok=True)
        return name, None
    path.write_bytes(data)
    return name, {**counts, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--jobs', type=int, default=os.cpu_count())
    args, chosen, whole = squares_asked(parser)
    if not (TILES / 'trees').exists():
        sys.exit(f'no {TILES / "trees"}: run swisstrees.py first, or the register\'s trees come twice')
    box = (min(e for e, _ in chosen) * 1000 - MARGIN - 10, min(n for _, n in chosen) * 1000 - MARGIN - 10,
           (max(e for e, _ in chosen) + 1) * 1000 + MARGIN + 10, (max(n for _, n in chosen) + 1) * 1000 + MARGIN + 10)
    items = alti_items(box)
    mix = mix_map((min(e for e, _ in chosen) * 1000, min(n for _, n in chosen) * 1000,
                   (max(e for e, _ in chosen) + 1) * 1000, (max(n for _, n in chosen) + 1) * 1000))
    (TILES / 'forest').mkdir(parents=True, exist_ok=True)
    if whole:
        for old in (TILES / 'forest').glob('*.bin'):
            if tuple(map(int, old.stem.split('-'))) not in chosen:
                old.unlink()
    done, total = {}, {}
    with ProcessPoolExecutor(args.jobs) as pool:
        pending = [pool.submit(write_square, square, items, mix) for square in sorted(chosen)]
        for job in as_completed(pending):
            name, entry = job.result()
            done[name] = entry
            if entry is None:
                continue
            for k in ('trees', 'conifers', 'without map', 'in register'):
                total[k] = total.get(k, 0) + entry[k]
            print(f'{name}: {entry["trees"]} trees, {entry["conifers"]} conifers, {entry["without map"]} without the map, '
                  f'{entry["in register"]} in the register', file=sys.stderr)
    print(f'all: {total}', file=sys.stderr)
    write_index('forest', done, {'sources': SOURCES, 'kinds': KINDS}, replace=whole)


if __name__ == '__main__':
    main()
