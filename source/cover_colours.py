"""The colour of each kind of land cover, and of each material OpenStreetMap says the ground is made of, in the aerial
photo, for COVER and SURFACE in build/ground.mjs:

    nix develop -c python3 source/cover_colours.py

Over every square the city touches, whose photos it downloads (some 6 MB each, kept in
~/.cache/bern-3d/downloads), with the survey's land cover, the median of the photo's pixels under
each kind, at most 400 of a polygon, the darkest 40% left out as shade: the same as the roofs'
colours, so that ground and roofs match. Of the materials (ground_surfaces.py) what is EDGE from the area's edge, as
many are paths a few pixels wide, and WOODS from the woods, whose crowns hide the paths. Those with too few pixels to tell
(FEW, where trees, shadows or the photo's lean decide the colour) are marked; their colour there is chosen by hand."""
import sys
from collections import defaultdict

import numpy as np
import shapely

from ground_surfaces import MATERIALS, read_surfaces
from survey import objects
from swissbuildings import PHOTO, PHOTO_SIZE
from swissdata import fetch, municipality, read_png

EDGE, WOODS = 0.5, 6   # m
FEW = {'cover': 20000, 'surface': 2000}   # a material's areas are few, but known to be of it

samples = {'cover': defaultdict(list), 'surface': defaultdict(list)}
squares = municipality(351)
ends = np.array(squares) * 1000
surfaces = read_surfaces((*ends.min(0), *(ends.max(0) + 1000)))
for square in squares:
    e, n = (1000 * v for v in square)
    box = (e, n, e + 1000, n + 1000)
    photo = fetch(PHOTO.format(*box, size=PHOTO_SIZE), 'photo-{}-{}-{}.png'.format(*square, PHOTO_SIZE))
    w, h, rows = read_png(photo)
    image = np.frombuffer(b''.join(bytes(r[:3 * w]) for r in rows), np.uint8).reshape(h, w, 3)
    xs = e + (np.arange(w) + 0.5) * 1000 / w
    ys = n + 1000 - (np.arange(h) + 0.5) * 1000 / h   # rows from north to south
    cover = [(kind, shapely.make_valid(shapely.Polygon(rings[0], rings[1:]))) for kind, rings in objects(box, 'LCSF')]
    woods = shapely.buffer(shapely.union_all([p for kind, p in cover if kind in ('geschlossener_Wald', 'uebrige_bestockte')]), WOODS)
    found = [('cover', kind, p) for kind, p in cover]
    for m, area in surfaces.items():
        inner = shapely.difference(shapely.buffer(shapely.intersection(area, shapely.box(*box)), -EDGE), woods)
        found += [('surface', MATERIALS[m], p) for p in shapely.get_parts(inner) if not p.is_empty]
    for of, kind, poly in found:
        x0, y0, x1, y1 = poly.bounds
        i0, i1 = np.searchsorted(xs, [x0, x1])
        j0, j1 = np.searchsorted(-ys, [-y1, -y0])
        if i1 <= i0 or j1 <= j0:
            continue
        inside = shapely.contains_xy(poly, *np.meshgrid(xs[i0:i1], ys[j0:j1]))
        pixels = image[j0:j1, i0:i1][inside]
        if len(pixels):   # at most 400 a polygon, so that one large field doesn't decide its kind
            samples[of][kind].append(pixels[::-(-len(pixels) // 400)])

print(f'{len(squares)} squares', file=sys.stderr)
for of, kinds in samples.items():
    print(f'{of}:')
    for kind, s in sorted(kinds.items()):
        areas, s = len(s), np.concatenate(s)
        lit = s[np.argsort(s @ [0.2126, 0.7152, 0.0722])[int(len(s) * 0.4):]]
        colour = '#%02x%02x%02x' % tuple(np.median(lit, 0).astype(int))
        print(f"{kind}: '{colour}',  // {len(s)} px of {areas} areas{'' if len(s) >= FEW[of] else ', too few'}")
