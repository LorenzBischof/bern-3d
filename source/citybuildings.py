"""The buildings of the City of Bern's 3D city model, for source/swissbuildings.py, which draws them in place of
swissBUILDINGS3D's: measured roofs to +-10 cm, with the dormers and chimneys from some 2 m on. Compared with
swissSURFACE3D's scan of 2023 on four squares, 73 to 89% of their roofs are within 0.3 m of it, against 50 to 65% of
swissBUILDINGS3D's.

Read from the city's I3S scene layer (i3s.py). It is made to be drawn from both sides: a triangle can be there twelve
times over, and in some quarters nearly half the walls are wound inwards. So each triangle is kept once, and each
connected patch is turned the way that most of it, where it can be told, faces outwards. The slab under each building
is left out, as swissBUILDINGS3D's is.

The model ends at the municipality's border and leaves out most canopies, platform roofs and the like. A building of
swissBUILDINGS3D stays where the city's cover less than COVERED of it in plan (`uncovered`)."""
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely

from i3s import SERVER, features

LAYER = SERVER.format('StadtBern_Gebaeude_2023')
COVERED = 0.4   # the share of a building's plan
ROOF = 0.05     # the part of a normal that is up, from which a face is a roof's: a spire's or a mansard's is steep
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
    return tris[keep], ids[keep]


def crossings(points, tris):
    """For each point, which triangles are over or under it, and at what height."""
    a, b, c = tris[:, 0], tris[:, 1], tris[:, 2]
    d = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])
    ok = np.abs(d) > 1e-9
    a, b, c, d = a[ok], b[ok], c[ok], d[ok]
    x, y = points[:, None, 0] - a[None, :, 0], points[:, None, 1] - a[None, :, 1]
    u = (x * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * y) / d
    v = ((b[:, 0] - a[:, 0]) * y - x * (b[:, 1] - a[:, 1])) / d
    return (u >= 0) & (v >= 0) & (u + v <= 1), a[:, 2] + u * (b[:, 2] - a[:, 2]) + v * (c[:, 2] - a[:, 2])


def normals(tris):
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    length = np.linalg.norm(n, axis=1)
    return n / np.maximum(length, 1e-12)[:, None], length / 2


def votes(tris):
    """For each triangle its area if it certainly faces out, minus that if it faces in, 0 where it can't be told:
    the highest surface at its place faces up, the lowest down, and inside a building the number of surfaces under a
    point is odd (its slab), also below an eave."""
    n, area = normals(tris)
    out, middle = np.zeros(len(tris)), tris.mean(1)
    flat = np.abs(n[:, 2]) > ROOF
    hit, h = crossings(middle[flat], tris)
    z = middle[flat][:, 2]
    up = np.where(hit, h, -np.inf).max(1, initial=-np.inf) <= z + 0.02   # so is a single sheet over nothing: a roof
    down = np.where(hit, h, np.inf).min(1, initial=np.inf) >= z - 0.02
    out[flat] = np.where(up, 1, np.where(down, -1, 0)) * np.sign(n[flat, 2]) * area[flat]

    def inside(points):
        hit, h = crossings(points, tris)
        return (hit & (h < points[:, 2:3])).sum(1) % 2
    out[~flat] = (inside(middle[~flat] - 0.03 * n[~flat]) - inside(middle[~flat] + 0.03 * n[~flat])) * area[~flat]
    return out


def outward(tris, ids):
    """The triangles wound outwards: those joined at an edge that only the two share go the same way round, and each
    such patch the way that votes() has for most of it."""
    edges = defaultdict(list)
    for t, (a, b, c) in enumerate(ids.tolist()):
        for p, q in ((a, b), (b, c), (c, a)):
            edges[min(p, q), max(p, q)].append((t, p < q))
    beside = defaultdict(list)
    for pair in edges.values():
        if len(pair) == 2 and pair[0][0] != pair[1][0]:
            (s, x), (t, y) = pair
            beside[s].append((t, x == y))
            beside[t].append((s, x == y))
    vote, turned, seen = votes(tris), np.zeros(len(tris), bool), np.zeros(len(tris), bool)
    for start in range(len(tris)):
        if seen[start]:
            continue
        patch, seen[start] = [start], True
        for t in patch:
            for o, against in beside[t]:
                if not seen[o]:
                    seen[o], turned[o] = True, turned[t] ^ against
                    patch.append(o)
        patch = np.array(patch)
        if (vote[patch] * np.where(turned[patch], -1, 1)).sum() < 0:
            turned[patch] ^= True
    # where a patch is joined wrongly somewhere, what can be told for certain goes first
    turned = np.where(vote != 0, vote < 0, turned)
    return np.where(turned[:, None, None], tris[:, ::-1], tris)


def without_slab(tris):
    """The triangles without those that face down at the building's lowest point."""
    n, _ = normals(tris)
    return tris[(n[:, 2] > -0.9) | (tris[..., 2].min(1) > tris[..., 2].min(initial=np.inf) + 0.01)]


def cleaned(tris):
    """A building's triangles as they are to be drawn."""
    return without_slab(outward(*once(tris)))


def plan(tris):
    """What a building covers, seen from above."""
    n, _ = normals(tris)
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
    up, corners = normals(tris)[0][:, 2] > ROOF, {}   # each corner is kept once, as swissbuildings.py does
    return [('RoofSurface' if u else 'WallSurface', [corners.setdefault(p, p) for p in map(tuple, t)]) for t, u in zip(tris.tolist(), up)]
