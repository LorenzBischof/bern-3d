"""What the scripts here share: downloads and their cache, swisstopo's catalogue, LV95 <-> WGS84, height grids,
PNG, which squares to make, and the index of what is made.
The laser scan is scan.py's, the cadastral survey survey.py's, OpenStreetMap's extract osm.py's."""
import contextlib, fcntl, http.client, json, math, re, shutil, struct, sys, tempfile, time, urllib.error, urllib.request, zipfile, zlib
from array import array
from pathlib import Path

from area import BESIDE, MADE_FOR

CACHE = Path.home() / '.cache/bern-3d/downloads'
# some servers (the city's) turn away clients without a browser-like name
AGENT = 'Mozilla/5.0 (X11; Linux x86_64) bern-3d'


@contextlib.contextmanager
def locked(name):
    """One process at a time: source/make.py runs several scripts, and these several workers."""
    path = CACHE.parent / 'locks' / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'a') as file:
        fcntl.flock(file, fcntl.LOCK_EX)
        yield


def fetch(url, name):
    """The file at the URL, downloaded once and kept under this name."""
    if '/' in name:   # some names have parts that a server gave
        raise ValueError(f'{name}: not a file name')
    path = CACHE / name
    if not path.exists():
        with locked(name):   # once, though several ask for it
            if not path.exists():
                download(url, path)
    return path


def download(url, path):
    CACHE.mkdir(parents=True, exist_ok=True)
    print('downloading', url, file=sys.stderr)
    # a server that is busy for a moment (geo.admin.ch's catalogue answers 503 at times) is
    # asked again, as is one that stops halfway; what it refuses (4xx) is not
    for wait in (5, 20, 60, None):
        try:
            with tempfile.NamedTemporaryFile(dir=CACHE, prefix='.download-') as out:
                with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': AGENT}), timeout=60) as r:
                    shutil.copyfileobj(r, out)
                    # read in parts, an answer cut off early ends like a whole one
                    if r.length:
                        raise ConnectionError(f'{url}: the connection closed {r.length} bytes early')
                out.flush()
                path.hardlink_to(out.name)   # only complete files
            return
        except (urllib.error.URLError, ConnectionError, TimeoutError, http.client.HTTPException) as e:
            if wait is None or (isinstance(e, urllib.error.HTTPError) and e.code < 500):
                raise
            print(f'{e!r}, again in {wait} s', file=sys.stderr)
            time.sleep(wait)


# swisstopo's approximate formulas, good to about a metre
def to_lv95(lat, lon):
    p, l = (lat * 3600 - 169028.66) / 10000, (lon * 3600 - 26782.5) / 10000
    e = 2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p * p - 44.54 * l ** 3
    n = 1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p ** 3
    return e, n


def to_wgs84(e, n):
    y, x = (e - 2600000) / 1e6, (n - 1200000) / 1e6
    lon = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y ** 3
    lat = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.0140 * x ** 3
    return lat * 100 / 36, lon * 100 / 36


STAC = 'https://data.geo.admin.ch/'


def catalogue(collection, box, ending, name):
    """{sheet: (item id, url)} of the newest edition of each sheet that meets the box (LV95 m), of a collection
    of swisstopo's: the file whose name has this ending. The answers are kept under `name`."""
    e0, n0, e1, n1 = box
    lat, lon = zip(*(to_wgs84(e, n) for e in (e0, e1) for n in (n0, n1)))
    bbox = f'{min(lon):.7f},{min(lat):.7f},{max(lon):.7f},{max(lat):.7f}'
    url, page, found = f'{STAC}api/stac/v0.9/collections/{collection}/items?bbox={bbox}&limit=100', 0, {}
    while url:
        data = json.loads(fetch(url, f'{name}-{bbox}-{page}.json').read_text())
        for item in data['features']:
            for file, asset in item['assets'].items():
                if file.endswith(ending):
                    # the id names a file in the cache
                    if not re.fullmatch(r'[\w.-]+', item['id']) or not asset['href'].startswith(STAC):
                        sys.exit(f'unexpected item in the catalogue: {item["id"]} at {asset["href"]}')
                    sheet = item['id'].split('_')[-1]
                    if item['id'] > found.get(sheet, ('',))[0]:
                        found[sheet] = (item['id'], asset['href'])
        url = next((link['href'] for link in data['links'] if link['rel'] == 'next'), None)
        if url and not url.startswith(STAC):
            sys.exit(f'unexpected catalogue page: {url}')
        page += 1
    return found


def alti_items(box):
    """{square 'E-N': (item id, url of its 2 m XYZ)} of swissALTI3D in the box (LV95 m)."""
    return catalogue('ch.swisstopo.swissalti3d', box, '_2_2056_5728.xyz.zip', 'alti-tiles')


class Grid:
    """Heights on a regular grid: from swisstopo's XYZ files (cell centres at odd half steps)
    within a box, or given (`of`)."""

    def __init__(self, paths, box, step):
        import numpy as np

        e0, n0, e1, n1 = box
        self.step = step
        for path in paths:
            z = zipfile.ZipFile(path)
            with z.open(z.namelist()[0]) as f:
                next(f)
                e, n, heights = np.array(f.read().split(), float).reshape(-1, 3).T
            if not hasattr(self, 'z'):
                # the box's corner moved onto the data's points
                self.e0, self.n0 = float(e[0] + math.ceil((e0 - e[0]) / step) * step), float(n[0] + math.ceil((n0 - n[0]) / step) * step)
                self.w, self.h = int((e1 - self.e0) / step) + 1, int((n1 - self.n0) / step) + 1
                self.z = array('f', [math.nan]) * (self.w * self.h)
            i, j = (e - self.e0) / step, (n - self.n0) / step
            there = (i >= 0) & (i < self.w) & (j >= 0) & (j < self.h) & (i % 1 == 0) & (j % 1 == 0)
            np.asarray(self.z)[(j * self.w + i)[there].astype(int)] = heights[there]

    # with walls (ground_walls.py): its points that are no ground, what else than its heights at_many() goes by, and crossed()
    within = False
    made_from = ()

    def crossed(self, points, ends):
        import numpy as np
        return np.zeros(len(points), bool)

    @classmethod
    def of(cls, e0, n0, step, z):
        """A grid of heights given as an array (rows north, columns east), its first point at (e0, n0)."""
        g = cls.__new__(cls)
        g.e0, g.n0, g.step = e0, n0, step
        g.h, g.w = z.shape
        g.z = z.astype(float).ravel()
        return g

    def at(self, e, n):
        """Bilinear between the nearest four."""
        x, y = (e - self.e0) / self.step, (n - self.n0) / self.step
        i, j = min(max(int(x), 0), self.w - 2), min(max(int(y), 0), self.h - 2)
        fx, fy = x - i, y - j
        z = lambda a, b: self.z[(j + b) * self.w + i + a]
        return (z(0, 0) * (1 - fx) + z(1, 0) * fx) * (1 - fy) + (z(0, 1) * (1 - fx) + z(1, 1) * fx) * fy

    def at_many(self, points):
        """Bilinear heights at a batch of LV95 points."""
        import numpy as np

        x, y = ((points - (self.e0, self.n0)) / self.step).T
        i = np.clip(x.astype(int), 0, self.w - 2)
        j = np.clip(y.astype(int), 0, self.h - 2)
        fx, fy, k = x - i, y - j, j * self.w + i
        z = np.asarray(self.z)
        return ((z[k] * (1 - fx) + z[k + 1] * fx) * (1 - fy)
                + (z[k + self.w] * (1 - fx) + z[k + self.w + 1] * fx) * fy)


BOUNDARY = ('https://api3.geo.admin.ch/rest/services/api/MapServer/'
            'ch.swisstopo.swissboundaries3d-gemeinde-flaeche.fill/{}?geometryFormat=geojson&sr=2056')


def municipality(bfs, beside=True):
    """The squares (east, north in km) that the municipality's area touches, and those BESIDE it."""
    from shapely.geometry import box as square, shape
    feature = json.loads(fetch(BOUNDARY.format(bfs), f'municipality-{bfs}.json').read_text())['feature']
    area = shape(feature['geometry'])
    e0, n0, e1, n1 = (math.floor(v / 1000) for v in area.bounds)
    squares = {(e, n) for e in range(e0, e1 + 1) for n in range(n0, n1 + 1)
               if area.intersection(square(e * 1000, n * 1000, e * 1000 + 1000, n * 1000 + 1000)).area > 0}
    for (west, south), (east, north) in BESIDE.get(bfs, []) if beside else []:
        squares |= {(e, n) for e in range(west, east + 1) for n in range(south, north + 1)}
    return sorted(squares)


def squares_asked(parser):
    """The script's arguments, the squares they ask for, (E, N) in km, and whether these are all there are to be
    (--bfs) or the others are left as they are."""
    parser.add_argument('--bfs', type=int, help='every square the municipality with this BFS number touches')
    parser.add_argument('range', nargs='*', help='the first and last square, E-N in km')
    args = parser.parse_args()
    if args.bfs:
        return args, municipality(args.bfs), True
    if len(args.range) != 2:
        parser.error('give --bfs or two squares')
    (ea, na), (eb, nb) = (map(int, a.split('-')) for a in args.range)
    return args, [(e, n) for e in range(ea, eb + 1) for n in range(na, nb + 1)], False


def read_png(path):
    """(width, height, rows of RGB bytes) of an 8-bit RGB or RGBA PNG, not interlaced."""
    data = Path(path).read_bytes()
    assert data[:8] == b'\x89PNG\r\n\x1a\n', f'{path} is not a PNG'
    pos, idat = 8, b''
    while pos < len(data):
        length, kind = struct.unpack('>I4s', data[pos:pos + 8])
        chunk = data[pos + 8:pos + 8 + length]
        if kind == b'IHDR':
            w, h, depth, colour, _, _, interlace = struct.unpack('>IIBBBBB', chunk)
            assert depth == 8 and colour in (2, 6) and not interlace, f'{path}: unsupported PNG'
        elif kind == b'IDAT':
            idat += chunk
        pos += 12 + length
    bpp = 3 if colour == 2 else 4
    raw, stride, rows, prev = zlib.decompress(idat), w * bpp, [], bytearray(w * bpp)
    for y in range(h):
        f, line = raw[y * (stride + 1)], bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b, c = prev[x], prev[x - bpp] if x >= bpp else 0
            if f == 1: line[x] = (line[x] + a) & 255
            elif f == 2: line[x] = (line[x] + b) & 255
            elif f == 3: line[x] = (line[x] + (a + b) // 2) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        prev = line
        rows.append(line if bpp == 3 else bytearray(v for k, v in enumerate(line) if k % 4 != 3))
    return w, h, rows


def union(polys):
    """One valid shapely geometry of polygons given as rings of (east, north), the first the
    outline, then holes."""
    import shapely
    polygons = [shapely.Polygon(r[0], r[1:]) for r in polys if len(r[0]) >= 4]
    return shapely.union_all(shapely.make_valid(polygons, method='structure', keep_collapsed=False))


TILES = Path(__file__).resolve().parent.parent / 'tiles'
# what source/make.py makes, which isn't in the repository, with an index of its own
MADE = TILES / 'made'


def check_made(layer):
    """Stops a script that is run by hand where tiles/made/ hasn't a layer for the squares there are to be."""
    wanted = {f'{e}-{n}' for e, n in municipality(351)}
    if {p.stem for p in (MADE / layer).glob('*.bin')} != wanted:
        sys.exit(f"tiles/made/{layer} hasn't the squares of the area: run source/make.py first")


def read_index():
    """Both indexes as one: {layer: {..., 'squares': {'E-N': {...}}}}"""
    return {k: v for path in (TILES / 'index.json', MADE / 'index.json') if path.exists()
            for k, v in json.loads(path.read_text()).items()}


def write_rows(path, rows):
    """A JSON list with a line for each of its items, in the order of their text, so that a diff shows the items
    that changed; the bytes written."""
    data = ('[' + ','.join('\n' + r for r in sorted(json.dumps(r, separators=(',', ':'), ensure_ascii=False) for r in rows)) + '\n]\n').encode()
    path.write_bytes(data)
    return data


@locked('index')
def write_index(layer, squares, about, replace, folder=TILES):
    """Put a layer's squares ({'E-N': {...}}) into the index.json of the folder (TILES, or MADE for what source/make.py
    makes), with what is to be known about the layer as a whole (`about`: its sources...); a square given as None goes,
    and with `replace` all others. One square to a line, so that a diff names the squares that changed. A layer in the
    repository that is made whole says which squares BESIDE the municipality it was made for (area_test.py compares them)."""
    path = folder / 'index.json'
    index = json.loads(path.read_text()) if path.exists() else {}
    old = {} if replace else index.get(layer, {}).get('squares', {})
    if folder == TILES and (beside := MADE_FOR if replace else index.get(layer, {}).get('beside')):
        about = {**about, 'beside': beside}
    index[layer] = {**about, 'squares': {k: v for k, v in (old | squares).items() if v is not None}}
    out = []
    for name, entry in sorted(index.items()):
        squares = entry.pop('squares')
        head = json.dumps(entry, indent=1, ensure_ascii=False)[:-2].replace('\n', '\n ')
        rows = ',\n'.join(f'   {json.dumps(k)}: {json.dumps(v, separators=(", ", ": "), ensure_ascii=False)}'
                          for k, v in sorted(squares.items()))
        out.append(f' {json.dumps(name)}: {head},\n  "squares": {{\n{rows}\n  }}\n }}')
    temporary = path.with_suffix('.tmp')
    temporary.write_text('{\n' + ',\n'.join(out) + '\n}\n')
    temporary.replace(path)
