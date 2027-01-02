"""The canton's cadastral survey over the city, cut from its free download into source/survey/,
which objects() reads. The one source kept in the repository: neither the
canton's server nor geodienste.ch, which has the same survey, answers GitHub's runners.

    nix develop -c python3 source/survey.py [mopube.gpkg.zip]

Needs GDAL and downloads 780 MB (https://geofiles.be.ch, "Amtliche Vermessung vereinfacht", renewed every
week) unless given the file or it has it from before: delete ~/.cache/bern-3d/downloads/mopube.gpkg.zip for a
newer one. Run it when the survey here has got old, and commit what changed; source/make.py then makes again
what is made from it.

It keeps the land cover (LCSF) and, of the single objects' areas (SOSF) and lines (SOLI), the kinds in
OBJECTS, for the city's squares and REACH m round them, corners to the mm. The survey has true arcs; each
becomes chords no further than ARC from it, the same ones for the areas on both of its sides.

Credit, which goes with the files: Amtliche Vermessung vereinfacht © Amt für Geoinformation des Kantons Bern.
Free use and reproduction with the source named, by the canton's terms of use, which bind whoever gets it too:
https://geofiles.be.ch/internet/geo/geodaten/agi-dv-nutzungsbedingungen-de.pdf"""
import csv, functools, io, math, re, subprocess, sys, tempfile, zipfile
from pathlib import Path

import numpy as np

URL = 'https://geofiles.be.ch/geoportal/pub/download/MOPUBE/mopube.gpkg.zip'
FOLDER = Path(__file__).resolve().parent / 'survey'
REACH = 100    # m round the squares: the scripts ask for up to 40 m
ARC = 0.01     # m
SOURCE = {'url': URL, 'licence': 'Amtliche Vermessung vereinfacht © Amt für Geoinformation des Kantons Bern. Free use, private and '
                                 'commercial, and reproduction with the source named; whoever gets it is bound by the same terms. '
                                 'https://geofiles.be.ch/internet/geo/geodaten/agi-dv-nutzungsbedingungen-de.pdf (2026-01-20)'}
LAYERS = {'LCSF': ('bbf', 'bbartt_bez_de'), 'SOSF': ('eof', 'eoartt_bez_de'), 'SOLI': ('eol', 'eoartt_bez_de')}
OBJECTS = {'SOSF': ('wichtige_Treppe', 'Brunnen', 'Pfeiler', 'Bruecke_Passerelle', 'Tunnel_Unterfuehrung_Galerie', 'Mauer', 'Bahnsteig', 'unterirdisches_Gebaeude',
                    'uebriger_Gebaeudeteil'),
           'SOLI': ('wichtige_Treppe', 'Brunnen', 'Pfeiler', 'Bahngeleise', 'Mauer')}
# the survey's official names where the download's differ in more than their spelling
NAMES = {'stehendes_Gewaesser': 'Gewaesser_stehendes', 'fliessendes_Gewaesser': 'Gewaesser_fliessendes'}


def official(label):
    """'übrige befestigte' -> 'uebrige_befestigte', as the scripts name the kinds."""
    for a, b in (('ä', 'ae'), ('ö', 'oe'), ('ü', 'ue'), ('Ä', 'Ae'), ('Ö', 'Oe'), ('Ü', 'Ue')):
        label = label.replace(a, b)
    name = '_'.join(re.findall(r'\w+', label))
    return NAMES.get(name, name)


def arc(a, b, c):
    """The points after a on the arc from a over b to c."""
    # always worked out from the same end, so that the areas on both sides get the same corners
    if a > c:
        return arc(c, b, a)[-2::-1] + [c]
    (ax, ay), (bx, by), (cx, cy) = ((p[0] - a[0], p[1] - a[1]) for p in (a, b, c))
    d = 2 * (bx * cy - by * cx)
    if abs(d) < 1e-9:   # straight, or a circle given as an arc that ends where it starts
        if a != c or a == b:
            return [c]
        x, y, sweep = bx / 2, by / 2, 2 * math.pi
    else:
        x = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d
        y = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d
        angle = lambda px, py: math.atan2(py - y, px - x)
        sweep = (angle(cx, cy) - angle(0, 0)) % (2 * math.pi)
        if (angle(bx, by) - angle(0, 0)) % (2 * math.pi) > sweep:
            sweep -= 2 * math.pi
    r, start = math.hypot(x, y), math.atan2(-y, -x)
    n = max(1, math.ceil(abs(sweep) / (2 * math.acos(max(0.0, 1 - ARC / r))))) if r > ARC else 1
    return [(a[0] + x + r * math.cos(start + sweep * k / n), a[1] + y + r * math.sin(start + sweep * k / n))
            for k in range(1, n)] + [c]


def rings(wkt):
    """The parts of a geometry in WKT, each as its rings (or its one line) of (east, north)."""
    tokens = re.findall(r'[A-Z]+|[(),]|-?[\d.]+(?:[eE][-+]?\d+)?', wkt)
    at = 0

    def geometry(kind=None):
        """A list of parts for areas, a list of points for what is a line."""
        nonlocal at
        if tokens[at].isalpha():
            kind, at = tokens[at], at + 1
            while tokens[at] in ('Z', 'M', 'ZM'):
                at += 1
            if tokens[at] == 'EMPTY':
                at += 1
                return []
        at += 1   # (
        if tokens[at] not in '(' and not tokens[at].isalpha():
            points = []
            while tokens[at] != ')':
                if tokens[at] == ',':
                    at += 1
                points.append((float(tokens[at]), float(tokens[at + 1])))
                while tokens[at] not in (',', ')'):
                    at += 1
            at += 1
            if kind == 'CIRCULARSTRING':
                line = points[:1]
                for k in range(0, len(points) - 2, 2):
                    line += arc(*points[k:k + 3])
                return line
            return points
        inner = {'MULTIPOLYGON': 'POLYGON', 'MULTISURFACE': 'POLYGON', 'MULTILINESTRING': 'LINESTRING',
                 'MULTICURVE': 'LINESTRING'}.get(kind, 'LINESTRING')
        found = []
        while tokens[at] != ')':
            if tokens[at] == ',':
                at += 1
            found.append(geometry(inner))
        at += 1
        if kind == 'COMPOUNDCURVE':
            return found[0] + [p for part in found[1:] for p in part[1:]]
        if kind in ('POLYGON', 'CURVEPOLYGON'):
            return [found]
        if kind in ('MULTILINESTRING', 'MULTICURVE'):
            return [[line] for line in found]
        return [p for part in found for p in part]

    parts = geometry()
    return [[parts]] if parts and isinstance(parts[0], tuple) else parts


def write(layers):
    """`layers`: {layer: [(kind, rings)]}. A file for each layer and square of 1 km, E-N.LAYER.txt, with the objects
    whose first corner is in it: a line for each with its kind, then its rings between semicolons, each corner in mm
    as its difference from the one before (the object's first from the square's corner). In a fixed order, so
    that a diff shows the objects that changed."""
    FOLDER.mkdir(exist_ok=True)
    for old in FOLDER.glob('*.txt'):
        old.unlink()
    files = {}
    for layer, found in layers.items():
        for kind, lines in found:
            corners = [[(round(e * 1000), round(n * 1000)) for e, n in line] for line in lines]
            square = tuple(v // 1000000 for v in corners[0][0])
            last, out = tuple(v * 1000000 for v in square), []
            for line in corners:
                steps = np.diff(np.array([last, *line]), axis=0)
                out.append(' '.join(map(str, steps.ravel().tolist())))
                last = line[-1]
            files.setdefault((layer, square), []).append((kind, corners, f'{kind} {";".join(out)}\n'))
    for (layer, (e, n)), rows in files.items():
        (FOLDER / f'{e}-{n}.{layer}.txt').write_text(''.join(text for *_, text in sorted(rows)))


@functools.cache
def read(layer):
    """The kinds of a layer's objects, their boxes (west, south, east, north), and their rings as arrays of
    (east, north)."""
    kinds, boxes, objects = [], [], []
    for path in sorted(FOLDER.glob(f'*.{layer}.txt')):
        start = [int(v) * 1000000 for v in path.name.split('.')[0].split('-')]
        for row in path.read_text().splitlines():
            kind, _, text = row.partition(' ')
            rings = text.split(';')
            steps = np.array(text.replace(';', ' ').split(), np.int64).reshape(-1, 2)
            corners = (np.cumsum(steps, axis=0) + start) / 1000
            ends = np.cumsum([(r.count(' ') + 1) // 2 for r in rings])
            kinds.append(kind)
            boxes.append([*corners.min(0), *corners.max(0)])
            objects.append(np.split(corners, ends[:-1]))
    return kinds, np.array(boxes), objects


def objects(box, layer):
    """The layer's objects whose box meets `box`, as (kind, [ring or line of (east, north), ...])."""
    kinds, boxes, found = read(layer)
    west, south, east, north = box
    for i in np.flatnonzero((boxes[:, 0] <= east) & (boxes[:, 2] >= west) & (boxes[:, 1] <= north) & (boxes[:, 3] >= south)):
        yield kinds[i], [[tuple(p) for p in r.tolist()] for r in found[i]]


def main():
    import shapely
    from swissdata import CACHE, fetch, municipality, write_index

    if len(sys.argv) > 2 or sys.argv[1:2] in (['-h'], ['--help']):
        sys.exit(__doc__)
    source = Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else fetch(URL, 'mopube.gpkg.zip')
    area = shapely.union_all([shapely.box(e * 1000 - REACH, n * 1000 - REACH, e * 1000 + 1000 + REACH, n * 1000 + 1000 + REACH)
                              for e, n in municipality(351)])
    shapely.prepare(area)
    csv.field_size_limit(1 << 30)
    texts = {}
    with zipfile.ZipFile(source) as z, tempfile.TemporaryDirectory(dir=CACHE) as tmp:   # some 2 GB unpacked
        member = z.getinfo('MOPUBE.gpkg')
        edition = '{}-{:02}-{:02}'.format(*member.date_time[:3])
        for layer, (name, label) in LAYERS.items():
            try:
                texts[layer] = subprocess.run(
                    ['ogr2ogr', '-f', 'CSV', '/vsistdout/', z.extract(member, tmp) if not texts else f'{tmp}/{member.filename}',
                     f'geodb.mopube_{name}_vw', '-select', label, '-lco', 'GEOMETRY=AS_WKT', '-spat', *map(str, area.bounds)],
                    check=True, stdout=subprocess.PIPE, text=True).stdout
            except FileNotFoundError:
                sys.exit('needs GDAL: run in `nix develop -c python3 source/survey.py`')
    layers = {}
    for layer, text in texts.items():
        rows = csv.reader(io.StringIO(text))
        next(rows)
        found = []
        for wkt, label in rows:
            kind = official(label)
            if kind not in OBJECTS.get(layer, (kind,)):
                continue
            for part in rings(wkt):
                if area.intersects(shapely.LineString(part[0]) if layer == 'SOLI' or len(part[0]) < 4 else shapely.Polygon(part[0])):
                    found.append((kind, part))
        layers[layer] = sorted(found)
        print(f'{layer}: {len(found)} objects, {sum(len(r) for _, rs in found for r in rs)} corners', file=sys.stderr)
    write(layers)
    write_index('survey', {}, {'sources': {'Cadastral survey (amtliche Vermessung)': SOURCE}}, replace=True)
    print(f'{FOLDER}: {sum(p.stat().st_size for p in FOLDER.glob("*")) / 2**20:.1f} MB, the survey of {edition}', file=sys.stderr)


if __name__ == '__main__':
    main()
