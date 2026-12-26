"""The land round the city, coarse: heights every STEP m from swisstopo's swissALTIRegio, in
squares of SQUARE km on the LV95 grid, into tiles/region/, for every square within MARGIN km
of the squares of 1 km that the municipality touches, and their lines in tiles/index.json.

    nix develop -c python3 source/swissregion.py --bfs 351

The build (build/build.mjs) leaves out what lies on the city's own ground (tiles/made/ground),
which has every detail; this is what is seen beyond it, out to the hills on the horizon. The
height model is read over HTTP from its cloud-optimised GeoTIFF with GDAL, only the box needed."""
import argparse, hashlib, math, struct, subprocess, sys, tempfile
from pathlib import Path

import numpy as np

from swissdata import CACHE, municipality, write_index

ROOT = Path(__file__).resolve().parent.parent
TILES = ROOT / 'tiles'
DEM = 'https://data.geo.admin.ch/ch.swisstopo.swissaltiregio/swissaltiregio/swissaltiregio_2056_5728.tif'
STEP = 20       # m between heights
SQUARE = 4      # km, a file's square; on the grid of the build's quadtree (from 2 400 000 / 1 000 000)
MARGIN = 25     # km round the city's squares
SOURCES = {
    'swissALTIRegio': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swissaltiregio',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}
MAGIC, VERSION = b'CREG', 1


def read_box(box):
    """Heights (m) on the points every STEP m of the box (LV95 m, e0, n0, e1, n1, edges included),
    rows from south to north: the 10 m model averaged over STEP round each point."""
    e0, n0, e1, n1 = box
    with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
        tif, img = Path(tmp) / 'region.tif', Path(tmp) / 'region.img'
        # pixels of STEP whose middles are the points; then as ENVI, the raw floats and a header
        # (GDAL wrote neither ENVI nor EHdr straight from the server)
        subprocess.run(['gdal_translate', '-q', '--config', 'GDAL_DISABLE_READDIR_ON_OPEN', 'EMPTY_DIR',
                        '-projwin', *map(str, (e0 - STEP / 2, n1 + STEP / 2, e1 + STEP / 2, n0 - STEP / 2)),
                        '-tr', str(STEP), str(STEP), '-r', 'average', '-ot', 'Float32',
                        '/vsicurl/' + DEM, str(tif)], check=True)
        subprocess.run(['gdal_translate', '-q', '-of', 'ENVI', str(tif), str(img)], check=True)
        fields = dict(line.split('=', 1) for line in img.with_suffix('.hdr').read_text().splitlines() if '=' in line)
        fields = {k.strip(): v.strip() for k, v in fields.items()}
        rows, cols = int(fields['lines']), int(fields['samples'])
        z = np.fromfile(img, dtype='<f4' if fields['byte order'] == '0' else '>f4').reshape(rows, cols)
    if z.shape != ((n1 - n0) // STEP + 1, (e1 - e0) // STEP + 1):
        sys.exit(f'unexpected size of the height model\'s box: {z.shape}')
    if (z > 1e30).any() or np.isnan(z).any():
        sys.exit('the height model has no height in places of the box')
    return z[::-1]


def pack(z):
    """A square's file: the points' count along a side, the step, then the heights in dm above the
    sea (u16), rows from south to north, each from west to east, the edges in both squares that
    share them."""
    return MAGIC + struct.pack('<III', VERSION, z.shape[0], STEP) + np.round(z * 10).astype('<u2').tobytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--bfs', type=int, required=True)
    args = parser.parse_args()
    city = municipality(args.bfs)
    side = SQUARE * 1000
    # on the quadtree's grid, counted from 2 400 000 / 1 000 000
    lo = [math.floor(((min(c for c, _ in city) if k == 0 else min(c for _, c in city)) - MARGIN) / SQUARE) * SQUARE
          for k in (0, 1)]
    hi = [math.ceil(((max(c for c, _ in city) if k == 0 else max(c for _, c in city)) + 1 + MARGIN) / SQUARE) * SQUARE
          for k in (0, 1)]
    box = (lo[0] * 1000, lo[1] * 1000, hi[0] * 1000, hi[1] * 1000)
    print(f'the region: {box}', file=sys.stderr)
    z = read_box(box)
    per = side // STEP
    (TILES / 'region').mkdir(parents=True, exist_ok=True)
    for old in (TILES / 'region').glob('*.bin'):
        old.unlink()
    squares = {}
    for j in range((hi[1] - lo[1]) // SQUARE):
        for i in range((hi[0] - lo[0]) // SQUARE):
            name = f'{lo[0] + i * SQUARE}-{lo[1] + j * SQUARE}'
            data = pack(z[j * per:(j + 1) * per + 1, i * per:(i + 1) * per + 1])
            (TILES / 'region' / f'{name}.bin').write_bytes(data)
            squares[name] = {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
    write_index('region', squares, {'sources': SOURCES, 'edition': 'the current one, its cloud-optimised GeoTIFF',
                                     'step': STEP, 'square': SQUARE}, replace=True)
    print(f'{len(squares)} squares of {SQUARE} km', file=sys.stderr)


if __name__ == '__main__':
    main()
