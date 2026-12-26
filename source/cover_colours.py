"""The colour of each kind of land cover in the aerial photo, for COVER in build/ground.mjs:

    nix develop -c python3 source/cover_colours.py

Over every square the city touches, whose photos it downloads (some 6 MB each, kept in
~/.cache/bern-3d/downloads), with the survey's land cover, the median of the photo's pixels under
each kind, at most 400 of a polygon, the darkest 40% left out as shade: the same as the roofs'
colours, so that ground and roofs match. Kinds with too few pixels to tell (under 20 000, where
trees, shadows or the photo's lean decide the colour) are marked; their colour there is chosen by hand."""
import sys
from collections import defaultdict

import numpy as np
import shapely

from survey import objects
from swissbuildings import PHOTO, PHOTO_SIZE
from swissdata import fetch, municipality, read_png

samples = defaultdict(list)
squares = municipality(351)
for square in squares:
    e, n = (1000 * v for v in square)
    photo = fetch(PHOTO.format(e, n, e + 1000, n + 1000, size=PHOTO_SIZE), 'photo-{}-{}-{}.png'.format(*square, PHOTO_SIZE))
    w, h, rows = read_png(photo)
    image = np.frombuffer(b''.join(bytes(r[:3 * w]) for r in rows), np.uint8).reshape(h, w, 3)
    xs = e + (np.arange(w) + 0.5) * 1000 / w
    ys = n + 1000 - (np.arange(h) + 0.5) * 1000 / h   # rows from north to south
    for kind, rings in objects((e, n, e + 1000, n + 1000), 'LCSF'):
        poly = shapely.make_valid(shapely.Polygon(rings[0], rings[1:]))
        x0, y0, x1, y1 = poly.bounds
        i0, i1 = np.searchsorted(xs, [x0, x1])
        j0, j1 = np.searchsorted(-ys, [-y1, -y0])
        if i1 <= i0 or j1 <= j0:
            continue
        inside = shapely.contains_xy(poly, *np.meshgrid(xs[i0:i1], ys[j0:j1]))
        pixels = image[j0:j1, i0:i1][inside]
        if len(pixels):   # at most 400 a polygon, so that one large field doesn't decide its kind
            samples[kind].append(pixels[::-(-len(pixels) // 400)])

print(f'{len(squares)} squares', file=sys.stderr)
for kind, s in sorted(samples.items()):
    s = np.concatenate(s)
    lit = s[np.argsort(s @ [0.2126, 0.7152, 0.0722])[int(len(s) * 0.4):]]
    colour = '#%02x%02x%02x' % tuple(np.median(lit, 0).astype(int))
    print(f"{kind}: '{colour}',  // {len(s)} px{'' if len(s) >= 20000 else ', too few'}")
