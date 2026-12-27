"""Sculptures, fountain figures and monuments from photo scans under an open licence, into tiles/sculptures/
(sculpture_file.py says the format): one file each, placed where it stands. Made by hand, not by make.py, as it needs
MeshLab and xatlas (`nix develop .#sculptures`):

    nix develop .#sculptures -c python3 source/sculptures.py            # all of SCULPTURES
    nix develop .#sculptures -c python3 source/sculptures.py Mosesbrunnen

The scans (glTF from Sketchfab, through the Objaverse 1.0 mirror, which needs no account) have no place, size or
north of their own, and are millions of texels on half a million triangles. Where each stands comes from its
OpenStreetMap element. A fountain is fitted to the cadastral survey: the top view of its lower part (`band`, from its
ground up, as parts of its height) to the outlines of the survey's single objects of `kinds` within `near` m of that
spot, by scale, turn and shift. Where the outline is alike after a turn (an octagonal basin), the points of
swissSURFACE3D (2023) that aren't ground decide: the turn that puts most of them on the model wins. A statue without
an outline is fitted by its top (the model's highest point near `anchor`, in the scan's units, x east and y north as it
comes) onto the highest of those points within ANCHOR of the spot, by scale; the turn, and then all four, again by the
points on the model. Then its ground goes onto the scan's ground points round it, and a slight lean against them is
taken off.

What faces up within GROUND of the ground (the pavement round it) is left out, as is what lies beyond `keep` m of the
outline (of the statue's top), what stays below SHARD outside a fountain's outline (a low step round it), and what is
left of the pavement's edges and of things beside it: pieces that don't
reach SHARD above the ground or have less than SPECK of surface (a bollard's top, a pipe). The city's ground is
there already, and it takes over the scan's own (swissground.py). The rest is made light as scans are for real-time
use (sculpture_texture.py): simplified to `triangles`, unwrapped into one texture of TEXTURE texels across, the scan's
colours baked into it, the water of a basin with fewer texels and the figure with more; the corners get smooth
normals and a colour each too, for the coarser tiles, which carry no textures. What the survey's fountains drew there
(basins, water, columns; swissfountains.py) gives way to the scan: build/build.mjs leaves out the fountain parts
whose middle is inside one of a sculpture's outlines."""
import argparse, hashlib, json, math, os, sys, urllib.parse, urllib.request
from pathlib import Path

import numpy as np
import shapely
import shapely.affinity
from scipy import ndimage, optimize
from scipy.spatial import cKDTree

from glb import Model
from scan import las_points, scan_item
from sculpture_file import FOLDER, write
from sculpture_texture import bake, simplify_and_unwrap
from survey import objects as survey_objects
from swissdata import CACHE, fetch, to_lv95, write_index

OBJAVERSE = 'https://huggingface.co/datasets/allenai/objaverse/resolve/main/glbs/'
OVERPASS = 'https://overpass-api.de/api/interpreter?data='
REACH = 15         # m round the spot whose scan points are read
GROUND = 0.06      # m: what faces up and is this close to the scan's ground is the ground (the Mosesbrunnen's
                   # pavement is within -10 and +6 cm of it, its platform 8 to 16 cm above)
CELLS = 160        # cells across the model for its top view
SAMPLES = 400_000  # points on the model's surface, for its top view, the fit and the colours
OBJECT, GROUND_CLASS = 1, 2   # swissSURFACE3D's classes: unclassified (street furniture), ground
TURNS = 180        # turns tried, every 2°
MAX_LEAN = 2.0     # degrees: a scan leaning more against the ground is likely fitted wrong
CELL = 0.2         # m, the cells of the scan's own ground
FOOT = 0.3         # m above the ground: what stands on it this low is its foot
INSET = 0.03       # m the feet are drawn in
TEXTURE = 1024     # texels across each sculpture's texture: some 100 a metre on the figure, what the city's
                   # nearest view (20 m) shows on a large screen
SHARD = 0.3        # m: a piece that doesn't reach this high above the ground is the pavement's edge
SPECK = 0.05       # m²: a piece of less surface is a speck
TOUCH = 0.3        # m round a fountain's outline that a piece of it reaches into
OUTSIDE = 0.05     # m: further out of a fountain's outline is outside it
FIGURE, FIGURE_SCALE = 1.2, 2     # m across from the figure's axis, and the times the texels across there
WATER_SCALE = 0.35                # times the texels across on a basin's water, plain and half hidden by the rim
WATER_INSET, RIM = 0.25, 1.0      # m: the water is this far inside the survey's outline, and lower above the ground
ANCHOR = 1.0       # m round the spot where a statue's top is looked for in the scan

# Where each stands is its OpenStreetMap element's centre (© OpenStreetMap contributors, ODbL). `kinds`, `near` and
# `band`, or `anchor`: how it is fitted (see above). `keep`: m round the outline, or the statue's top, kept of the scan.
SCULPTURES = [
    {'name': 'Mosesbrunnen', 'osm': 'relation/8144012', 'wikidata': 'Q686102',
     'objaverse': '000-085/ff370fb9b3cc4ac89fe75425d0638afa',
     'source': 'https://sketchfab.com/3d-models/mosesbrunnen-fountain-in-bern-ff370fb9b3cc4ac89fe75425d0638afa',
     'author': 'Somniacs - Birdly (https://sketchfab.com/birdly)', 'licence': 'CC BY-NC-SA 4.0',
     'kinds': ['Brunnen'], 'near': 4, 'band': (0.03, 0.1), 'keep': 1.0, 'triangles': 10000},
    {'name': 'Kindlifresserbrunnen', 'osm': 'relation/2989491', 'wikidata': 'Q665800',
     'objaverse': '000-080/de192c349a5742658d67da88eb7ea71f',
     'source': 'https://sketchfab.com/3d-models/kindlifresserbrunnen-fountain-in-bern-de192c349a5742658d67da88eb7ea71f',
     'author': 'Somniacs - Birdly (https://sketchfab.com/birdly)', 'licence': 'CC BY-NC-SA 4.0',
     'kinds': ['Brunnen'], 'near': 6, 'band': (0.01, 0.07), 'keep': 1.0, 'triangles': 10000},
    {'name': 'Zähringer-Denkmal', 'osm': 'relation/9677316', 'wikidata': 'Q247327',
     'objaverse': '000-032/59e44a87b8f84e4b850c7b460e1363d7',
     # gone from Sketchfab since (2026-12-27); Zenodo keeps a copy under the same licence
     'source': 'https://zenodo.org/records/10328430',
     'author': 'w.bonato (https://sketchfab.com/w.bonato)', 'licence': 'CC BY 4.0',
     'anchor': (-284, -499), 'keep': 10, 'triangles': 9000},
]
LICENCES = {'CC BY 4.0': 'https://creativecommons.org/licenses/by/4.0/',
            'CC BY-NC-SA 4.0': 'https://creativecommons.org/licenses/by-nc-sa/4.0/'}
SOURCES = {
    'Photo scans': {'url': 'https://sketchfab.com/', 'licence': 'each its own, in its square of the index '
                    '(author, source and licence); the models here are adapted: placed, cut to what stands '
                    'above the ground, simplified, their colours baked into a smaller texture and onto the '
                    'corners, under the same licence'},
    'Objaverse 1.0 (mirror of the scans)': {'url': 'https://huggingface.co/datasets/allenai/objaverse',
                                            'licence': 'the licence of each model'},
    'OpenStreetMap (where they stand)': {'url': 'https://www.openstreetmap.org/copyright', 'licence': 'ODbL'},
    'Cadastral survey, single objects (amtliche Vermessung)': {
        'url': 'https://geodienste.ch/services/av',
        'licence': 'Kanton Bern: free use with the source named, '
                   'https://geofiles.be.ch/internet/geo/geodaten/agi-dv-nutzungsbedingungen-de.pdf'},
    'swissSURFACE3D': {'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
                       'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
}


def spot(element):
    """Where an OpenStreetMap element (`relation/123`) stands: its centre as Overpass gives it, in LV95. Overpass turns
    away the browser-like agent of swissdata.fetch, so it is asked here with one of its own."""
    kind, number = element.split('/')
    kept = CACHE / f'osm-{kind}-{number}.json'
    if not kept.exists():
        query = urllib.parse.quote(f'[out:json];{kind}({number});out center;')
        request = urllib.request.Request(OVERPASS + query, headers={'User-Agent': 'bern-3d (https://github.com/LorenzBischof/bern-3d)'})
        with urllib.request.urlopen(request, timeout=60) as r:
            kept.write_bytes(r.read())
    found = json.loads(kept.read_text())['elements']
    if not found:
        sys.exit(f'{element}: not in OpenStreetMap')
    centre = found[0].get('center') or found[0]
    return to_lv95(centre['lat'], centre['lon'])


def scan_near(e, n):
    """swissSURFACE3D's points within REACH of (e, n): an (n, 4) array of east, north, height, class."""
    kept = CACHE / f'sculpture-{e:.0f}-{n:.0f}-{REACH}.npy'
    if not kept.exists():
        squares = {(math.floor((e + de) / 1000), math.floor((n + dn) / 1000)) for de in (-REACH, REACH) for dn in (-REACH, REACH)}
        out = []
        for square in sorted(squares):
            item, url = scan_item(square)
            for pe, pn, ph, pc in las_points(fetch(url, f'{item}.las.zip')):
                near = (abs(pe - e) < REACH) & (abs(pn - n) < REACH)
                out.append(np.stack([pe[near], pn[near], ph[near], pc[near]], 1))
        tmp = kept.with_suffix(f'.{os.getpid()}.npy')
        np.save(tmp, np.concatenate(out))
        tmp.replace(kept)
    return np.load(kept)


def outline(e, n, kinds, near):
    """The union of the survey's single objects of these kinds (areas) within `near` m of (e, n)."""
    box = (round(e - 30), round(n - 30), round(e + 30), round(n + 30))
    spot, found = shapely.Point(e, n), []
    for kind, rings in survey_objects(box, 'SOSF'):
        if kind in kinds and len(rings[0]) >= 4:
            poly = shapely.make_valid(shapely.Polygon(rings[0], rings[1:]))
            if poly.distance(spot) <= near:
                found.append(poly)
    if not found:
        sys.exit(f'no {"/".join(kinds)} of the survey within {near} m of {e:.1f}, {n:.1f}')
    return shapely.union_all(found)


def surface(model, count, rng):
    """`count` points on the model's surface, spread by area: (triangle, barycentric weights,
    position (x east, y north, z up, in the model's units), normal)."""
    p = model.position[model.triangles]
    cross = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    area = np.linalg.norm(cross, axis=1)
    tri = rng.choice(len(area), count, p=area / area.sum())
    bary = rng.dirichlet((1, 1, 1), count)
    at = np.einsum('nk,nkd->nd', bary, p[tri])
    normal = cross[tri] / np.maximum(area[tri], 1e-12)[:, None]
    # glTF is y up, z towards the viewer; here z up, y north (the scan's -z)
    swap = lambda v: np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1)
    return tri, bary, swap(at), swap(normal)


def footprint(points, ground, height, band):
    """The top view of what is within `band` (parts of the height above the ground) as a polygon,
    in the model's units."""
    lo, hi = ground + band[0] * height, ground + band[1] * height
    sel = points[(points[:, 2] >= lo) & (points[:, 2] <= hi)]
    x0, y0 = points[:, 0].min(), points[:, 1].min()
    cell = max(np.ptp(points[:, 0]), np.ptp(points[:, 1])) / CELLS
    ij = ((sel[:, :2] - (x0, y0)) / cell).astype(int)
    mask = np.zeros((CELLS + 2, CELLS + 2), bool)
    mask[ij[:, 0], ij[:, 1]] = True
    mask = ndimage.binary_fill_holes(ndimage.binary_closing(mask, iterations=2))
    mask = ndimage.binary_opening(mask, iterations=1)
    cells = [shapely.box(x0 + i * cell, y0 + j * cell, x0 + (i + 1) * cell, y0 + (j + 1) * cell) for i, j in zip(*np.nonzero(mask))]
    return shapely.union_all(cells).simplify(cell)


def model_ground(points, normal):
    """The scan's ground: the median height of what faces up in the lowest tenth of its height."""
    z = points[:, 2]
    low = (z < z.min() + 0.1 * np.ptp(z)) & (normal[:, 2] > 0.9)
    return float(np.median(z[low])) if low.sum() > 100 else float(z.min())


def place(params, xy):
    """Model units (x, y) to LV95 (east, north) by scale, turn (radians) and shift."""
    s, t, de, dn = params
    c, si = math.cos(t), math.sin(t)
    return np.stack([s * (c * xy[:, 0] - si * xy[:, 1]) + de, s * (si * xy[:, 0] + c * xy[:, 1]) + dn], 1)


def judge(points, ground, scan, ground_at, area, base):
    """How many of the scan's object points (street furniture, more than 30 cm above the ground,
    in `area`) a placement puts near the model: params -> the mean of exp(-(d / 25 cm)²) over
    them, which is smooth for refining, and close to the share within 25 cm."""
    tree = cKDTree(points)
    objects = scan[scan[:, 3] == OBJECT]
    objects = objects[(objects[:, 2] - ground_at(objects[:, :2]) > 0.3) & shapely.contains_xy(area, objects[:, 0], objects[:, 1])]

    def on_model(params):
        if not len(objects):
            return 0.0
        s, t, de, dn = params
        c, si = math.cos(t), math.sin(t)
        x, y = (objects[:, 0] - de) / s, (objects[:, 1] - dn) / s
        local = np.stack([c * x + si * y, -si * x + c * y, (objects[:, 2] - base) / s + ground], 1)
        d, _ = tree.query(local, distance_upper_bound=0.75 / s)
        return float(np.exp(-(d * s / 0.25) ** 2).mean())
    return on_model


def refine(score, params):
    r = optimize.minimize(lambda p: -score(p), params, method='Nelder-Mead',
                          options={'xatol': 1e-4, 'fatol': 1e-5, 'initial_simplex': [
                              params, (params[0] * 1.05, *params[1:]), (params[0], params[1] + 0.05, *params[2:]),
                              (*params[:2], params[2] + 0.2, params[3]), (*params[:3], params[3] + 0.2)]})
    return tuple(r.x), -r.fun


def fit_outline(foot, target, on_model):
    """Scale, turn and shift that put the footprint onto the target outline; of the turns whose
    overlap is near the best, the one that also puts most of the scan's points on the model:
    (params, overlap)."""
    fc, tc = foot.centroid, target.centroid
    s0 = math.sqrt(target.area / foot.area)

    def overlap(params):
        s, t, de, dn = params
        moved = shapely.affinity.affine_transform(foot, [s * math.cos(t), -s * math.sin(t), s * math.sin(t), s * math.cos(t), de, dn])
        return shapely.intersection(moved, target).area / shapely.union(moved, target).area

    tries = []
    for t in np.linspace(0, 2 * math.pi, TURNS, endpoint=False):
        c = place((s0, t, 0, 0), np.array([[fc.x, fc.y]]))[0]
        params = (s0, t, tc.x - c[0], tc.y - c[1])
        tries.append((overlap(params), params))
    tries.sort(key=lambda r: -r[0])
    best = None
    for o, params in tries[:12]:
        if o < tries[0][0] - 0.1:
            break
        params, o = refine(overlap, params)
        if best is None or o + on_model(params) > best[1] + on_model(best[0]):
            best = (params, o)
    return best


def fit_anchor(points, ground, anchor, top, spot, on_model):
    """A statue's top (the model's highest point within ANCHOR of `anchor`, model units) onto the
    scan's (`top`: the highest object point within ANCHOR m of the spot, its height above the
    ground), by scale; the turn, and then all four, by the scan's points on the model: params."""
    near = np.hypot(points[:, 0] - anchor[0], points[:, 1] - anchor[1]) < ANCHOR * np.ptp(points[:, 2]) / 5
    peak = points[near][np.argmax(points[near, 2])]
    s0 = top / (peak[2] - ground)
    best = None
    for t in np.linspace(0, 2 * math.pi, TURNS, endpoint=False):
        c = place((s0, t, 0, 0), peak[None, :2])[0]
        params = (s0, t, spot[0] - c[0], spot[1] - c[1])
        if best is None or on_model(params) > on_model(best):
            best = params
    return refine(on_model, best)[0]


def ground_from(scan):
    """The scan's ground height at points (east, north): the median of its 8 nearest ground points."""
    g = scan[scan[:, 3] == GROUND_CLASS]
    tree = cKDTree(g[:, :2])
    return lambda xy: np.median(g[tree.query(xy, 8)[1], 2], axis=1)


def without_shards(kept, triangles, placed, above, outline):
    """The kept triangles but for pieces (joined by corners, the scan's seams welded) that don't reach SHARD above the
    ground or have less than SPECK of surface: what is left of the pavement's slanted edges, and of things beside it;
    with an `outline`, a fountain's, also those that don't touch it: a bench or a barrier beside it."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    tris = triangles[kept]
    _, weld = np.unique(np.round(placed / 0.002).astype(np.int64), axis=0, return_inverse=True)
    weld = weld.ravel()
    t = weld[tris]
    count = weld.max() + 1
    graph = coo_matrix((np.ones(2 * len(t)), (np.r_[t[:, 0], t[:, 1]], np.r_[t[:, 1], t[:, 2]])), shape=(count, count))
    _, label = connected_components(graph, directed=False)
    piece = label[t[:, 0]]
    p = placed[tris]
    area = np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1) / 2
    surface = np.bincount(piece, area, minlength=label.max() + 1)
    reach = np.full(label.max() + 1, -np.inf)
    np.maximum.at(reach, piece, above[tris].max(1))
    good = (surface >= SPECK) & (reach >= SHARD)
    if outline is not None:
        touches = np.zeros(len(good), bool)
        middle = p.mean(1)
        touches[piece[shapely.contains_xy(outline, middle[:, 0], middle[:, 1])]] = True
        good &= touches
    gone = ~good[piece]
    print(f'  {np.count_nonzero(~good[np.unique(piece)])} pieces left out, {area[gone].sum():.2f} m² of '
          f'{area.sum():.1f}', file=sys.stderr)
    return kept[~gone]


def used_top(triangles, placed):
    """The highest corner that the triangles use."""
    used = np.unique(triangles)
    return used[np.argmax(placed[used, 2])]


def own_ground(placed, pavement, standing, ground_at, rng):
    """The scan's own ground, for the city's to follow where the scan has one (swissground.py):
    the median height of its pavement in each cell of CELL m that has any, as an (n, 3) array; and
    its feet, the top view of what stands on the ground (up to FOOT above it), drawn in by INSET,
    so that the ground's step under a wall is inside it."""
    def spread(tris, per_m2):
        p = placed[tris]
        area = np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1) / 2
        count = min(int(area.sum() * per_m2), 4_000_000)
        if not count:
            return np.zeros((0, 3))
        pick = rng.choice(len(tris), count, p=area / area.sum())
        return np.einsum('nk,nkd->nd', rng.dirichlet((1, 1, 1), count), p[pick])
    floor = spread(pavement, 400)
    cells = np.zeros((0, 3))
    if len(floor):
        key = np.floor(floor[:, :2] / CELL).astype(np.int64)
        _, which = np.unique(key, axis=0, return_inverse=True)
        which = which.ravel()
        order = np.argsort(which, kind='stable')
        bounds = np.flatnonzero(np.diff(which[order])) + 1
        groups = np.split(order, bounds)
        cells = np.array([[*((np.floor(floor[g[0], :2] / CELL) + 0.5) * CELL), np.median(floor[g, 2])]
                          for g in groups if len(g) >= 3])
    standing_pts = spread(standing, 2500)
    low = standing_pts[standing_pts[:, 2] - ground_at(standing_pts[:, :2]) < FOOT]
    feet = shapely.Polygon()
    if len(low):
        ij = np.unique(np.floor(low[:, :2] / 0.05).astype(np.int64), axis=0)
        feet = shapely.union_all([shapely.box(i * 0.05, j * 0.05, (i + 1) * 0.05, (j + 1) * 0.05) for i, j in ij])
        feet = feet.buffer(0.05).buffer(-0.05 - INSET).simplify(0.02)
        feet = shapely.union_all([g for g in getattr(feet, 'geoms', [feet]) if g.area > 0.05])
    return cells, feet


def make(spec, folder):
    rng = np.random.default_rng(1)
    e, n = spot(spec['osm'])
    print(f'{spec["name"]}: at {e:.1f}, {n:.1f}', file=sys.stderr)
    model = Model(fetch(OBJAVERSE + spec['objaverse'] + '.glb', f'objaverse-{spec["objaverse"].split("/")[1]}.glb'))
    tri, bary, points, normal = surface(model, SAMPLES, rng)
    ground = model_ground(points, normal)
    height = points[:, 2].max() - ground
    scan = scan_near(e, n)
    ground_at = ground_from(scan)
    if 'kinds' in spec:
        foot = footprint(points, ground, height, spec['band'])
        target = outline(e, n, spec['kinds'], spec['near'])
        base = float(ground_at(np.array([[target.centroid.x, target.centroid.y]]))[0])
        on_model = judge(points, ground, scan, ground_at, target.buffer(3), base)
        params, overlap = fit_outline(foot, target, on_model)
        moved = shapely.affinity.affine_transform(foot, [params[0] * math.cos(params[1]), -params[0] * math.sin(params[1]),
                                                         params[0] * math.sin(params[1]), params[0] * math.cos(params[1]), *params[2:]])
        kept_area = shapely.union(target, moved).buffer(spec['keep'])
    else:
        # the statue: the highest of the scan's object points near the spot
        objects = scan[(scan[:, 3] == OBJECT) & (np.hypot(scan[:, 0] - e, scan[:, 1] - n) < ANCHOR)]
        peak = objects[np.argmax(objects[:, 2])]
        base = float(ground_at(peak[None, :2])[0])
        target, overlap = None, None
        kept_area = shapely.Point(peak[:2]).buffer(spec['keep'])
        on_model = judge(points, ground, scan, ground_at, kept_area, base)
        params = fit_anchor(points, ground, spec['anchor'], peak[2] - base, peak[:2], on_model)
    s, t = params[:2]
    share = on_model(params)
    print(f'  {s * height:.2f} m high, turned {math.degrees(t) % 360:.1f}°'
          + (f', outline overlap {overlap:.3f}' if overlap is not None else '')
          + f', the scan\'s object points on the model {share:.2f} (1: all on it)', file=sys.stderr)

    # the whole model placed: x east, y north, z up in LV95
    v = model.position
    local = np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1)
    put = lambda p: np.concatenate([place(params, p[:, :2]), (base + s * (p[:, 2] - ground))[:, None]], 1)
    placed, sample_lv95 = put(local), put(points)
    # The scan's ground onto the scan's: a scan can lean a little, or its ground stand off ours by
    # a few cm. A plane through how far what faces up near the ground is above the scan's ground
    # points is taken off the heights (a shear, as near as a turn for slopes of a degree or two).
    low = (normal[:, 2] > 0.9) & shapely.contains_xy(kept_area, sample_lv95[:, 0], sample_lv95[:, 1])
    off = sample_lv95[low, 2] - ground_at(sample_lv95[low, :2])
    low_xy, near = sample_lv95[low, :2] - (e, n), np.abs(off) < 0.5
    plane = np.zeros(3)
    for _ in range(5):
        a = np.c_[low_xy[near], np.ones(near.sum())]
        plane = np.linalg.lstsq(a, off[near], rcond=None)[0]
        near = np.abs(off - np.c_[low_xy, np.ones(len(off))] @ plane) < 0.1
    lean = math.degrees(math.atan(math.hypot(*plane[:2])))
    print(f'  its ground {plane[2] * 100:+.0f} cm off ours, leaning {lean:.1f}°, on {near.sum()} points', file=sys.stderr)
    if lean > MAX_LEAN:
        sys.exit(f'{spec["name"]}: its ground leans {lean:.1f}° against the scan\'s, more than {MAX_LEAN}°: '
                 'the fit is likely off (look at its band, anchor or kinds)')
    level = lambda p: p - np.c_[np.zeros((len(p), 2)), np.c_[p[:, :2] - (e, n), np.ones(len(p))] @ plane]
    placed, sample_lv95 = level(placed), level(sample_lv95)
    # left out: what faces up and is within GROUND of the ground or below it (the pavement round
    # it, the steps of a stair), and what is beyond `keep` of the outline. What faces sideways
    # stays, even where the scan's ground points are higher: beside a stair, the nearest of them
    # are on its steps, above the wall under them.
    p = placed[model.triangles]
    up = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    up = up[:, 2] / np.maximum(np.linalg.norm(up, axis=1), 1e-12)
    above = placed[:, 2] - ground_at(placed[:, :2])
    pavement = (up > 0.7) & (above[model.triangles].mean(1) < GROUND)
    inside = shapely.contains_xy(kept_area, placed[:, 0], placed[:, 1])
    kept = ~pavement & inside[model.triangles].all(1)
    if target is not None:
        # outside a fountain's outline, what stays below SHARD is the pavement's business: a step round it, a drain
        middle = p.mean(1)
        low = (above[model.triangles].max(1) < SHARD) & ~shapely.contains_xy(target.buffer(OUTSIDE), middle[:, 0], middle[:, 1])
        kept &= ~low
    kept = np.nonzero(kept)[0]
    kept = without_shards(kept, model.triangles, placed, above, None if target is None else target.buffer(TOUCH))
    # the figure: a fountain's top, a statue's on the scan's highest point near the spot
    figure = (peak[:2] if 'anchor' in spec else placed[used_top(model.triangles[kept], placed)][:2]).astype(float)
    cells, feet = own_ground(placed, model.triangles[pavement & inside[model.triangles].all(1)],
                             model.triangles[kept], ground_at, rng)
    used, faces = np.unique(model.triangles[kept], return_inverse=True)
    faces = faces.reshape(-1, 3)
    pts = placed[used]
    # weld the scan's seams (corners split by texture) so that the simplifier keeps the surface whole
    key = np.round(pts / 0.002).astype(np.int64)
    _, weld, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
    pts, faces = pts[weld], back.ravel()[faces]
    faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
    origin = (round(e), round(n))
    water = shapely.Polygon() if target is None else target.buffer(-WATER_INSET)
    shapely.prepare(water)

    def density(v, f):
        """FIGURE_SCALE within FIGURE m across of the figure's axis (its column or pedestal), WATER_SCALE on what
        faces up inside the basin below its rim, 1 elsewhere."""
        p = v[f] + (*origin, 0)
        middle = p.mean(1)
        up = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
        up = up[:, 2] / np.maximum(np.linalg.norm(up, axis=1), 1e-12)
        factor = np.ones(len(f))
        low = (up > 0.9) & (middle[:, 2] < base + RIM) & shapely.contains_xy(water, middle[:, 0], middle[:, 1])
        factor[low] = WATER_SCALE
        factor[np.hypot(*(middle[:, :2] - figure).T) < FIGURE] = FIGURE_SCALE
        return factor
    corners, out_f, uv = simplify_and_unwrap(pts - (*origin, 0), faces, spec['triangles'], TEXTURE, density)
    out_v = corners + (*origin, 0)
    # normals by corner, weighted by area, the same on both sides of a seam of the atlas
    p = out_v[out_f]
    cross = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    _, same = np.unique(np.round(out_v * 1000).astype(np.int64), axis=0, return_inverse=True)
    same = same.ravel()
    nrm = np.zeros((same.max() + 1, 3))
    for k in range(3):
        np.add.at(nrm, same[out_f[:, k]], cross)
    nrm = nrm[same] / np.maximum(np.linalg.norm(nrm[same], axis=1), 1e-12)[:, None]
    # the scan's surface, densely, with its colours: some two points a texel
    p = placed[model.triangles[kept]]
    area = np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1)
    count = 2 * TEXTURE ** 2
    pick = rng.choice(len(kept), count, p=area / area.sum())
    weights = rng.dirichlet((1, 1, 1), count)
    samples = np.einsum('nk,nkd->nd', weights, p[pick])
    colours = model.colours_at(kept[pick], weights)
    texture, used = bake(out_v, out_f, uv, samples, colours, TEXTURE)
    # colours by corner too, for the coarser tiles: the mean of the scan's near each corner
    spacing = math.sqrt(np.linalg.norm(cross, axis=1).sum() / 2 / len(out_v))
    d, idx = cKDTree(samples).query(out_v, 32, distance_upper_bound=max(spacing, 0.03))
    w = np.isfinite(d)
    w[~w.any(1), 0] = True
    idx = np.where(w, idx, idx[:, :1])
    rgb = (colours[idx] * w[..., None]).sum(1) / w.sum(1)[:, None]
    rgb = np.round(rgb * 255).clip(0, 255).astype(np.uint8)
    # the survey's outlines the scan stands for, each a ring
    outline_xy = [] if target is None else [[[round(x - origin[0], 3), round(y - origin[1], 3)] for x, y in g.exterior.coords]
                                            for g in getattr(target, 'geoms', [target])]
    slug = spec['name'].lower().replace('ä', 'ae').replace('ö', 'oe').replace('ü', 'ue').replace(' ', '-')
    feet_xy = [[[round(x - origin[0], 3), round(y - origin[1], 3)] for x, y in g.exterior.coords]
               for g in getattr(feet, 'geoms', [feet]) if not g.is_empty]
    data = write(folder / f'{slug}.bin', {'name': spec['name'], 'origin': origin, 'outline': outline_xy, 'feet': feet_xy},
                 out_v, nrm, rgb, uv, out_f, texture, cells)
    print(f'  {len(out_f)} triangles, {len(data) / 1024:.0f} kB, of which {len(texture) / 1024:.0f} kB the texture '
          f'({used:.0%} of it used)', file=sys.stderr)
    return slug, {'name': spec['name'], 'osm': spec['osm'], 'wikidata': spec['wikidata'], 'source': spec['source'],
                  'author': spec['author'], 'licence': f'{spec["licence"]} ({LICENCES[spec["licence"]]})',
                  'height': round(s * height, 2), 'turn': round(math.degrees(t) % 360, 1),
                  **({'overlap': round(overlap, 3)} if overlap is not None else {}), 'on model': round(share, 2),
                  'triangles': int(len(out_f)), 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('names', nargs='*', help='only these (by name); all by default')
    args = parser.parse_args()
    unknown = set(args.names) - {s['name'] for s in SCULPTURES}
    if unknown:
        parser.error(f'not in SCULPTURES: {", ".join(sorted(unknown))}')
    folder = FOLDER
    folder.mkdir(parents=True, exist_ok=True)
    done = dict(make(s, folder) for s in SCULPTURES if not args.names or s['name'] in args.names)
    whole = not args.names
    if whole:
        for old in folder.glob('*.bin'):
            if old.stem not in done:
                old.unlink()
    write_index('sculptures', done, {'sources': SOURCES}, replace=whole)


if __name__ == '__main__':
    main()
