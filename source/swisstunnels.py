"""The road and railway tunnels of swissTLM3D over the city's squares, into tiles/tunnels.json, for
build/tunnels.mjs to draw their mouths: each tunnel's centre line with its heights (swissTLM3D's
lines are 3D: the road's or the track's own height, also inside) and what runs in it.

    nix develop -c python3 source/swisstunnels.py

The squares are those of tiles/made/ground/, so run swissground.py first. swissTLM3D is published only as
a whole (3.6 GB zipped as shapefiles); GDAL reads the two layers needed, TLM_STRASSE and
TLM_EISENBAHN, out of the archive on data.geo.admin.ch with range requests (some 20 s).
geo.admin.ch's `identify` (as swisswater.py uses) has neither the heights nor the structure
(KUNSTBAUTE). A line is taken where its KUNSTBAUTE is 'Tunnel' or an underpass ('Unterfuehrung'):
under a bridge the scan has, the build finds no mouth; under an embankment it is a short tunnel."""
import itertools, json, math, subprocess, sys
from pathlib import Path

from swissdata import MADE, write_index

ROOT = Path(__file__).resolve().parent.parent
TILES = ROOT / 'tiles'
RELEASE = '2026-02'
ARCHIVE = (f'/vsizip//vsicurl/https://data.geo.admin.ch/ch.swisstopo.swisstlm3d/swisstlm3d_{RELEASE}/'
           f'swisstlm3d_{RELEASE}_2056_5728.shp.zip')
LAYERS = {'TLM_STRASSEN/swissTLM3D_TLM_STRASSE.shp': 'road', 'TLM_OEV/swissTLM3D_TLM_EISENBAHN.shp': 'rail'}
SOURCES = {
    f'swissTLM3D {RELEASE}, Strassen und Eisenbahn': {
        'url': 'https://www.swisstopo.admin.ch/en/landscape-model-swisstlm3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}


def tunnels(layer, box):
    """The tunnels' features of a layer within the box (LV95 m), with their heights."""
    try:
        out = subprocess.run(['ogr2ogr', '-q', '-dim', 'XYZ', '-f', 'GeoJSON', '/vsistdout/', f'{ARCHIVE}/{layer}',
                              '-spat', *map(str, box), '-where', "KUNSTBAUTE IN ('Tunnel', 'Unterfuehrung', 'Unterfuehrung mit Treppe')"],
                             check=True, capture_output=True).stdout
    except FileNotFoundError:
        sys.exit('no ogr2ogr: run this in `nix develop`')
    except subprocess.CalledProcessError as e:
        sys.exit(f'ogr2ogr could not read {layer}: {e.stderr.decode().strip()}')
    return json.loads(out)['features']


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    squares = sorted(p.stem for p in (MADE / 'ground').glob('*.bin'))
    if not squares:
        sys.exit('no squares in tiles/made/ground: run swissground.py first')
    keys = [tuple(map(int, s.split('-'))) for s in squares]
    box = (min(e for e, _ in keys) * 1000, min(n for _, n in keys) * 1000,
           max(e for e, _ in keys) * 1000 + 1000, max(n for _, n in keys) * 1000 + 1000)
    inside = set(squares)
    found = []
    for layer, kind in LAYERS.items():
        for f in tunnels(layer, box):
            p, g = f['properties'], f['geometry']
            for part in ([g['coordinates']] if g['type'] == 'LineString' else g['coordinates']):
                # only the lines with a point in the city's squares
                if not any(f'{int(x // 1000)}-{int(y // 1000)}' in inside for x, y, _ in part):
                    continue
                found.append({
                    'uuid': p['UUID'], 'kind': kind, 'class': p['OBJEKTART'], 'name': p.get('NAME') or p.get('STRNAME') or '',
                    # east, north in dm from the grid's origin in Bern, height in cm, as small integers
                    'line': [[round((x - 2600000) * 10), round((y - 1200000) * 10), round(z * 100)] for x, y, z in part]})
    found.sort(key=lambda t: (t['kind'], t['uuid'], t['line'][0]))
    out = TILES / 'tunnels.json'
    rows = ',\n'.join(' ' + json.dumps(t, separators=(',', ':'), ensure_ascii=False) for t in found)
    out.write_text('[\n' + rows + '\n]\n')
    length = sum(math.dist(a[:2], b[:2]) / 10 for t in found for a, b in itertools.pairwise(t['line']))
    print(f'{len(found)} tunnel lines, {length / 1000:.1f} km, {out.stat().st_size // 1024} KB; named: '
          f'{", ".join(sorted({t["name"] for t in found if t["name"]}))}', file=sys.stderr)
    write_index('tunnels', {}, {'sources': SOURCES, 'file': 'tunnels.json',
                                'about': "the tunnels' centre lines, each corner in dm east and north of 2 600 000 / 1 200 000 and "
                                         'cm above the sea'},
                replace=True)


if __name__ == '__main__':
    main()
