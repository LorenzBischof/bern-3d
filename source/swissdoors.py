"""The buildings' front doors, where the official address directory has an entrance, on the wall
of the building closest to it: tiles/made/doors/, one file a square of 1 km (the
building's, tiles/made/buildings), in the buildings' format (pack.py), the parts of the doors
of a building as three entries with its EGID (frame, leaf and handle, each its colour on all its
faces), so that the viewer leaves them out with the building. Build tiles/made/buildings and
tiles/made/ground first.

    nix develop -c python3 source/swissdoors.py

The official building address directory (amtliches Gebäudeadressverzeichnis, swisstopo, one file
for Switzerland, about 140 MB zipped) has each address's entrance point with its building's EGID;
the federal register (GWR) defines it as the entrance's reference point, which can lie inside the
outline. A door is placed on the building's wall nearest to that point, within REACH, of those that come down to the ground, where one
wall is clearly the nearest (the next more than AMBIGUOUS further) and the whole door fits on it;
two doors of a building at least a door's width apart. It starts at the ground in front of it or
the wall's foot, whichever is higher. Its size (1.06 m by 2.15 m), how far it stands out of the
wall (a few cm, so that it isn't lost in the wall) and its colours are a likeness, the same
everywhere: the directory says nothing of them."""
import csv, hashlib, io, math, sys, zipfile
from collections import defaultdict

import numpy as np
from shapely.geometry import Polygon, box as rectangle
from shapely.ops import unary_union

from citybuildings import SOURCE as CITY
from city_ground import Ground
from pack import WALL, pack, unpack
from swissdata import MADE, fetch, write_index

ADDRESSES = ('https://data.geo.admin.ch/ch.swisstopo.amtliches-gebaeudeadressverzeichnis/'
             'amtliches-gebaeudeadressverzeichnis_ch/amtliches-gebaeudeadressverzeichnis_ch_2056.csv.zip')
REACH = 2.0          # m from the entrance point to the wall
FOOT = 1.5           # m over the ground that a door's wall starts at most: not a dormer's front, nor one over an entrance
AMBIGUOUS = 0.25     # m: a second wall this much further or less, and it isn't clear which
WIDTH, HEIGHT = 1.06, 2.15   # m, the door's opening with its frame (a usual size)
FRAME, LEAF, HANDLE = (151, 143, 128), (86, 77, 66), (184, 177, 158)
SOURCES = {
    'Official building address directory (amtliches Gebäudeadressverzeichnis)': {
        'url': 'https://www.swisstopo.admin.ch/en/official-directory-of-building-addresses',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    '3D-Stadtmodell der Stadt Bern, Gebäude (the walls, tiles/made/buildings)': CITY,
    'swissBUILDINGS3D 3.0 (the walls the city\'s model lacks)': {
        'url': 'https://www.swisstopo.admin.ch/en/landscape-model-swissbuildings3d-3-0',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}


def entrances(box):
    """The directory's entrance points in an LV95 box, by EGID."""
    points = defaultdict(set)
    e0, n0, e1, n1 = box
    with zipfile.ZipFile(fetch(ADDRESSES, 'official-addresses-2056.csv.zip')) as z:
        member, = (name for name in z.namelist() if name.endswith('.csv'))
        with io.TextIOWrapper(z.open(member), encoding='utf-8-sig') as source:
            for row in csv.DictReader(source, delimiter=';'):
                if row['ADR_STATUS'] != 'real' or not all(row[k] for k in ('BDG_EGID', 'ADR_EASTING', 'ADR_NORTHING')):
                    continue
                e, n = float(row['ADR_EASTING']), float(row['ADR_NORTHING'])
                if e0 <= e <= e1 and n0 <= n <= n1:
                    points[int(row['BDG_EGID'])].add((e, n))
    return points


def walls(triangles):
    """The building's walls as (a corner, normal, triangles); coplanar triangles are one wall, so
    that a door can span them."""
    out = []
    for t in triangles:
        ax, ay, az = (t[1][k] - t[0][k] for k in range(3))
        bx, by, bz = (t[2][k] - t[0][k] for k in range(3))
        nx, ny, nz = ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx
        length = math.sqrt(nx * nx + ny * ny + nz * nz)
        if length < 1e-9:
            continue
        nx, ny, nz = nx / length, ny / length, nz / length
        if abs(nz) > 0.03:
            continue
        # in local metres: rounding normals and projecting absolute LV95 coordinates split nearly
        # coplanar triangles
        for origin, normal, group in out:
            ex, ey, ez = normal
            if (nx * ex + ny * ey + nz * ez > 0.9999 and
                    all(abs(ex * (p[0] - origin[0]) + ey * (p[1] - origin[1]) + ez * (p[2] - origin[2])) < 0.03 for p in t)):
                group.append(t)
                break
        else:
            out.append((t[0], (nx, ny, nz), [t]))
    return out


def doors(triangles, points, ground):
    """The doors of a building at its entrance points: {colour: [surface]}, and how many."""
    faces = []
    for (e, n, z), (nx, ny, nz), group in walls(triangles):
        length = math.hypot(nx, ny)
        nx, ny = nx / length, ny / length
        dx, dy = -ny, nx
        shape = unary_union([Polygon([(dx * (x - e) + dy * (y - n), h - z) for x, y, h in tri]) for tri in group])
        faces.append((e, n, z, nx, ny, nz / length, dx, dy, shape))
    parts, placed = defaultdict(list), []
    for east, north in sorted(points):
        candidates = []
        for face in faces:
            e, n, z, nx, ny, slope, dx, dy, shape = face
            u = dx * (east - e) + dy * (north - n)
            if not shape.bounds[0] <= u <= shape.bounds[2]:
                continue
            x, y = e + dx * u, n + dy * u
            distance = abs(nx * (east - x) + ny * (north - y))
            if distance <= REACH:
                foot = ground.heights(np.array([(x + nx * 0.15, y + ny * 0.15)]))[0] - z
                if shape.bounds[1] < foot + FOOT:
                    candidates.append((distance, u, x, y, foot, face))
        candidates.sort(key=lambda c: c[0])
        if not candidates or (len(candidates) > 1 and candidates[1][0] - candidates[0][0] < AMBIGUOUS):
            continue
        _, u, x, y, foot, (e, n, z, nx, ny, slope, dx, dy, shape) = candidates[0]
        h = max(shape.bounds[1], foot)
        if not shape.buffer(0.02).covers(rectangle(u - WIDTH / 2, h, u + WIDTH / 2, h + HEIGHT)):
            continue
        if any(math.hypot(x - px, y - py) < WIDTH for px, py in placed):
            continue
        placed.append((x, y))

        def panel(left, bottom, right, top, out, colour):
            parts[colour].append(('RoofSurface', [(e + dx * a + nx * (out - slope * b), n + dy * a + ny * (out - slope * b), z + b)
                                                  for a, b in ((left, bottom), (right, bottom), (right, top), (left, top))]))

        panel(u - WIDTH / 2, h, u + WIDTH / 2, h + HEIGHT, 0.04, FRAME)
        panel(u - 0.46, h + 0.03, u + 0.46, h + 2.08, 0.06, LEAF)
        panel(u + 0.30, h + 0.99, u + 0.42, h + 1.03, 0.08, HANDLE)
    return parts, len(placed)


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    files = sorted((MADE / 'buildings').glob('*.bin'))
    ground = Ground(MADE / 'ground')
    if not files or not ground.squares:
        sys.exit('no tiles/made/buildings or tiles/made/ground: make them first (docs/updating-data.md)')
    names = [tuple(map(int, f.stem.split('-'))) for f in files]
    box = (min(e for e, _ in names) * 1000 - REACH, min(n for _, n in names) * 1000 - REACH,
           (max(e for e, _ in names) + 1) * 1000 + REACH, (max(n for _, n in names) + 1) * 1000 + REACH)
    points = entrances(box)
    print(f'{sum(map(len, points.values()))} entrance points of {len(points)} buildings', file=sys.stderr)
    folder = MADE / 'doors'
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob('*.bin'):
        old.unlink()
    done, total, tried = {}, 0, 0
    for path in files:
        entries, count = [], 0
        for egid, triangles, kinds in unpack(path):
            if not egid or egid not in points:
                continue
            tried += len(points[egid])
            parts, n = doors(triangles[kinds == WALL].tolist(), points[egid], ground)
            count += n
            entries += [(egid, surfaces, colour) for colour, surfaces in sorted(parts.items())]
        if not entries:
            continue
        e, n = map(int, path.stem.split('-'))
        data = pack(entries, (e * 1000, n * 1000))
        (folder / path.name).write_bytes(data)
        done[path.stem] = {'doors': count, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
        total += count
        print(f'{path.stem}: {count} doors', file=sys.stderr)
    print(f'{total} doors of {tried} entrance points', file=sys.stderr)
    write_index('doors', done, {'sources': SOURCES}, replace=True)


if __name__ == '__main__':
    main()
