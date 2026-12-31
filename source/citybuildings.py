"""The buildings of the City of Bern's 3D city model, for source/swissbuildings.py, which draws them in place of
swissBUILDINGS3D's: measured roofs to +-10 cm, with the dormers and chimneys from some 2 m on. Compared with
swissSURFACE3D's scan of 2023 on four squares, 73 to 89% of their roofs are within 0.3 m of it, against 50 to 65% of
swissBUILDINGS3D's.

Read from the city's I3S scene layer (i3s.py). It is made to be drawn from both sides: a triangle can be there twelve
times over, and in some quarters nearly half the walls are wound inwards. So each triangle is kept once and turned to
the side it is seen from, found with rays (`seen`). Counting the surfaces under a point doesn't tell inside from
outside, as the dormers and chimneys are solids of their own, some open, some reaching into each other. The slab under
each building is left out, as swissBUILDINGS3D's is.

The model ends at the municipality's border and has most canopies, platform roofs and the like in a layer of their own,
the shelters (bernshelters.py): the city's are open roofs, where swissBUILDINGS3D often has a box closed to the ground. A
building of swissBUILDINGS3D stays where the city's buildings and shelters cover less than COVERED of it in plan (`uncovered`)."""
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely
from embreex.mesh_construction import TriangleMesh
from embreex.rtcore_scene import EmbreeScene

from i3s import SERVER, features

LAYER = SERVER.format('StadtBern_Gebaeude_2023')
COVERED = 0.4   # the share of a building's plan
ROOF = 0.05     # the part of a normal that is up, from which a face is a roof's: a spire's or a mansard's is steep
UPWARDS = 0.5   # a roof faces up if from above it at least this part of what is seen from below is: below an eave the view is free too


def spread(lowest, count):
    """`count` directions spread evenly over the sphere, but for those whose part that is up is under `lowest`."""
    z, turn = np.linspace(lowest, 1, count), np.pi * (1 + 5 ** 0.5) * np.arange(count)
    return np.stack([np.cos(turn) * np.sqrt(1 - z ** 2), np.sin(turn) * np.sqrt(1 - z ** 2), z], 1).astype(np.float32)


# from 30 degrees below level to straight up: from inside, the slab closes what is below
DIRECTIONS = spread(-0.5, 64)
# where on a triangle to look from, as a part of it may be hidden: its middle, and 50 and 85% of the way to each corner
PLACES = np.concatenate([np.full((1, 3), 1 / 3), *(np.eye(3) * s + (1 - s) / 3 for s in (0.5, 0.85))])
SOURCE = {
    'url': 'https://map.bern.ch/geoportal/#/produkt/3D_Stadtmodell',
    'licence': 'Geodaten Stadt Bern: Freie Nutzung. Quellenangabe ist Pflicht (free use, the source must be named)'}


def once(tris):
    """The triangles each once, whichever way it is wound, without those that are no more than a line at a mm."""
    k = np.round(tris * 1000).astype(np.int64)
    _, ids = np.unique(k.reshape(-1, 3), axis=0, return_inverse=True)
    ids = ids.reshape(-1, 3)
    line = (ids[:, 0] == ids[:, 1]) | (ids[:, 1] == ids[:, 2]) | (ids[:, 0] == ids[:, 2])
    _, first = np.unique(np.sort(ids, 1), axis=0, return_index=True)
    keep = np.sort(first[~line[first]])
    return tris[keep]


def normals(tris):
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    return n / np.maximum(np.linalg.norm(n, axis=1), 1e-12)[:, None]


def seen(tris, directions=DIRECTIONS):
    """For each triangle and either side of it, the one it is wound to and the other, how much of the sky and the
    surroundings is seen from it past the building: the share of the `directions` on that side, where on it that is most."""
    n = normals(tris)
    middle, scene = tris.mean((0, 1)), EmbreeScene()   # in m from the middle, as Embree takes 32-bit floats
    TriangleMesh(scene, (tris - middle).astype(np.float32))
    ahead, share = n @ directions.T, np.zeros((len(tris), 2))
    for k, side in enumerate((1, -1)):
        t, d = np.nonzero(side * ahead > 0.05)
        rays = np.maximum(np.bincount(t, minlength=len(tris)), 1)
        for place in PLACES:
            start = (place @ tris - middle + side * 0.01 * n)[t]
            free = scene.run(start.astype(np.float32), directions[d], query='OCCLUDED') == -1
            share[:, k] = np.maximum(share[:, k], np.bincount(t, free, len(tris)) / rays)
    return share


def outward(tris):
    """The triangles wound outwards: a wall's to the side from which more is seen, and so a roof's, but upwards where
    it is nearly as much (UPWARDS)."""
    up = normals(tris)[:, 2]
    tris = np.where((up < -ROOF)[:, None, None], tris[:, ::-1], tris)
    share = seen(tris)
    turned = share[:, 0] < np.where(np.abs(up) > ROOF, UPWARDS, 1) * share[:, 1]
    return np.where(turned[:, None, None], tris[:, ::-1], tris)


def without_slab(tris):
    """The triangles without those that face down at the building's lowest point."""
    n = normals(tris)
    return tris[(n[:, 2] > -0.9) | (tris[..., 2].min(1) > tris[..., 2].min() + 0.01)]


def cleaned(tris):
    """A building's triangles as they are to be drawn."""
    tris = once(tris)
    return without_slab(outward(tris)) if len(tris) else tris


def plan(tris):
    """What a building covers, seen from above."""
    n = normals(tris)
    flat = tris[np.abs(n[:, 2]) > ROOF][..., :2]
    return shapely.union_all(shapely.polygons(flat)) if len(flat) else shapely.Polygon()


def city_buildings():
    """The layer's version and [(EGID or 0, triangles (n, 3, 3) in LV95 m), ...]."""
    version, found = features(LAYER, 'bern-gebaeude', 'U_EGID')
    with ProcessPoolExecutor() as pool:
        done = pool.map(cleaned, [tris for *_, tris in found], chunksize=20)
        return version, [(int(egid) if egid.isdigit() else 0, tris) for (_, egid, _), tris in zip(found, done) if len(tris)]


def uncovered(buildings, city):
    """Which of the buildings (triangles) the city's cover less than COVERED of."""
    with ProcessPoolExecutor() as pool:
        theirs = list(pool.map(plan, city, chunksize=20))
        own = list(pool.map(plan, buildings, chunksize=20))
    tree, out = shapely.STRtree(theirs), []
    for area in own:
        on = shapely.union_all([theirs[i] for i in tree.query(area, 'intersects')])
        out.append(area.intersection(on).area < COVERED * area.area)
    return out


def surfaces(tris):
    """The triangles as swissbuildings.py has a building's surfaces: its roofs and its walls."""
    up, corners = normals(tris)[:, 2] > ROOF, {}   # each corner is kept once, as swissbuildings.py does
    return [('RoofSurface' if u else 'WallSurface', [corners.setdefault(p, p) for p in map(tuple, t)]) for t, u in zip(tris.tolist(), up)]
