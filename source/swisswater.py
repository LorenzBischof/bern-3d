"""The rivers' and streams' lines of swissTLM3D over the city's squares, into tiles/water/lines.json:
which way the water flows where the cadastral survey's ground says there is flowing water. The
lines are drawn the way the water flows (swissTLM3D's convention for its watercourses), so each
line's corners run downstream.

And the FOEN's ecomorphology of the same watercourses (Ökomorphologie Stufe F), into
tiles/water/ecomorphology.json: for each reach its bed's width; and the drops and the structures in
the bed with their height (weirs, ramps, sills), where the water falls.

And OpenStreetMap's weirs, dams and waterfalls (`waterway=weir`, `dam`, `waterfall`), into
tiles/water/weirs.json: a weir drawn as a line runs along its crest, which is where the water falls
over it; one drawn as a point is a drop across its watercourse, as the FOEN's are. The FOEN's layers
leave out reaches and some of the big weirs, OpenStreetMap has them. OpenStreetMap is read from
osm.py's extract.

    nix develop -c python3 source/swisswater.py

The squares are those of tiles/made/ground/, so run swissground.py first. The lines come from the
API of geo.admin.ch (its `identify` on the layer ch.swisstopo.swisstlm3d-gewaessernetz), a square of
1 km a request; a line through several squares is kept once, whole. Downloads are kept in
~/.cache/bern-3d/downloads."""
import json, sys, urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path

import osm
from swissdata import MADE, fetch, to_lv95, write_index

ROOT = Path(__file__).resolve().parent.parent
TILES = ROOT / 'tiles'
LAYER = 'ch.swisstopo.swisstlm3d-gewaessernetz'
ECO = 'ch.bafu.oekomorphologie-f_'   # its layers: abschnitte (reaches), bauwerke (structures), abstuerze (drops)
LIMIT = 200   # what one request is asked for at most; a square that reaches it is an error
FALLS = ('weir', 'dam', 'waterfall')   # OpenStreetMap's waterways where the water falls
SOURCES = {
    'swissTLM3D, Gewässernetz': {
        'url': 'https://www.swisstopo.admin.ch/en/landscape-model-swisstlm3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'FOEN, Ökomorphologie Stufe F (Abschnitte, Bauwerke, Abstürze)': {
        'url': 'https://opendata.swiss/de/dataset/okomorphologie-stufe-f-abschnitte',
        'licence': 'Open use, source required (opendata.swiss terms_by): Source: Federal Office for the Environment FOEN'},
    'OpenStreetMap (weirs, dams, waterfalls)': {'url': 'https://www.openstreetmap.org/copyright',
                                               'licence': '© OpenStreetMap contributors, ODbL'},
}
# The structures in the bed that hold the water up, so that it falls over them (the rest, bridges,
# culverts, fords, side intakes without a weir, are left out)
HOLDS = ('Stauwehr', 'Streichwehr', 'Tirolerwehr', 'Sohlrampe', 'Geschiebsperre', 'Talsperre')


def identify(layer, e, n, name):
    """The features of a layer of geo.admin.ch touching the square of 1 km whose south-west corner
    is at e, n km."""
    query = urllib.parse.urlencode({
        'geometryType': 'esriGeometryEnvelope', 'geometry': f'{e * 1000},{n * 1000},{e * 1000 + 1000},{n * 1000 + 1000}',
        'layers': f'all:{layer}', 'returnGeometry': 'true', 'sr': 2056, 'geometryFormat': 'geojson',
        'tolerance': 0, 'limit': LIMIT})
    found = json.loads(fetch(f'https://api3.geo.admin.ch/rest/services/api/MapServer/identify?{query}',
                             f'{name}-{e}-{n}.json').read_text())['results']
    if len(found) >= LIMIT:
        sys.exit(f'{layer} in {e}-{n}: {len(found)} features, the most one request gives; ask for smaller squares')
    return found


def square_lines(e, n):
    """The watercourses' lines touching the square."""
    return [f for f in identify(LAYER, e, n, 'tlm-water') if f['geometry']['type'] == 'MultiLineString']


def dm(x, y):
    """east, north in dm from the grid's origin in Bern, as small integers"""
    return [round((x - 2600000) * 10), round((y - 1200000) * 10)]


def ecomorphology(squares):
    """The reaches, drops and structures of the FOEN's ecomorphology over the squares, each once."""
    reaches, drops = {}, {}
    for name in squares:
        e, n = map(int, name.split('-'))
        for f in identify(ECO + 'abschnitte', e, n, 'eco-reaches'):
            p, lines = f['properties'], f['geometry']['coordinates']
            if f['geometry']['type'] == 'LineString':
                lines = [lines]
            for k, line in enumerate(lines):
                # the bed's width in m, None where it wasn't taken (the data's 0)
                reaches[f'{f["id"]}-{k}'] = {'width': p['gsbreite'] or None, 'line': [dm(x, y) for x, y in line]}
        for layer, kind, height in (('abstuerze', 'absttyp_de', 'absthoehe'), ('bauwerke', 'bauwtyp_de', 'bauwhoehe')):
            for f in identify(ECO + layer, e, n, f'eco-{layer}'):
                p = f['properties']
                what = (p[kind] or '').strip()
                if layer == 'bauwerke' and not what.startswith(HOLDS):
                    continue
                for x, y in [f['geometry']['coordinates']] if f['geometry']['type'] == 'Point' else f['geometry']['coordinates']:
                    # the height in m, None where it wasn't taken (the data's cm, 0)
                    drops[f'{layer}-{f["id"]}'] = {'kind': what if layer == 'bauwerke' else f'Absturz {what}'.strip(),
                                                   'height': p[height] / 100 if p[height] else None, 'at': dm(x, y)}
    return reaches, drops


def osm_falls(squares):
    """OpenStreetMap's weirs, dams and waterfalls touching the squares: {id: {kind, height (m or
    None), line}}, a point as a line of one corner."""
    xml = osm.only('falls', *(f'nw/waterway={k}' for k in FALLS))
    inside = {tuple(map(int, name.split('-'))) for name in squares}
    nodes, falls = {}, {}
    def height(tags):
        try:
            return float(tags.get('height', '').removesuffix(' m'))
        except ValueError:
            return None
    for el in ET.parse(xml).getroot():
        tags = {t.get('k'): t.get('v') for t in el.iter('tag')}
        if el.tag == 'node':
            nodes[el.get('id')] = to_lv95(float(el.get('lat')), float(el.get('lon')))
        line = ([nodes[el.get('id')]] if el.tag == 'node' else
                [nodes[n.get('ref')] for n in el.iter('nd') if n.get('ref') in nodes] if el.tag == 'way' else [])
        if tags.get('waterway') in FALLS and line and any((int(x // 1000), int(y // 1000)) in inside for x, y in line):
            falls[f'{el.tag}-{el.get("id")}'] = {'kind': tags['waterway'], 'height': height(tags), 'line': [dm(x, y) for x, y in line]}
    return falls


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    squares = sorted(p.stem for p in (MADE / 'ground').glob('*.bin'))
    if not squares:
        sys.exit('no squares in tiles/made/ground: run swissground.py first')
    lines = {}
    for name in squares:
        e, n = map(int, name.split('-'))
        for f in square_lines(e, n):
            for k, part in enumerate(f['geometry']['coordinates']):
                lines[f'{f["id"]}-{k}'] = {
                    'name': f['properties']['name'], 'gwl': f['properties']['gwl_nr'],
                    'line': [dm(x, y) for x, y in part]}
    out = TILES / 'water' / 'lines.json'
    out.parent.mkdir(parents=True, exist_ok=True)
    # one line to a watercourse, by id, so that a diff names those that changed
    rows = ',\n'.join(f' {json.dumps(k)}: {json.dumps(v, separators=(",", ":"), ensure_ascii=False)}'
                      for k, v in sorted(lines.items()))
    out.write_text('{\n' + rows + '\n}\n')
    reaches, drops = ecomorphology(squares)
    eco = TILES / 'water' / 'ecomorphology.json'
    eco.write_text('{\n "reaches": {\n' + ',\n'.join(f'  {json.dumps(k)}: {json.dumps(v, separators=(",", ":"), ensure_ascii=False)}'
                                               for k, v in sorted(reaches.items()))
                   + '\n },\n "drops": {\n' + ',\n'.join(f'  {json.dumps(k)}: {json.dumps(v, separators=(",", ":"), ensure_ascii=False)}'
                                                         for k, v in sorted(drops.items())) + '\n }\n}\n')
    print(f'{len(reaches)} reaches and {len(drops)} drops and structures, {eco.stat().st_size // 1024} KB', file=sys.stderr)
    falls = osm_falls(squares)
    weirs = TILES / 'water' / 'weirs.json'
    weirs.write_text('{\n' + ',\n'.join(f' {json.dumps(k)}: {json.dumps(v, separators=(",", ":"), ensure_ascii=False)}'
                                        for k, v in sorted(falls.items())) + '\n}\n')
    print(f'{len(falls)} of OpenStreetMap\'s weirs, dams and waterfalls, {weirs.stat().st_size // 1024} KB', file=sys.stderr)
    named = sorted({v['name'] for v in lines.values() if v['name']})
    print(f'{len(lines)} lines over {len(squares)} squares, {out.stat().st_size // 1024} KB; named: {", ".join(named)}',
          file=sys.stderr)
    write_index('water', {}, {'sources': SOURCES, 'file': 'water/lines.json',
                              'about': 'the watercourses\' lines, each corner in dm east and north of 2 600 000 / 1 200 000, downstream; '
                                       'ecomorphology.json: the FOEN\'s reaches (bed width in m) and drops (height in m), null where '
                                       'they weren\'t taken, in the same dm; '
                                       'weirs.json: OpenStreetMap\'s weirs, dams and waterfalls (height in m where tagged), in the same dm'},
                replace=True)


if __name__ == '__main__':
    main()
