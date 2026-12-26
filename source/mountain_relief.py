#!/usr/bin/env python3
"""Bake the far mountain relief from swisstopo swissALTIRegio and elevation profiles: a panorama of
the hills and mountains from 24 to 120 km, seen from the middle of the squares the municipality
of Bern touches, 1.6 m above the ground there. The viewer draws it by
direction alone, wherever in the city the eye is; from 24 km on, a few km either way hardly moves
a ridge."""
import argparse
import json
import math
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import urllib.parse
import urllib.request
import zlib

import numpy as np
from scipy.ndimage import map_coordinates

from swissdata import AGENT, CACHE, TILES, municipality, write_index

DEM = ('https://data.geo.admin.ch/ch.swisstopo.swissaltiregio/swissaltiregio/'
       'swissaltiregio_2056_5728.tif')
LICENCE = 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'
SOURCES = {
    'swissALTIRegio': {'url': 'https://www.swisstopo.admin.ch/en/height-model-swissaltiregio', 'licence': LICENCE},
    'Height profiles of geo.admin.ch': {
        'url': 'https://api3.geo.admin.ch/services/sdiservices.html#profile', 'licence': LICENCE},
}
HORIZON = 24000  # m: where the panorama starts; the land round the city fades into it
MAX_DISTANCE = 120000
EYE = 1.6  # m above the ground at the centre
GRID_STEP = 40
RAY_STEP = 80
WIDTH, HEIGHT = 4096, 256
LOW, HIGH = -0.065, 0.16  # elevation angles in radians


def city_centre():
    """The middle of the squares of 1 km the municipality touches, those the ground is made of."""
    squares = municipality(351, beside=False)
    return tuple((min(s[k] for s in squares) + max(s[k] for s in squares) + 1) * 500.0 for k in (0, 1))


def curvature_drop(distance):
    """How far the ground falls below the eye's horizontal with the earth's curve, less the air's
    refraction (k = 0.13), as for the land round the city."""
    return distance * distance / (2 * 6371000) * (1 - 0.13)


def download_grid(directory, centre):
    # Read the COG's 40 m overview only inside the panorama's bounds.
    west, south = (int(v // GRID_STEP) * GRID_STEP - MAX_DISTANCE - GRID_STEP for v in centre)
    east, north = west + 2 * (MAX_DISTANCE + 2 * GRID_STEP), south + 2 * (MAX_DISTANCE + 2 * GRID_STEP)
    tif, bil = directory / 'regio.tif', directory / 'regio.bil'
    subprocess.run([
        'gdal_translate', '--config', 'GDAL_DISABLE_READDIR_ON_OPEN', 'EMPTY_DIR',
        '-ovr', '0', '-projwin', *map(str, (west, north, east, south)),
        '-tr', str(GRID_STEP), str(GRID_STEP), '-ot', 'Float32',
        '/vsicurl/' + DEM, str(tif),
    ], check=True)
    subprocess.run(['gdal_translate', '-q', '-of', 'EHdr', str(tif), str(bil)], check=True)
    return bil


def sample_grid(path, east, north):
    fields = dict(line.lower().split() for line in path.with_suffix('.hdr').read_text().splitlines())
    shape = (int(fields['nrows']), int(fields['ncols']))
    dtype = '<f4' if fields['byteorder'] == 'i' else '>f4'
    heights = np.fromfile(path, dtype=dtype).reshape(shape)
    heights[heights >= float(fields['nodata']) * 0.99] = np.nan
    x = (east - float(fields['ulxmap'])) / float(fields['xdim'])
    y = (float(fields['ulymap']) - north) / float(fields['ydim'])
    return map_coordinates(heights, (y, x), order=1, cval=np.nan)


def profiles(origin):
    """The ground's height along a line from origin (LV95) every degree from north, from the height
    profile service of geo.admin.ch, as [[(distance m, height m), ...], ...]. The answers are cached
    together in one file."""
    path = CACHE / f'profiles-{round(origin[0])}-{round(origin[1])}-1.json'
    if path.exists():
        return list(json.loads(path.read_text()).values())
    out = {}
    for bearing in range(360):
        dx, dy = math.sin(math.radians(bearing)), math.cos(math.radians(bearing))
        line = []
        for start, end, points in ((300, 8000, 400), (8000, MAX_DISTANCE, 560)):
            geom = json.dumps({'type': 'LineString', 'coordinates': [
                [origin[0] + dx * start, origin[1] + dy * start], [origin[0] + dx * end, origin[1] + dy * end]]})
            url = ('https://api3.geo.admin.ch/rest/services/profile.json?sr=2056&nb_points=' + str(points)
                   + '&geom=' + urllib.parse.quote(geom))
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': AGENT})) as r:
                line += [(start + p['dist'], p['alts']['COMB']) for p in json.loads(r.read())]
        out[bearing] = line
        if bearing % 30 == 0:
            print(f'height profiles: {bearing}°', file=sys.stderr)
    CACHE.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out))
    return list(out.values())


def fallback_heights(centre, distance, bearings):
    radial = []
    for line in profiles(centre):
        d, h = np.array([(d, h) for d, h in line if h is not None]).T
        radial.append(np.interp(distance, d, h))
    return np.array([np.interp(bearings, np.arange(360), row, period=360) for row in np.array(radial).T])


def bake_relief(archive, centre):
    distance = np.arange(HORIZON, MAX_DISTANCE + 1, RAY_STEP)
    bearing = 2 * np.pi * (np.arange(WIDTH) + 0.5) / WIDTH
    east, north = np.sin(bearing), np.cos(bearing)
    r = distance[:, None]
    heights = sample_grid(archive, centre[0] + r * east, centre[1] + r * north)
    if not np.isfinite(heights).all():
        heights = np.where(np.isfinite(heights), heights, fallback_heights(centre, distance, np.degrees(bearing)))
    ground = float(sample_grid(archive, np.array([centre[0]]), np.array([centre[1]]))[0])
    if not np.isfinite(ground):
        raise SystemExit(f'no ground height at the centre {centre}')

    radial = np.gradient(heights, RAY_STEP, axis=0)
    tangential = (np.roll(heights, -1, axis=1) - np.roll(heights, 1, axis=1)) / (4 * np.pi * r / WIDTH)
    slope_east = radial * east + tangential * north
    slope_north = radial * north - tangential * east
    up = 1 / np.sqrt(1 + slope_east**2 + slope_north**2)
    angle = np.arctan2(heights - (ground + EYE) - curvature_drop(r), r)
    skyline = np.maximum.accumulate(angle, axis=0)
    pixel_angle = (HIGH - LOW) / HEIGHT
    elevation = HIGH - (np.arange(HEIGHT) + 0.5) * pixel_angle
    relief = np.empty((HEIGHT, WIDTH, 4), dtype=np.uint8)
    for x in range(WIDTH):
        hit = np.searchsorted(skyline[:, x], elevation)
        i = np.where(hit < len(distance), hit, np.argmax(angle[:, x]))
        snow = np.clip((heights[i, x] - 2400) / 650, 0, 1) * np.clip((up[i, x] - 0.45) / 0.45, 0, 1)
        # Store fractional coverage at the skyline to avoid stair steps on shallow ridges.
        coverage = np.clip(0.5 + (skyline[-1, x] - elevation) / (2 * pixel_angle), 0, 1)
        # The artificial inner rim has no slope face. Ease its normals and snow into
        # uniform haze so the live terrain can meet the panorama without vertical streaks.
        rim = np.clip((elevation - angle[0, x]) / 0.008, 0, 1)
        detail = rim * rim * (3 - 2 * rim)
        clarity = np.interp(distance[i], (24000, 120000), (0.92, 0.42))
        values = np.column_stack((0.5 - 0.5 * slope_east[i, x] * up[i, x] * detail,
                                  0.5 - 0.5 * slope_north[i, x] * up[i, x] * detail,
                                  snow * detail, coverage * (0.52 + detail * (clarity - 0.52))))
        relief[:, x] = np.round(values * 255)
    return relief, ground


def write_png(path, pixels):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

    # PNG's Sub filter compresses the gently varying normals better than raw rows.
    filtered = pixels.copy()
    filtered[:, 1:] = pixels[:, 1:] - pixels[:, :-1]
    scanlines = b''.join(b'\x01' + row.tobytes() for row in filtered)
    path.write_bytes(b'\x89PNG\r\n\x1a\n'
                     + chunk(b'IHDR', struct.pack('>IIBBBBB', WIDTH, HEIGHT, 8, 6, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(scanlines, 9)) + chunk(b'IEND', b''))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dem', type=Path, help='local Float32 EHdr grid with LV95 coordinates')
    parser.add_argument('--output', type=Path, default=TILES / 'mountain-relief.png')
    args = parser.parse_args()
    centre = city_centre()
    with TemporaryDirectory() as directory:
        grid = args.dem or download_grid(Path(directory), centre)
        relief, ground = bake_relief(grid, centre)
        write_png(args.output, relief)
    write_index('relief', {}, {
        'sources': SOURCES,
        'edition': 'the 40 m overview of its cloud-optimised GeoTIFF, height profiles of geo.admin.ch where it has gaps',
        'centre': [round(v) for v in centre], 'eye': round(ground + EYE, 1),
        'from': HORIZON, 'to': MAX_DISTANCE}, replace=True)
    print(f'seen from {centre[0]:.0f}, {centre[1]:.0f} at {ground + EYE:.1f} m: {args.output}')


if __name__ == '__main__':
    main()
