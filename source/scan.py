"""swissSURFACE3D, swisstopo's classified laser scan (2023): the point cloud of a square of 1 km (120 to 220 MB
zipped, some 19 GB for the city), and the ground and bridge heights taken from it. These are made once and kept in
~/.cache/bern-3d/downloads, so that what is made from them needs no point cloud again.

GitHub keeps them by this file's contents (.github/workflows/pages.yml): what decides them belongs here, and
nothing else."""
import json, os, sys, zipfile

import numpy as np

from swissdata import CACHE, fetch, to_wgs84

STEP = 1       # m, the cells of the scan's ground
MIN_POINTS = 2 # ground points a cell needs (the scan has some 15 a m² in the open)
GROUND, BRIDGE = 2, 17   # the scan's classes
SCAN_STAC = 'https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swisssurface3d/items'
SCAN_HOST = 'https://data.geo.admin.ch/'


def scan_item(square):
    """(item id, url) of the newest swissSURFACE3D point cloud (zipped LAS) of a square of 1 km."""
    lat, lon = to_wgs84(square[0] * 1000 + 500, square[1] * 1000 + 500)
    bbox = f'{lon:.7f},{lat:.7f},{lon + 1e-6:.7f},{lat + 1e-6:.7f}'
    data = json.loads(fetch(f'{SCAN_STAC}?bbox={bbox}', f'surface3d-items-{square[0]}-{square[1]}.json').read_text())
    tile = f'{square[0]}-{square[1]}'
    items = [f for f in data['features'] if f['id'].endswith('_' + tile)]
    if not items:
        raise ValueError(f'{tile}: no swissSURFACE3D point cloud in the catalogue')
    item = max(items, key=lambda f: f['id'])
    url = next(a['href'] for name, a in item['assets'].items() if name.endswith('.las.zip'))
    if not url.startswith(SCAN_HOST) or '/' in item['id']:
        sys.exit(f'unexpected item in the catalogue: {item["id"]} at {url}')
    return item['id'], url


def las_points(path, chunk=1 << 20):
    """The points of a zipped LAS file (formats 0-3, LAS 1.2-1.4) in chunks of (east, north, height,
    class) arrays."""
    with zipfile.ZipFile(path) as z, z.open(z.namelist()[0]) as las:
        head = las.read(227)
        if head[:4] != b'LASF':
            raise ValueError(f'{path}: not a LAS file')
        offset, = np.frombuffer(head, '<u4', 1, 96)
        fmt, length = head[104], int(np.frombuffer(head, '<u2', 1, 105)[0])
        if fmt > 3 or offset < 227:
            raise ValueError(f'{path}: LAS point format {fmt}, points at {offset}: only formats 0-3 are read')
        count = int(np.frombuffer(head, '<u4', 1, 107)[0])
        if head[25] >= 4:   # LAS 1.4: the count of 64 bits, after the header's first 227 bytes
            count = int(np.frombuffer(head + las.read(375 - 227), '<u8', 1, 247)[0])
            offset -= 375 - 227
        scale, origin = np.frombuffer(head, '<f8', 3, 131), np.frombuffer(head, '<f8', 3, 155)
        las.read(int(offset) - 227)
        record = np.dtype({'names': ['x', 'y', 'z', 'c'], 'formats': ['<i4', '<i4', '<i4', 'u1'],
                           'offsets': [0, 4, 8, 15], 'itemsize': length})
        # the points only (a LAS 1.4 file may have records after them)
        while count and (data := las.read(min(chunk, count) * length)):
            p = np.frombuffer(data[:len(data) // length * length], record)
            count -= len(p)
            yield (p['x'] * scale[0] + origin[0], p['y'] * scale[1] + origin[1],
                   p['z'] * scale[2] + origin[2], p['c'] & 0x1f)


def scan_ground(sheet, kind=GROUND):
    """(item id, heights) of swissSURFACE3D's ground (or another class of its points) in a sheet of
    1 km (E, N in km): the median of the points of each STEP cell (rows north, columns east, the first centred half a cell in
    from the sheet's south-west corner), nan with fewer than MIN_POINTS. The download
    is kept, and the heights beside it."""
    item, url = scan_item(sheet)
    kept = CACHE / f'{item}-class{kind}-{STEP}m.npy'
    if not kept.exists():
        size = round(1000 / STEP)
        keys, heights = [], []
        for e, n, h, c in las_points(fetch(url, f'{item}.las.zip')):
            g = c == kind
            i = np.floor((e[g] - sheet[0] * 1000) / STEP).astype(np.int64)
            j = np.floor((n[g] - sheet[1] * 1000) / STEP).astype(np.int64)
            inside = (i >= 0) & (i < size) & (j >= 0) & (j < size)
            keys.append(j[inside] * size + i[inside])
            heights.append(h[g][inside])
        k, h = (np.concatenate(v) if v else np.zeros(0) for v in (keys, heights))
        k = k.astype(np.int64)
        order = np.lexsort((h, k))
        k, h = k[order], h[order]
        first = np.flatnonzero(np.r_[True, k[1:] != k[:-1]])
        count = np.diff(np.r_[first, len(k)])
        first, count = first[count >= MIN_POINTS], count[count >= MIN_POINTS]
        z = np.full(size * size, np.nan, np.float32)
        z[k[first]] = (h[first + (count - 1) // 2] + h[first + count // 2]) / 2
        # each worker its own file, published whole (several can make the same sheet's at once)
        tmp = kept.with_suffix(f'.{os.getpid()}.npy')
        np.save(tmp, z.reshape(size, size))
        tmp.replace(kept)
    return item, np.load(kept)
