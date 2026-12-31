"""Walls that two sources both draw, one just in front of the other: the city's or swissBUILDINGS3D's model (with the
shelters and structures), the ground's upright faces (ground_walls.py) and the barriers on it (barriers.py). Each
measured the same wall some decimetres apart, and the front one shows as a strip, a ragged edge or flicker on the other.

barriers.py leaves out what the model has (Wall.modelled) and checks the result here. By hand, for the whole city or some squares:

    nix develop .#data -c python3 source/doubled_walls.py [2600-1199 ...]"""
import sys
from collections import Counter

import numpy as np
from embreex.mesh_construction import TriangleMesh
from embreex.rtcore_scene import EmbreeScene

from pack import unpack
from swissdata import MADE, TILES

DEEP = 1.0      # m from a wall's face to the model's behind it
ALIKE = 0.8     # the cosine between the two
APART = 0.5     # m between the points looked at on a face
STEEP = 0.5     # the part of a normal that is up, less in a wall
MOST = {'the ground': 0.03, 'barriers': 0.02}   # the share that may be: it was 1.4% and 0.6% when each wall came to be drawn once


def steep(triangles):
    """The upright and steep ones of the triangles (n x 3 x 3), their unit normals, and which they are."""
    triangles = np.asarray(triangles, float).reshape(-1, 3, 3)
    normals = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    size = np.linalg.norm(normals, axis=1)
    which = np.flatnonzero((size > 1e-6) & (np.abs(normals[:, 2]) < STEEP * size))
    return triangles[which], normals[which] / size[which, None], which


class Model:
    """The faces of the model's walls."""

    def __init__(self, triangles):
        self.triangles, self.normals, _ = steep(triangles)
        self.scene = None
        if len(self.triangles):
            self.origin = self.triangles[:, 0].mean(0)   # embree has 32-bit floats
            self.scene = EmbreeScene()
            TriangleMesh(self.scene, (self.triangles - self.origin).astype(np.float32))

    def hits(self, points, ways):
        """How far it is from the points to the first face along the ways, and the cosine between that and the way."""
        found = self.scene.run((points - self.origin).astype(np.float32), ways.astype(np.float32), output=True)
        hit = found['primID'] >= 0
        far, cosine = np.full(len(points), np.inf), np.zeros(len(points))
        far[hit] = found['tfar'][hit]
        cosine[hit] = (self.normals[found['primID'][hit]] * ways[hit]).sum(1)
        return far, cosine

    def doubled(self, triangles):
        """Of the triangles the area that is steep, and how much of that has a face of the model's close behind it."""
        faces, normals, which = steep(triangles)
        area, double = np.zeros(len(triangles)), np.zeros(len(triangles))
        if not len(faces) or self.scene is None:
            return area, double
        size = np.linalg.norm(np.cross(faces[:, 1] - faces[:, 0], faces[:, 2] - faces[:, 0]), axis=1) / 2
        longest = np.linalg.norm(faces - np.roll(faces, 1, 1), axis=2).max(1)
        rows = np.clip(np.ceil(longest / APART).astype(int), 1, 40)
        points, of = [], []
        for m in np.unique(rows):
            j, i = np.mgrid[0:m, 0:m][:, *np.nonzero(np.add.outer(np.arange(m), np.arange(m)) < m)]
            weights = np.column_stack([i + 1 / 3, j + 1 / 3, m - i - j - 2 / 3]) / m
            here = np.flatnonzero(rows == m)
            points.append(np.einsum('pk,tkc->tpc', weights, faces[here]).reshape(-1, 3))
            of.append(np.repeat(here, len(weights)))
        points, of = np.concatenate(points), np.concatenate(of)
        n = normals[of] * (1, 1, 0)
        n /= np.linalg.norm(n, axis=1)[:, None]
        far, cosine = self.hits(points + 0.01 * n, -n)
        behind = (far < DEEP) & (cosine < -ALIKE)   # it faces the same way
        ahead, back = self.hits(points + 0.01 * n, n)
        hidden = np.isfinite(ahead) & (back > 0)    # within the model
        part = np.bincount(of, behind & ~hidden, len(faces)) / np.bincount(of, minlength=len(faces))
        area[which], double[which] = size, size * part
        return area, double


def check(ground, asked=()):
    """Prints how much of the walls is doubled in the squares of the ground (city_ground.Ground) made, all or those `asked`, with
    the places that have most, and stops if it is more than MOST."""
    total, places = Counter(), []
    for (e, n), (corners, triangles, _) in ground.squares.items():
        name = f'{e}-{n}'
        if asked and name not in asked:
            continue
        there = lambda *folders: np.concatenate([np.zeros((0, 3, 3))] + [t for folder in folders if (folder / f'{name}.bin').exists()
                                                                         for _, t, _ in unpack(folder / f'{name}.bin')])
        model = Model(there(MADE / 'buildings', TILES / 'shelters', MADE / 'structures'))
        cells = Counter()
        for kind, faces in (('the ground', corners[triangles] + (e * 1000, n * 1000, 0)), ('barriers', there(MADE / 'barriers'))):
            area, double = model.doubled(faces)
            total[kind] += area.sum()
            total[kind, 'doubled'] += double.sum()
            for face, d in zip(faces[double > 0], double[double > 0]):
                cells[tuple((face[:, :2].mean(0) // 10 * 10).astype(int).tolist())] += d
        places += [(round(d), *cell) for cell, d in cells.items()]
    share = {kind: total[kind, 'doubled'] / max(total[kind], 1) for kind in MOST}
    print('walls just in front of a wall of the model: ' + ', '.join(f'{total[k, "doubled"]:.0f} of {total[k]:.0f} m² ({s:.1%}) of {k}' for k, s in share.items())
          + f'; most, m² in 10 m from (east, north): {sorted(places, reverse=True)[:8]}', flush=True)
    if any(share[kind] > most for kind, most in MOST.items()):
        sys.exit('two sources draw the same walls (source/doubled_walls.py)')


def main():
    from city_ground import Ground
    check(Ground(MADE / 'ground'), sys.argv[1:])


if __name__ == '__main__':
    main()
