"""Things to visit that swissBUILDINGS3D doesn't have, for source/streetfurniture.py, which puts them among the
street furniture: toboggan runs along their mapped lines, and the towers of TOWERS, shapes after photos within
their published sizes; and the steel frame of the short funicular (funicular_frame.py). Each is given as parts, as Things in streetfurniture.py has them."""
import math

import numpy as np
import shapely

import funicular_frame
import funicular_stop
import park_railway

STEEL, TIMBER, RAILING = (176, 180, 183), (134, 116, 98), (120, 124, 127)
CONCRETE, DARK = (164, 161, 154), (16, 16, 17)

# A toboggan run's steel trough, across (m right of its line, m over the ground): shape and width by photos
TROUGH = [(-0.55, 0.42), (-0.42, 0.2), (-0.2, 0.09), (0.2, 0.09), (0.42, 0.2), (0.55, 0.42)]
TROUGH_STEP = 3    # m between two sections of it
SHELL = 0.05       # m from its inside to its outside


def solid(bottom, top):
    """The faces between two rings of (east, north, height), both counter-clockwise from above, and the two ends."""
    n = len(bottom)
    faces = [[bottom[k], bottom[(k + 1) % n], top[(k + 1) % n], top[k]] for k in range(n)]
    return [('RoofSurface', f) for f in [*faces, bottom[::-1], top]]


def trough(line, ground):
    """A toboggan run's trough along a line of (east, north), or none where the ground isn't known."""
    pts = np.array(line, float)
    along = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
    s = np.linspace(0, along[-1], max(2, math.ceil(along[-1] / TROUGH_STEP) + 1))
    pts = np.column_stack([np.interp(s, along, pts[:, k]) for k in range(2)])
    way = np.gradient(pts, axis=0)
    way /= np.linalg.norm(way, axis=1)[:, None]
    right = np.column_stack([way[:, 1], -way[:, 0]])
    height = ground.heights(pts)
    if not np.isfinite(height).all():
        return []
    def skin(k, down):
        return [(*(pts[k] + right[k] * r), height[k] + up - down) for r, up in TROUGH]
    surfaces = []
    for k in range(len(pts) - 1):
        for down, turn in ((0, 1), (SHELL, -1)):
            a, b = skin(k, down), skin(k + 1, down)
            for i in range(len(TROUGH) - 1):
                surfaces.append(('RoofSurface', [a[i], a[i + 1], b[i + 1], b[i]][::turn]))
    return [(surfaces, STEEL)]


def toboggan_lines(nodes, ways):
    """The lines of the toboggan runs in the open, their lifts' too: the tracks and tows joined to a track
    that has a node attraction=summer_toboggan on it."""
    lines = [(tags, ids) for tags, ids in ways if tags.get('leisure') == 'track' or tags.get('aerialway') == 'rope_tow']
    reached = {i for i, (_, _, tags) in nodes.items() if tags.get('attraction') == 'summer_toboggan'}
    found, grown = [], True
    while grown:
        joined = [w for w in lines if reached & set(w[1])]
        lines = [w for w in lines if w not in joined]
        found += joined
        grown = bool(joined)
        reached |= {i for _, ids in joined for i in ids}
    return [[nodes[i][:2] for i in ids if i in nodes] for tags, ids in found if tags.get('tunnel', 'no') == 'no']


# Beside the upper part of the Gurtenbahn, up from its passing place, a steel grating to walk on with a handrail
# outside it, on the right going up (photos; how far down it goes, and its sizes, a guess)
WALK_FROM = 695                       # m above the sea
WALK, WALK_WIDTH, WALK_UP = 1.75, 0.6, 0.25   # m from the track's middle, across, over the ground


def walkway(line, tracks, ground):
    """Beside a stretch of the track, where it is clear of the other one (`tracks`, all of them)."""
    pts = np.array(line, float)
    z = ground.heights(pts)
    if not np.isfinite(z).all() or z.max() < WALK_FROM:
        return []
    if z[0] > z[-1]:
        pts = pts[::-1]
    along = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
    s = np.linspace(0, along[-1], max(2, math.ceil(along[-1] / 2.5) + 1))
    pts = np.column_stack([np.interp(s, along, pts[:, k]) for k in range(2)])
    way = np.gradient(pts, axis=0)
    way /= np.linalg.norm(way, axis=1)[:, None]
    right = np.column_stack([way[:, 1], -way[:, 0]])
    z = ground.heights(pts) + WALK_UP
    grating, rail = [], []
    def strip(k, r0, r1, low, high):
        ring = lambda h: [(*(pts[i] + right[i] * r), z[i] + h) for i, r in ((k, r1), (k + 1, r1), (k + 1, r0), (k, r0))]
        return solid(ring(low), ring(high))
    for k in range(len(pts) - 1):
        if z[k] < WALK_FROM or shapely.distance(tracks, shapely.LineString(pts[k:k + 2] + right[k:k + 2] * WALK)) < WALK - 0.2:
            continue
        grating += strip(k, WALK - WALK_WIDTH / 2, WALK + WALK_WIDTH / 2, -0.05, 0)
        out = WALK + WALK_WIDTH / 2
        for h in (0.55, 1.05):
            rail += strip(k, out, out + 0.04, h, h + 0.04)
        c = pts[k] + right[k] * (out + 0.02)
        ring = [(c[0] + a * 0.025, c[1] + b * 0.025) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        rail += solid([(*p, z[k] - WALK_UP - 0.2) for p in ring], [(*p, z[k] + 1.05) for p in ring])
    return [(grating, STEEL), (rail, RAILING)] if grating else []


def portals(line, sheds, ground):
    """The two mouths of a park railway's tunnel, with that of the tracks (`sheds`) that go into the mound beside it: a block of
    concrete standing out of the mound with a dark opening
    (sizes a guess, to let its train through)."""
    pts, wall, dark = np.array(line, float), [], []
    for end, inside in ((pts[0], pts[1]), (pts[-1], pts[-2])):
        out = (end - inside) / np.linalg.norm(end - inside)
        side = np.array([out[1], -out[0]])
        z = ground.heights((end + out * 3.5)[None])[0]
        if not math.isfinite(z):
            continue
        def block(into, to, left, right, low, high):
            ring = [end + out * a + side * s for a, s in ((into, right), (to, right), (to, left), (into, left))]
            return solid([(*p, z + low) for p in ring], [(*p, z + high) for p in ring])
        # how far beside the mouth the other tracks go in, on the block's front
        beside = [float((np.array(p) + out * ((end + out * 2 - p) @ out) - end) @ side) for shed in sheds for p in shed[:1]
                  if math.dist(p, end) < 6]
        low, high = min([-1.1, *(b - 0.75 for b in beside)]), max([1.1, *(b + 0.75 for b in beside)])
        wall += block(-0.6, 2.0, low, high, -0.5, 2.0)
        wall += block(-0.6, 2.1, low - 0.1, high + 0.1, 2.0, 2.15)
        dark += block(1.9, 2.02, -0.5, 0.5, 0.0, 1.6)
        if beside:
            dark += block(1.9, 2.02, min(beside) - 0.4, max(beside) + 0.4, 0.0, 1.6)
    return [(wall, CONCRETE), (dark, DARK)] if wall else []


def polar(centre, r, turn, z):
    return (centre[0] + r * math.cos(turn), centre[1] + r * math.sin(turn), z)


def sector(centre, r0, r1, a0, a1, z0, z1):
    """A block between two radii, two angles (radians) and two heights."""
    ring = lambda z: [polar(centre, r0, a0, z), polar(centre, r1, a0, z), polar(centre, r1, a1, z), polar(centre, r0, a1, z)]
    return solid(ring(z0), ring(z1))


def blade_tower(ring, ground):
    """The timber tower on the Gurten: 25 m high, its platform at 22 m, reached by 122 steps
    (gurtenpark.ch, OpenStreetMap); ten upright timber blades in a circle round a steel spiral stair (photos)."""
    centre = np.mean(ring[:-1], axis=0)
    radius = np.mean(np.hypot(*(np.array(ring) - centre).T))
    base = ground.heights(centre[None])[0]
    if not math.isfinite(base):
        return []
    blades, platform, steps, thick = 10, 22.0, 122, 0.09
    timber, steel, railing = [], [], []
    for k in range(blades):
        a = 2 * math.pi * k / blades
        across = np.array([-math.sin(a), math.cos(a)]) * thick
        def board(r0, r1, z0, z1):
            p, q = polar(centre, r0, a, z0), polar(centre, r1, a, z1)
            return [(p[0] + across[0] * s, p[1] + across[1] * s, p[2]) if inner else (q[0] + across[0] * s, q[1] + across[1] * s, q[2])
                    for inner, s in ((1, -1), (0, -1), (0, 1), (1, 1))]
        timber += solid(board(radius - 1.15, radius, base - 0.4, base - 0.4), board(radius - 1.2, radius - 0.2, base + 24.2, base + 25))
        after = 2 * math.pi * (k + 1) / blades
        for z in (1.2, 8.2, 15.2):   # the steel ties between the blades
            steel += sector(centre, radius - 0.35, radius - 0.25, a, after, base + z, base + z + 0.1)
        steel += sector(centre, 0.95, radius - 0.3, a, after, base + platform - 0.2, base + platform)
        railing += sector(centre, radius - 0.42, radius - 0.38, a, after, base + platform + 1.05, base + platform + 1.12)
        railing += sector(centre, radius - 0.41, radius - 0.39, a, after, base + platform + 0.1, base + platform + 0.5)
    steel += solid(*[[polar(centre, 0.12, 2 * math.pi * k / 6, z) for k in range(6)] for z in (base, base + platform + 1)])
    for k in range(steps):
        a, z = k * math.radians(13), base + platform * (k + 1) / steps
        steel += sector(centre, 0.12, 1.25, a, a + math.radians(14), z - 0.05, z)
        railing += sector(centre, 1.22, 1.25, a, a + math.radians(13), z + 0.85, z + 1.0)
    return [(timber, TIMBER), (steel, STEEL), (railing, RAILING)]


# by their number in Wikidata, which OpenStreetMap has
TOWERS = {'Q17561171': blade_tower}
FILTER = ['n/attraction=summer_toboggan', 'w/leisure=track', 'w/aerialway=rope_tow', 'w/man_made=tower', 'w/railway=funicular,miniature', *funicular_stop.FILTER]


def attractions(nodes, ways, ground, decks):
    """Each attraction as (kind, (east, north) of its square, its parts)."""
    for line in toboggan_lines(nodes, ways):
        # by the square a part's middle is in, as the build puts a part in one tile
        for k in range(0, len(line) - 1, 12):
            part = line[k:k + 13]
            yield 'toboggan_run', part[len(part) // 2], trough(part, ground)
    # a park railway's tracks into the mound beside its tunnel (its depot)
    # with its tracks on their curves, as the rails are; numbered in the map's order, as there
    at = {i: node[:2] for i, node in nodes.items()}
    small = {k: (tags, [i for i in ids if i in at]) for k, (tags, ids) in enumerate(ways) if tags.get('railway') == 'miniature'}
    park_railway.smooth(at, small)
    into = [(tags, [at[i] for i in ids]) for tags, ids in small.values() if tags.get('tunnel') == 'yes' and len(ids) > 1]
    sheds = [line for tags, line in into if 'service' in tags]
    for tags, line in into:
        if 'service' not in tags:
            yield 'tunnel_portals', line[0], portals(line, sheds, ground)
    hill = shapely.union_all([shapely.LineString([nodes[i][:2] for i in ids]) for tags, ids in ways
                              if tags.get('railway') == 'funicular' and tags.get('gauge') == '1000' and all(i in nodes for i in ids)])
    for tags, ids in ways:
        line = [nodes[i][:2] for i in ids if i in nodes]
        if tags.get('railway') == 'funicular' and tags.get('gauge') == '1000' and len(line) > 1:
            for k in range(0, len(line) - 1, 8):
                yield 'funicular_walkway', line[k], walkway(line[k:k + 9], hill, ground)
    for metal, floor, at in funicular_stop.stop(nodes, ways, ground, decks, solid):
        yield 'funicular_stop', at, [(s, c) for s, c in ((metal, STEEL), (floor, CONCRETE)) if s]
    framed = [[nodes[i][:2] for i in ids if i in nodes] for tags, ids in ways if funicular_frame.on_frame(tags)]
    if frame := funicular_frame.steelwork(framed, ground, solid):
        yield 'funicular_frame', framed[0][0], [(frame, STEEL)]
    for tags, ids in ways:
        if tags.get('man_made') == 'tower' and tags.get('wikidata') in TOWERS:
            ring = [nodes[i][:2] for i in ids if i in nodes]
            yield 'tower', ring[0], TOWERS[tags['wikidata']](ring, ground)
