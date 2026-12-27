"""A photo scan made light for the viewer, as photogrammetry models are for real-time use: the
scan simplified (MeshLab's quadric edge collapse), the simplified mesh unwrapped into one texture
(xatlas, which game engines and Blender's tools use), and the scan's colours baked into that texture
from its surface nearest each texel. For source/sculptures.py.

MeshLab's own unwrapping (its Voronoi atlas) was tried first: it hadn't finished one fountain of
16,000 triangles after 30 minutes (2026-12-23)."""
import io, sys, time

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree

QUALITY = 80  # of the WebP: as a JPEG of 85 looks, at two thirds its size
PADDING = 4   # texels each chart's colours are carried beyond its edge, so that mipmaps don't bleed


def simplify_and_unwrap(points, faces, count, size, density):
    """The mesh (points in m, faces) simplified to `count` triangles and unwrapped into a texture
    of size x size texels: (corners, faces, uv), the corners split where the atlas has a seam, uv in
    0..1 (v as bake takes it). `density(corners, faces)` gives each face of the simplified mesh a
    factor for its texels across, from a few (FACTORS): the atlas sizes charts by their area, and a
    fountain's basin and water would take most of it otherwise."""
    import pymeshlab
    import xatlas
    started = time.time()
    ms = pymeshlab.MeshSet()
    ms.add_mesh(pymeshlab.Mesh(vertex_matrix=points, face_matrix=faces.astype(np.int32)))
    ms.meshing_remove_duplicate_vertices()
    ms.meshing_remove_unreferenced_vertices()
    ms.meshing_decimation_quadric_edge_collapse(targetfacenum=int(count), preservenormal=True, preserveboundary=True,
                                                boundaryweight=2.0, planarquadric=True, qualitythr=0.4, autoclean=True)
    # the atlas needs a manifold mesh, which scans seldom are: what isn't is taken out or split,
    # until nothing is left to mend, and with it the specks of a few triangles
    for _ in range(5):
        ms.meshing_remove_duplicate_faces()
        ms.meshing_remove_null_faces()
        ms.meshing_repair_non_manifold_edges(method=0)
        ms.meshing_repair_non_manifold_vertices()
        ms.meshing_remove_connected_component_by_face_number(mincomponentsize=10)
        ms.meshing_remove_unreferenced_vertices()
        measures = ms.get_topological_measures()
        if not measures['non_two_manifold_edges'] and not measures['non_two_manifold_vertices']:
            break
    print(f'  simplified in {time.time() - started:.0f} s', file=sys.stderr, flush=True)
    started = time.time()
    m = ms.current_mesh()
    v, f = m.vertex_matrix(), m.face_matrix()
    factor = density(v, f)
    atlas = xatlas.Atlas()
    parts = [(f[factor == k], k) for k in np.unique(factor)]
    for part, scale in parts:
        atlas.add_mesh((v * scale).astype(np.float32), part.astype(np.uint32))
    pack = xatlas.PackOptions()
    pack.resolution, pack.padding, pack.bilinear = size, PADDING, True
    atlas.generate(xatlas.ChartOptions(), pack)
    corners, faces, uvs = [], [], []
    for i in range(len(parts)):
        corner, face, uv = atlas[i]
        faces.append(face.astype(np.int64) + sum(len(c) for c in corners))
        corners.append(v[corner])
        uvs.append(uv.astype(float))
    print(f'  unwrapped in {time.time() - started:.0f} s, {sum(atlas.get_mesh_chart_count(i) for i in range(len(parts)))} charts, '
          f'{atlas.utilization:.0%} of the texture used', file=sys.stderr, flush=True)
    if atlas.atlas_count != 1:
        raise ValueError(f'the atlas came in {atlas.atlas_count} textures')
    return np.concatenate(corners), np.concatenate(faces), np.concatenate(uvs)


def bake(corners, faces, uv, samples, colours, size):
    """The colours of the samples (points on the scan's surface, sRGB 0..1) nearest each texel of
    the triangles in uv: a size x size WebP's bytes, and the share of the texture used."""
    started = time.time()
    tree = cKDTree(samples)
    image = np.zeros((size, size, 3), np.float32)
    filled = np.zeros((size, size), bool)
    px = uv * size - 0.5          # texel centres at whole numbers
    a, b, c = px[faces[:, 0]], px[faces[:, 1]], px[faces[:, 2]]
    lo = np.floor(np.minimum(np.minimum(a, b), c)).astype(np.int64)
    hi = np.ceil(np.maximum(np.maximum(a, b), c)).astype(np.int64)
    span = hi - lo + 1
    # every texel of each triangle's box, as (triangle, x, y)
    count = span[:, 0] * span[:, 1]
    t = np.repeat(np.arange(len(faces)), count)
    k = np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count)
    xs, ys = lo[t, 0] + k % span[t, 0], lo[t, 1] + k // span[t, 0]
    d = (b[t, 1] - c[t, 1]) * (a[t, 0] - c[t, 0]) + (c[t, 0] - b[t, 0]) * (a[t, 1] - c[t, 1])
    with np.errstate(all='ignore'):
        wa = ((b[t, 1] - c[t, 1]) * (xs - c[t, 0]) + (c[t, 0] - b[t, 0]) * (ys - c[t, 1])) / d
        wb = ((c[t, 1] - a[t, 1]) * (xs - c[t, 0]) + (a[t, 0] - c[t, 0]) * (ys - c[t, 1])) / d
    wc = 1 - wa - wb
    # a texel whose centre is within some 0.7 texels of the triangle, so that edges are covered
    edge = np.maximum.reduce([np.hypot(*(a - b).T), np.hypot(*(b - c).T), np.hypot(*(c - a).T), np.ones(len(faces))])
    tol = 0.7 / edge[t]
    ok = (np.abs(d) > 1e-12) & (wa > -tol) & (wb > -tol) & (wc > -tol) & (xs >= 0) & (ys >= 0) & (xs < size) & (ys < size)
    t, xs, ys = t[ok], xs[ok], ys[ok]
    w = np.clip(np.c_[wa[ok], wb[ok], wc[ok]], 0, None)
    w /= w.sum(1, keepdims=True)
    points = np.einsum('nk,nkd->nd', w, corners[faces[t]])
    _, near = tree.query(points, 4, workers=-1)
    image[ys, xs] = colours[near].mean(1)
    filled[ys, xs] = True
    used = filled.mean()
    print(f'  baked in {time.time() - started:.0f} s', file=sys.stderr, flush=True)
    # each empty texel takes its nearest filled one's colour within PADDING, the rest the mean
    dist, (iy, ix) = ndimage.distance_transform_edt(~filled, return_indices=True)
    near = dist <= PADDING
    image[near] = image[iy[near], ix[near]]
    image[~near] = image[filled].mean(0)
    # uv's v runs up, an image's rows down
    out = io.BytesIO()
    Image.fromarray(np.round(image[::-1] * 255).clip(0, 255).astype(np.uint8)).save(out, 'WEBP', quality=QUALITY, method=6)
    return out.getvalue(), float(used)
