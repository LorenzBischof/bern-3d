"""What is known about the buildings' fronts, for the windows build/facades.mjs draws on their walls, into
tiles/made/facades/, one file for each square of buildings (tiles/made/buildings):

    nix develop -c python3 source/facades.py

Each file is {"buildings": {EGID: [storeys, period, category, class]}, "arcades": [[[east, north], ...], ...],
"pillars": [[[east, north], ...], ...]}:

- from the federal register of buildings and dwellings (GWR), for each building of the square that it lists as
  standing: its storeys, period of construction, category and class (GASTW, GBAUP, GKAT, GKLAS; codes in its
  kodes_codes_codici.csv), 0 where it has none. The Federal Statistical Office publishes it a canton at a time,
  updated each week, as one zip of some 120 MB;
- from OpenStreetMap, the ways under arcades (covered=arcade: the old town's "Lauben"), in LV95 m, in the square
  of their first point, for the ground floors of the walls in front of them;
- from the cadastral survey (source/survey), the outlines of the pillars (Pfeiler) within PILLARS m of such a way,
  in the square of their first corner: the arcades' pillars, which the build stands in place of the wall.

Nothing here says where a building's windows are: neither source has that."""
import csv, hashlib, io, json, math, sys, zipfile
import xml.etree.ElementTree as ET

import osm
from pack import unpack
from survey import SOURCE as SURVEY, objects as survey_objects
from swissdata import MADE, fetch, to_lv95, write_index

CANTON = 'https://public.madd.bfs.admin.ch/be.zip'
STANDING = '1004'   # GSTAT: built, and still there
FIELDS = ('GASTW', 'GBAUP', 'GKAT', 'GKLAS')
PILLARS = 6   # m from a way under arcades: 1441 of the old town's 1756 pillars are (2026-12)
SOURCES = {
    'GWR, the federal register of buildings and dwellings (storeys, period, use)': {
        'url': 'https://www.housing-stat.ch/de/madd/public.html',
        'licence': 'free use, the source to be named: Federal Statistical Office, federal register of buildings and dwellings'},
    'OpenStreetMap (arcades)': {'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    'Cadastral survey of the canton of Bern (the arcades\' pillars)': SURVEY,
}


def read_register(path):
    """{EGID: (storeys, period, category, class)} for every standing building in the canton's zip."""
    found = {}
    with zipfile.ZipFile(path) as archive, archive.open('gebaeude_batiment_edificio.csv') as raw:
        for row in csv.DictReader(io.TextIOWrapper(raw, encoding='utf-8'), delimiter='\t'):
            if row['GSTAT'] == STANDING and row['EGID'].isdigit():
                found[int(row['EGID'])] = tuple(int(row[f]) if row[f].isdigit() else 0 for f in FIELDS)
    return found


def read_arcades():
    """The ways under arcades, each as [[east, north], ...] in LV95 m (to the decimetre)."""
    nodes, ways = {}, []
    for _, el in ET.iterparse(osm.only('arcades', 'w/covered=arcade')):
        if el.tag == 'node':
            nodes[el.get('id')] = to_lv95(float(el.get('lat')), float(el.get('lon')))
        elif el.tag == 'way':
            ways.append([el2.get('ref') for el2 in el.findall('nd')])
    return [[[round(c, 1) for c in nodes[r]] for r in way if r in nodes] for way in ways]


def square_of(e, n):
    """The square of 1 km a point (LV95 m) is in, named E-N as the layers' files are."""
    return f'{math.floor(e / 1000)}-{math.floor(n / 1000)}'


def read_pillars(arcades):
    """{square: [outline, ...]}: the survey's pillars within PILLARS m of one of the ways under arcades, each as its
    outer ring [[east, north], ...] (to the cm)."""
    import shapely
    ways = shapely.union_all([shapely.LineString(line) for lines in arcades.values() for line in lines])
    if ways.is_empty:
        return {}
    w, s, e, n = ways.bounds
    found = {}
    for kind, rings in survey_objects((w - PILLARS, s - PILLARS, e + PILLARS, n + PILLARS), 'SOSF'):
        if kind != 'Pfeiler' or len(rings[0]) < 4 or shapely.Polygon(rings[0]).distance(ways) > PILLARS:
            continue
        found.setdefault(square_of(*rings[0][0]), []).append([[round(c, 2) for c in p] for p in rings[0]])
    return found


def main():
    register = read_register(fetch(CANTON, 'gwr-be.zip'))
    arcades = {}
    for line in read_arcades():
        if len(line) > 1:
            arcades.setdefault(square_of(*line[0]), []).append(line)
    pillars = read_pillars(arcades)
    out = MADE / 'facades'
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob('*.json'):
        old.unlink()
    squares, listed, missing = {}, 0, 0
    for path in sorted((MADE / 'buildings').glob('*.bin')):
        rows = {}
        for egid, _, _ in unpack(path):
            if egid in register:
                rows[str(egid)] = list(register[egid])
            elif egid:
                missing += 1
        listed += len(rows)
        data = json.dumps({'buildings': rows, 'arcades': arcades.get(path.stem, []), 'pillars': pillars.get(path.stem, [])},
                          separators=(',', ':'), sort_keys=True).encode()
        (out / f'{path.stem}.json').write_bytes(data)
        squares[path.stem] = {'buildings': len(rows), 'arcades': len(arcades.get(path.stem, [])),
                              'pillars': len(pillars.get(path.stem, [])), 'bytes': len(data),
                              'sha256': hashlib.sha256(data).hexdigest()}
    print(f'{listed} buildings in the register, {missing} with an EGID it lists as not standing or not at all; '
          f'{sum(len(a) for k, a in arcades.items() if k in squares)} ways under arcades, '
          f'{sum(len(p) for k, p in pillars.items() if k in squares)} pillars beside them', file=sys.stderr)
    write_index('facades', squares, {'sources': SOURCES}, replace=True)


if __name__ == '__main__':
    main()
