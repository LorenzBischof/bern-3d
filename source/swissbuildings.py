"""The buildings for squares of 1 km on the LV95 grid, into tiles/made/: those of the City of Bern's 3D city
model (citybuildings.py), and those of swissBUILDINGS3D 3.0 that it has neither as a building nor as a shelter
(bernshelters.py). One file of buildings for each square (pack.py), and in tiles/made/index.json what each holds and
where it comes from. The roofs' colours are read off SWISSIMAGE, gigabytes for the city, so they are kept in
source/roofs.txt: a line for each building with its EGID, or without one its place (roof_key), and its roof's colour,
- for none. By EGID, so that a colour stays with the building when another model has it, or a newer edition.

    nix develop -c python3 source/swissbuildings.py --bfs 351
    nix develop -c python3 source/swissbuildings.py 2600-1200 2601-1201

The first builds every square that touches the municipality with that BFS number (351 is Bern),
and only those: squares not among them are removed. The second builds the squares from the first
to the second, both included, each named by its south-west corner in km, and leaves the others as
they are. With --photo it looks up the roofs that aren't in roofs.txt yet and adds them, to be committed; without,
it says how many have no colour. Downloads are kept in ~/.cache/bern-3d/downloads."""
import argparse, hashlib, math, statistics, sys, zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np

from citybuildings import LAYER, SOURCE as CITY, city_buildings, surfaces as city_surfaces, uncovered
from pack import pack, unpack
from swissdata import MADE, TILES, catalogue, fetch, read_png, squares_asked, write_index

ROOFS = Path(__file__).resolve().parent / 'roofs.txt'
PHOTO = ('https://wms.geo.admin.ch/?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=ch.swisstopo.swissimage'
         '&STYLES=&CRS=EPSG:2056&BBOX={},{},{},{}&WIDTH={size}&HEIGHT={size}&FORMAT=image/png')
PHOTO_SIZE = 2048   # px across a square of 1 km, about 50 cm a pixel
# the older photos for roofs that lie in the shade in the current one (2024), best first: that of 2021 has the shortest shadows
OLDER = PHOTO.replace('swissimage&', 'swissimage-product&') + '&TIME={year}'
OLDER_YEARS = 2021, 2018
SHADE = 45          # a darker colour (luminance of the sRGB bytes) is mostly shade; dark tiles and solar panels in the sun are lighter
SOURCES = {
    '3D-Stadtmodell der Stadt Bern, Gebäude': CITY,
    'swissBUILDINGS3D 3.0': {
        'url': 'https://www.swisstopo.admin.ch/en/landscape-model-swissbuildings3d-3-0',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'swissBOUNDARIES3D (the municipality)': {
        'url': 'https://www.swisstopo.admin.ch/en/landscape-model-swissboundaries3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'SWISSIMAGE (roof colours)': {
        'url': 'https://www.swisstopo.admin.ch/en/orthoimage-swissimage-10',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}

# where a building is that attractions.py has in more detail: here the timber tower is a closed cylinder
REPLACED = [(2599874, 1196511)]
# the city's buildings left out, by EGID, so that swissBUILDINGS3D's stay: the Bundeshaus, a landmark, has round domes there
# and cones in the city's model (90% of the scan's points on them are within 0.40 m, and 0.78 m)
LEFT_OUT = {2242547}


def sheets(box):
    """{sheet: (item id, path of the zip of its CityGML)} for the newest edition of each sheet of
    the 1:25,000 map that meets the box (LV95 m)."""
    found = catalogue('ch.swisstopo.swissbuildings3d_3_0', box, '_2056_5728.citygml.zip', 'building-tiles')
    # the zip is kept as it came and read as it is: unpacked, a sheet takes ten times the space
    return {sheet: (item, fetch(url, f'{item}.zip')) for sheet, (item, url) in sorted(found.items())}


def read_buildings(path):
    """(EGID or 0, [(kind, [(e, n, h), ...]), ...]) for each building in the CityGML of a zip."""
    with zipfile.ZipFile(path) as archive:
        member = next(name for name in archive.namelist() if name.endswith('.gml'))
        with archive.open(member) as gml:
            yield from parse_buildings(gml)


def parse_buildings(gml):
    for _, el in ET.iterparse(gml):
        if not el.tag.endswith('}Building'):
            continue
        egid = next((int(a.find('{*}value').text) for a in el.iter()
                     if a.tag.endswith('}intAttribute') and a.get('name') == 'EGID'), 0)
        surfaces, corners = [], {}   # each corner is kept once for all the triangles at it: they are most of the memory
        for s in el.iter():
            kind = s.tag.split('}')[1]
            if kind not in ('GroundSurface', 'WallSurface', 'RoofSurface', 'ClosureSurface'):
                continue
            for p in s.iter():
                if p.tag.endswith('posList'):
                    v = list(map(float, p.text.split()))
                    points = (tuple(v[i:i + 3]) for i in range(0, len(v) - 3, 3))
                    surfaces.append((kind, [corners.setdefault(p, p) for p in points]))
        el.clear()
        if surfaces:
            yield egid, surfaces


def luminance(c):
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


def roof_colour(surfaces, photo, box):
    """The colour of a building's roofs in the aerial photo, as sRGB bytes: the median of what is
    under them, the darkest 40% left out as shade. The photo shows a roof a little off its
    outline (it leans away from where it was taken), which the median takes."""
    w, h, rows = photo
    e0, n0, e1, n1 = box
    samples = []
    for kind, poly in surfaces:
        if kind != 'RoofSurface':
            continue
        for k in range(1, len(poly) - 1):
            (ax, ay, _), (bx, by, _), (cx, cy, _) = poly[0], poly[k], poly[k + 1]
            m = max(3, int(max(math.hypot(bx - ax, by - ay), math.hypot(cx - ax, cy - ay)) / 0.5))
            for i in range(1, m):
                for j in range(1, m - i):
                    u, v = i / m, j / m
                    e, n = ax + u * (bx - ax) + v * (cx - ax), ay + u * (by - ay) + v * (cy - ay)
                    x, y = int((e - e0) / (e1 - e0) * w), int((n1 - n) / (n1 - n0) * h)
                    if 0 <= x < w and 0 <= y < h:
                        samples.append(tuple(rows[y][3 * x:3 * x + 3]))
    if len(samples) < 10:
        return None
    samples.sort(key=luminance)
    lit = samples[int(len(samples) * 0.4):]
    return tuple(int(statistics.median(c[k] for c in lit)) for k in range(3))


def roof_colours(roofs, square):
    """{key: colour or None} of the roofs, {key: surfaces}, in a square (E, N in km). One in the shade has its colour from the
    first older photo where it isn't. Green is mostly a tree over it (the photo of 2021 has them in full leaf), so another
    year goes first. One that is dark in all photos, as solar panels are, keeps that of the current one."""
    e, n = square
    box = (e * 1000, n * 1000, e * 1000 + 1000, n * 1000 + 1000)
    name = f'photo-{e}-{n}-{PHOTO_SIZE}'
    photo = read_png(fetch(PHOTO.format(*box, size=PHOTO_SIZE), f'{name}.png'))
    colours = {k: roof_colour(surfaces, photo, box) for k, surfaces in roofs.items()}
    shaded = lambda c: luminance(c) < SHADE
    green = lambda c: c[1] > max(c[0], c[2]) + 8
    left = [k for k, c in colours.items() if c and shaded(c)]
    for year in OLDER_YEARS:
        if not left:
            break
        photo = read_png(fetch(OLDER.format(*box, size=PHOTO_SIZE, year=year), f'{name}-{year}.png'))
        for k in left:
            c = roof_colour(roofs[k], photo, box)
            if c and not shaded(c) and (shaded(colours[k]) or not green(c)):
                colours[k] = c
        left = [k for k in left if shaded(colours[k]) or green(colours[k])]
    return colours


def roof_key(egid, surfaces):
    """What names a building in roofs.txt: its EGID, or the south-west corner of the box round it, in mm."""
    if egid:
        return (egid,)
    points = [p for kind, poly in surfaces if kind != 'GroundSurface' for p in poly]
    return tuple(min(round(p[k] * 1000) for p in points) for k in (0, 1))


def merged(swiss, shelters):
    """The city's model's version and the buildings there are to be, [(EGID, surfaces, item or None), ...]: the city's,
    and of swissBUILDINGS3D's [(EGID, surfaces, item), ...] those that the city's and its shelters (triangles) don't cover."""
    version, city = city_buildings()
    city = [b for b in city if b[0] not in LEFT_OUT]
    triangles = lambda surfaces: np.array([poly for kind, poly in surfaces if kind != 'GroundSurface'])   # it comes triangulated
    kept = [b for b, own in zip(swiss, uncovered([triangles(s) for _, s, _ in swiss], [tris for _, tris in city] + shelters)) if own]
    # where the city's model has only a part of a building that stays, that part goes
    whole = {egid for egid, *_ in kept if egid}
    city = [b for b in city if b[0] not in whole]
    print(f'{len(city)} buildings of the city\'s model, {len(kept)} of swissBUILDINGS3D of {len(swiss)}', file=sys.stderr)
    return version, [(egid, city_surfaces(tris), None) for egid, tris in city] + kept


def place(surfaces):
    """The square of 1 km a building belongs to, the one its middle is in, and its middle."""
    pts = [p for _, poly in surfaces for p in poly]
    middle = sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)
    return tuple(math.floor(c / 1000) for c in middle), middle


def key(egid, surfaces):
    """Buildings by EGID, those without one after them by where they are."""
    first = min(p for _, poly in surfaces for p in poly)
    return (egid == 0, egid, first)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--photo', action='store_true', help="look up the colours of the roofs that aren't in roofs.txt")
    args, chosen, whole = squares_asked(parser)
    squares = {k: [] for k in chosen}
    box = (min(e for e, _ in chosen) * 1000, min(n for _, n in chosen) * 1000,
           (max(e for e, _ in chosen) + 1) * 1000, (max(n for _, n in chosen) + 1) * 1000)
    swiss = []
    for item, path in sheets(box).values():
        found = [(egid, surfaces, item) for egid, surfaces in read_buildings(path) if place(surfaces)[0] in squares]
        print(f'{item}: {len(found)} buildings in the squares', file=sys.stderr)
        swiss += found
    version, buildings = merged(swiss, [tris for path in sorted((TILES / 'shelters').glob('*.bin')) for _, tris, _ in unpack(path)])
    for egid, surfaces, item in buildings:
        square, middle = place(surfaces)
        if square in squares and all(math.dist(middle, p) > 3 for p in REPLACED):
            squares[square].append((egid, surfaces, item))
    (MADE / 'buildings').mkdir(parents=True, exist_ok=True)
    rows = (line.split() for line in ROOFS.read_text().splitlines())
    roofs = {tuple(map(int, key)): None if c == '-' else tuple(bytes.fromhex(c)) for *key, c in rows}
    named = set()
    tiles, unknown = {}, 0
    if whole:
        for old in (MADE / 'buildings').glob('*.bin'):
            if tuple(map(int, old.stem.split('-'))) not in squares:
                old.unlink()
    for (e, n), found in sorted(squares.items()):
        name = f'{e}-{n}'
        keys = {roof_key(egid, surfaces): surfaces for egid, surfaces, _ in found}
        named |= set(keys)
        new = {k: surfaces for k, surfaces in keys.items() if k not in roofs}
        if new and args.photo:
            roofs |= roof_colours(new, (e, n))
        unknown += len(new)
        buildings = [(egid, surfaces, roofs.get(roof_key(egid, surfaces)))
                     for egid, surfaces, _ in sorted(found, key=lambda b: key(*b[:2]))]
        data = pack(buildings, (e * 1000, n * 1000))
        (MADE / 'buildings' / f'{name}.bin').write_bytes(data)
        triangles = sum(sum(len(poly) - 2 for kind, poly in s if kind != 'GroundSurface') for _, s, _ in buildings)
        tiles[name] = {'buildings': len(buildings), 'triangles': triangles, 'bytes': len(data),
                       'sha256': hashlib.sha256(data).hexdigest(),
                       'sources': {'3D-Stadtmodell der Stadt Bern, Gebäude': f'{LAYER}, version {version}',
                                   'swissBUILDINGS3D 3.0': sorted({item for *_, item in found if item}),
                                   'SWISSIMAGE (roof colours)': 'source/roofs.txt'}}
        print(f'{name}: {len(buildings)} buildings, {triangles} triangles, {len(data) // 1024} KB', file=sys.stderr)
    if args.photo:
        # without those of buildings that are gone
        ROOFS.write_text(''.join(f'{" ".join(map(str, k))} {bytes(c).hex() if c else "-"}\n'
                                 for k, c in sorted(roofs.items(), key=lambda r: (len(r[0]), r[0])) if k in named or not whole))
    elif unknown:
        print(f"::warning::{unknown} roofs aren't in source/roofs.txt and have no colour: run source/swissbuildings.py "
              'with --photo and commit it', file=sys.stderr)
    write_index('buildings', tiles, {'sources': SOURCES}, replace=whole, folder=MADE)

if __name__ == '__main__':
    main()
