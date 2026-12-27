"""The files of tiles/sculptures/ (made by sculptures.py), written and read: a photo scan placed where it stands,
with its texture, and the ground it was scanned on, which swissground.py takes over.

Each file: 'CSCL', uint32 VERSION, uint32 length of a JSON head (name, origin in LV95 m, counts, the texture's length
in bytes, the count of ground cells, the survey's outlines it stands for and its feet, each a ring [[east, north],
...] from the origin), the head padded to 4 bytes; then per corner int32 east, north, height in mm from the origin
(the height from 0, above the sea), int8 normal (x east, y north, z up, times 127), uint8 RGB (sRGB) and uint16 u, v
(glTF's: v down, times 65535), padded to 4 bytes; then uint32 triangles, counter-clockwise from outside; then the
texture, a WebP, padded to 4 bytes; then the scan's own ground, int32 east, north, height in mm from the origin for
each cell. build/build.mjs reads them too."""
import json, struct, sys
from pathlib import Path

import numpy as np
import shapely

FOLDER = Path(__file__).resolve().parent.parent / 'tiles' / 'sculptures'
VERSION = 4
CORNER = np.dtype([('p', '<i4', 3), ('n', 'i1', 3), ('c', 'u1', 3), ('t', '<u2', 2)])


def pad(data):
    return data + b'\0' * (-len(data) & 3)


def write(path, head, position, normal, colour, uv, triangles, texture, cells):
    """`head`: name, origin (east, north), outline and feet (rings from the origin); position and cells in LV95 m."""
    origin = head['origin']
    head = {**head, 'corners': len(position), 'triangles': len(triangles), 'texture': len(texture), 'ground': len(cells)}
    text = json.dumps(head, ensure_ascii=False).encode()
    text += b' ' * (-len(text) & 3)
    corners = np.zeros(len(position), CORNER)
    corners['p'] = np.round((position - (*origin, 0)) * 1000)
    corners['n'] = np.round(normal * 127)
    corners['c'] = colour
    corners['t'] = np.round(np.c_[uv[:, 0], 1 - uv[:, 1]].clip(0, 1) * 65535)
    data = (b'CSCL' + struct.pack('<II', VERSION, len(text)) + text + pad(corners.tobytes())
            + triangles.astype('<u4').tobytes() + pad(texture)
            + np.round((cells - (*origin, 0)) * 1000).astype('<i4').tobytes())
    path.write_bytes(data)
    return data


def read_head(data, path):
    version, length = struct.unpack('<II', data[4:12])
    if data[:4] != b'CSCL' or version != VERSION:
        sys.exit(f'{path}: not a sculpture file of version {VERSION}: make it again (source/sculptures.py)')
    return json.loads(data[12:12 + length]), 12 + length


def read_ground(box, margin=100):
    """The scans' own ground and feet near an LV95 box (e0, n0, e1, n1), for swissground.py: (cells as an (n, 3) array
    of east, north, height, the feet as one shapely geometry)."""
    cells, feet = [np.zeros((0, 3))], []
    for path in sorted(FOLDER.glob('*.bin')):
        data = path.read_bytes()
        head, at = read_head(data, path)
        e, n = head['origin']
        if not (box[0] - margin < e < box[2] + margin and box[1] - margin < n < box[3] + margin):
            continue
        at += CORNER.itemsize * head['corners']
        at += (-at & 3) + 12 * head['triangles'] + head['texture']
        at += -at & 3
        cells.append(np.frombuffer(data, '<i4', 3 * head['ground'], at).reshape(-1, 3) / 1000 + (e, n, 0))
        feet += [shapely.Polygon(np.array(ring) + (e, n)) for ring in head['feet']]
    return np.concatenate(cells), shapely.union_all(feet)
