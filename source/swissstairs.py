"""The outdoor stairs of swissTLM3D over the city's squares, into tiles/stairs.json, for
source/swissground.py to fill in stairs that neither the cadastral survey nor OpenStreetMap has:
each stair's 3D centre line (TLM_STRASSE where KUNSTBAUTE is 'Treppe', 'Bruecke mit Treppe' or
'Unterfuehrung mit Treppe') with its road class (which gives its width).

    nix develop -c python3 source/swissstairs.py

Reads swissTLM3D directly from data.geo.admin.ch with GDAL range requests, as swisstunnels.py does."""
import itertools, json, math, subprocess, sys
from pathlib import Path

from swissdata import municipality, write_index

ROOT = Path(__file__).resolve().parent.parent
TILES = ROOT / 'tiles'
RELEASE = '2026-02'
ARCHIVE = (f'/vsizip//vsicurl/https://data.geo.admin.ch/ch.swisstopo.swisstlm3d/swisstlm3d_{RELEASE}/'
           f'swisstlm3d_{RELEASE}_2056_5728.shp.zip')
LAYER = 'TLM_STRASSEN/swissTLM3D_TLM_STRASSE.shp'
SOURCES = {
    f'swissTLM3D {RELEASE}, Strassen (Treppen)': {
        'url': 'https://www.swisstopo.admin.ch/en/landscape-model-swisstlm3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}


def fetch(layer, box, *options):
    """The features of a layer within `box` (LV95 m), with their 3D coordinates."""
    try:
        out = subprocess.run(
            ['ogr2ogr', '-q', '-dim', 'XYZ', '-f', 'GeoJSON', '/vsistdout/', f'{ARCHIVE}/{layer}',
             '-spat', *map(str, box), *options],
            check=True, capture_output=True).stdout
    except FileNotFoundError:
        sys.exit('no ogr2ogr: run this in `nix develop`')
    except subprocess.CalledProcessError as e:
        sys.exit(f'ogr2ogr could not read {layer}: {e.stderr.decode().strip()}')
    return json.loads(out)['features']


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    keys = set(municipality(351))
    box = (min(e for e, _ in keys) * 1000, min(n for _, n in keys) * 1000,
           max(e for e, _ in keys) * 1000 + 1000, max(n for _, n in keys) * 1000 + 1000)
    found = []
    for f in fetch(LAYER, box, '-where', "KUNSTBAUTE IN ('Treppe', 'Bruecke mit Treppe', 'Unterfuehrung mit Treppe')"):
        p, g = f['properties'], f['geometry']
        for part in ([g['coordinates']] if g['type'] == 'LineString' else g['coordinates']):
            if not any((int(x // 1000), int(y // 1000)) in keys for x, y, _ in part):
                continue
            found.append({
                'uuid': p['UUID'], 'kind': p['KUNSTBAUTE'], 'class': p['OBJEKTART'],
                'name': p.get('NAME') or p.get('STRNAME') or '',
                # east, north in dm from 2 600 000 / 1 200 000, height in cm, as tiles/tunnels.json
                'line': [[round((x - 2600000) * 10), round((y - 1200000) * 10), round(z * 100)] for x, y, z in part],
            })
    found.sort(key=lambda s: (s['kind'], s['uuid'], s['line'][0]))
    out = TILES / 'stairs.json'
    rows = ',\n'.join(' ' + json.dumps(s, separators=(',', ':'), ensure_ascii=False) for s in found)
    out.write_text('[\n' + rows + '\n]\n')
    length = sum(math.dist(a[:2], b[:2]) / 10 for s in found for a, b in itertools.pairwise(s['line']))
    print(f'{len(found)} stair lines, {length / 1000:.1f} km, {out.stat().st_size // 1024} KB', file=sys.stderr)
    write_index('stairs', {}, {'sources': SOURCES, 'file': 'stairs.json',
                               'about': "swissTLM3D's stair centre lines, each corner in dm east and north of "
                                        '2 600 000 / 1 200 000 and cm above the sea'},
                replace=True)


if __name__ == '__main__':
    main()
