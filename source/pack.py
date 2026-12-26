"""The format of the files of buildings, and of what is drawn like them: bridges, shelters, fountains, street
furniture, doors."""
import struct

MAGIC, VERSION = b'CBLD', 1
WALL, ROOF = 0, 1


def pack(buildings, corner):
    """The file of a square: its buildings, each with its corners in mm from the square's
    south-west corner (heights above the sea), in a fixed order so that a change to a building
    changes only its own bytes."""
    e0, n0 = corner
    out = [MAGIC, struct.pack('<II', VERSION, len(buildings))]
    for egid, surfaces, roof in buildings:
        corners, index, tris, kinds = {}, [], [], []
        for kind, poly in surfaces:
            if kind == 'GroundSurface':
                continue    # under the ground
            # swissBUILDINGS3D comes triangulated; fan anything that isn't
            for i in range(1, len(poly) - 1):
                tri = []
                for p in (poly[0], poly[i], poly[i + 1]):
                    key = (round((p[0] - e0) * 1000), round((p[1] - n0) * 1000), round(p[2] * 1000))
                    if key not in corners:
                        corners[key] = len(corners)
                        index.append(key)
                    tri.append(corners[key])
                tris.append(tri)
                kinds.append(ROOF if kind == 'RoofSurface' else WALL)
        r, g, b = roof or (0, 0, 0)
        out.append(struct.pack('<I4BII', egid, r, g, b, 1 if roof else 0, len(index), len(tris)))
        out.append(struct.pack(f'<{3 * len(index)}i', *[c for p in index for c in p]))
        out.append(struct.pack(f'<{3 * len(tris)}I', *[c for t in tris for c in t]))
        out.append(bytes(kinds) + b'\0' * (-len(kinds) % 4))
    return b''.join(out)


def unpack(path):
    """The buildings of a square's file (named by the square, E-N.bin): for each its EGID, its triangles'
    corners in LV95 m (n x 3 x 3) and their kinds (WALL or ROOF)."""
    import numpy as np

    data = path.read_bytes()
    if data[:4] != MAGIC or struct.unpack_from('<I', data, 4)[0] != VERSION:
        raise ValueError(f'{path}: not a file of buildings in version {VERSION}')
    e, n = map(int, path.stem.split('-'))
    count, at = struct.unpack_from('<I', data, 8)[0], 12
    for _ in range(count):
        egid, _, corners, triangles = struct.unpack_from('<IIII', data, at)
        at += 16
        points = np.frombuffer(data, '<i4', 3 * corners, at).reshape(-1, 3) / 1000 + (e * 1000, n * 1000, 0)
        at += 12 * corners
        index = np.frombuffer(data, '<u4', 3 * triangles, at).reshape(-1, 3)
        at += 12 * triangles
        yield egid, points[index], np.frombuffer(data, np.uint8, triangles, at)
        at += triangles + (-triangles & 3)
