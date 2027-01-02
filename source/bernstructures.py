"""The bridges and other engineering structures (Kunstbauten) of the City of Bern's 3D city model,
for squares of 1 km on the LV95 grid, into tiles/made/structures/: one file a square, in the
buildings' format (pack.py), each structure with EGID 0 and, as its roof's colour, its deck's where that isn't
the streets' (bridges.py).

    nix develop -c python3 source/bernstructures.py

The city publishes the model for download in its geoportal (DWG, IFC, Esri GDB, by area) and
streams the same layers as I3S scene layers for its 3D viewer; this reads the layer `Kunstbauten`
from there (i3s.py). Squares without a structure have no file.

The city's model leaves some bridges out, or parts of them: the motorway's, footbridges, the
Tiefenau bridge's span over the land at its south end. swissSURFACE3D's laser scan classes the
points on a bridge as such (scan.py's scan_ground, for the squares of tiles/made/ground), and
where it has them but the city's model has no structure, a deck is made from them (scan_decks):
its top the scan's, its sides and underside DECK_DEPTH (a small one's SMALL_DEPTH) under it, as the scan can't see them.
Its outline in the scan is as ragged as 1 m cells are, and behind the railings and trees beside it often short, so where the
cadastral survey has the bridge, or the street on it, the outline is the survey's (surveyed). Where the street goes on at its
height just after a gap, the deck goes on to there (landings). The survey has the pillars under
them too. Their railings are streetfurniture.py's."""
import hashlib, math, sys
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from itertools import combinations

import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from citybuildings import once, seen, spread
from pack import pack
from city_ground import Ground
from i3s import SERVER, features
from scan import BRIDGE, STEP, scan_ground
from survey import SOURCE as SURVEY, objects as survey_objects
import bridges
import funicular_stop
import transit_network
import under_bridges
from swissdata import MADE, read_index, write_index

LAYER = SERVER.format('StadtBern_Kunstbauten')
ALL_ROUND = spread(-1, 128)   # directions: a bridge is seen from below too
GAP_HEIGHT = 2    # m: the least of a wall that is missing between two others (end_walls)
SEEN = 0.1        # the share of them from which a face's side is seen: a few find a crack between the parts of a closed box
DECK_AREA = 20    # m²: the least of a deck made from the scan
DECK_WIDTH = 2    # m: nor narrower, unless the survey has it (the scan's bridge points on a railing beside the city's deck)
DECK_DEPTH = 1.0  # m from a deck's top to its underside (a guess: the scan sees only the top)
SMALL_DEPTH = 0.3   # m, a small one's (a footbridge, a path over a track), of up to SMALL_AREA m² (a guess)
SMALL_AREA = 100
PILLAR_ROOM = 1.0 # m from the ground to a deck's underside, at least, for a pillar to be drawn
PILLAR_DOWN = 1.0 # m that it goes into the ground, or the water, whose surface the ground has
CAR_SIDE = 1.6    # m from the middle of a funicular's track, half a car and room beside it
CAR_ROOM = 3.95   # m over the ground there that its cars need (3.3 m on their rails) with a small deck's depth
DECK_EDGE = 2     # m: the most between the corners of its outline, whose heights its top takes
DECK_SMOOTH = 1.5 # m: its top at a point is the mean of the scan's cells this near
DECK_STEP = 0.5   # m: neighbouring cells further apart in height are on different decks (one over
                  # or beside the other, or a deck and its railing)
DECK_HIDDEN = 8   # m: a deck goes on under a higher one across a gap up to twice this
DECK_BEHIND = 1.0 # m: a deck's two parts on either side of a higher one are this near in height at most
OUTLINE = 1.5     # m from the scan's outline of a deck to the survey's, for what the survey doesn't have as a bridge
NARROW = 6        # m: a straight deck up to this wide that the survey hasn't is a footbridge or a lane, as wide all along
FILLS = 0.8       # of its strip that a straight one covers at least
SPUR = 1.0        # m: what the scan has beyond a surveyed bridge and is narrower is a cell of a railing or a tree, not deck
SURVEYED = 0.6    # the share of a surveyed area that the scan must have as the deck, to be taken whole
PAVED = {'Strasse_Weg', 'Trottoir', 'Verkehrsinsel', 'Bahn', 'uebrige_befestigte'}
LANDS = 3.0       # m from a deck's end at most to where the street goes on: the scan's bridge points end before the abutment does
LANDS_STEP = 0.25 # m between the points looked at there, and twice that along the edge
LEVEL = 0.4       # m in height between a deck and the street that it goes on to at most
GOES_ON = 2.0     # m that the street is as high from there on, at least: a wall's top or a patch beside a bridge isn't where it leads
STEEP = 0.2       # m a m that it rises or falls there at most
SETTLED = 0.1     # m that it is off that slope at most
# m that the ground in a gap is lower than the deck half a metre out, or anywhere in it, where the build doesn't raise it to the deck
# (MAX_DIP in build/bridges.mjs, and 1 m more)
GAP_DEEP = 3.5, 4.5
LIP = 1.0         # m from the deck's height to the street's within which its new end takes the street's: a ramp rather than a step
MEETS = 0.02      # m from the city's deck on which one from the scan goes on at its height
CORNER = 20       # degrees that a deck's edge turns at a corner, at least
DECK_CLEAR = 2    # m: what is this far over a deck is higher, and hides it from the scan
SOURCES = {
    'OpenStreetMap (what the paths on bridges are paved with)': {
        'url': 'tiles/bridges.json (source/scanbridges.py)', 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    '3D-Stadtmodell der Stadt Bern, Kunstbauten': {
        'url': 'https://map.bern.ch/geoportal/#/produkt/3D_Stadtmodell',
        'licence': 'Geodaten Stadt Bern: Freie Nutzung. Quellenangabe ist Pflicht (free use, the source must be named)'},
    'swissSURFACE3D': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    "Cadastral survey (the outlines of the scan's decks, and their pillars)": SURVEY,
}


def structures(layer=LAYER, cached='bern-kunstbauten'):
    """The layer's version and {feature id: [triangle, ...]} with each triangle three (east,
    north, height) in m."""
    version, found = features(layer, cached)
    out = defaultdict(list)
    for fid, _, triangles in found:
        out[fid] += [tuple(map(tuple, t)) for t in triangles.tolist()]
    return version, out


def end_walls(tris):
    """The walls that the layer leaves out between two others, as triangles: the Kornhausbrücke's piers have no ends, so that one sees into
    them. Such a gap is between two upright borders with a triangle on one side only, that start and end at the same heights and are closer
    than they are high (a deck's open ends and undersides are wider), where both walls go back to the same side and nothing is between them."""
    at = tris.reshape(-1, 3)
    _, first, ids = np.unique(np.round(at, 2), axis=0, return_index=True, return_inverse=True)
    at = at[first]
    corners = ids.reshape(-1, 3)
    ends, third = np.sort(corners[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2), 1), corners[:, [2, 0, 1]].ravel()
    _, edge, count = np.unique(ends, axis=0, return_inverse=True, return_counts=True)
    along = at[ends[:, 1]] - at[ends[:, 0]]
    border = (count[edge] == 1) & (np.abs(along[:, 2]) > 0.9 * np.linalg.norm(along, axis=1))
    ends, third = ends[border], third[border]
    # the edges that go on from one another are one border
    joined_up = connected_components(coo_matrix((np.ones(len(ends)), ends.T), (len(at),) * 2), False)[1][ends[:, 0]]
    borders = []
    for k in np.unique(joined_up):
        points = at[ends[joined_up == k].ravel()]
        foot, top = points[points[:, 2].argmin()], points[points[:, 2].argmax()]
        if top[2] - foot[2] >= GAP_HEIGHT:
            wall = (at[third[joined_up == k]].mean(0) - points.mean(0))[:2]   # the way its wall goes from it
            borders.append((foot, top, wall / max(np.linalg.norm(wall), 1e-9)))
    gaps = []
    for i, j in combinations(range(len(borders)), 2):
        (foot, top, wall), (foot2, top2, wall2) = borders[i], borders[j]
        high, across = top[2] - foot[2], (foot2 + top2 - foot - top)[:2] / 2
        wide = np.linalg.norm(across)
        if (wide >= high or max(abs(foot2[2] - foot[2]), abs(top2[2] - top[2])) > 0.05 * high or wall @ wall2 < 0.5
                or abs(across @ wall) >= 0.5 * wide):
            continue
        # what has corners in the gap is a wall with an opening under it, as at the Lorrainebrücke's arch
        aside, up = np.linalg.norm(at[:, :2] - (foot + top + foot2 + top2)[:2] / 4, axis=1), (at[:, 2] - foot[2]) / high
        if not ((aside < 0.25 * wide) & (up > 0.05) & (up < 0.95)).any():
            gaps.append((wide, i, j))
    found, closed = [], set()
    for _, i, j in sorted(gaps):   # a border has one wall missing: the narrowest, and not one on to the next pier
        if not closed & {i, j}:
            closed |= {i, j}
            (foot, top, _), (foot2, top2, _) = borders[i], borders[j]
            found += [(foot, foot2, top2), (foot, top2, top)]
    return np.array(found).reshape(-1, 3, 3)


def seen_sides(triangles):
    """The triangles once each, with the end walls that are missing, wound to the side they are seen from, those that are seen from both sides
    both ways: the layer is made to be drawn from both, some of its parts are wound inwards, and the bars of many railings are open boxes.
    Those seen from nowhere stay as they are."""
    tris = once(np.array(triangles))
    tris = np.concatenate([tris, end_walls(tris)])
    front, back = (seen(tris, ALL_ROUND) > SEEN).T
    return np.concatenate([tris[front | ~back], tris[back][:, ::-1]])


def surfaces(triangles):
    """The triangles as walls, those that are no more than a line at a mm dropped: the build
    decides what is the deck, after simplifying (build/build.mjs, `structurePieces`)."""
    return [('WallSurface', list(tri)) for tri in triangles
            if len({tuple(round(c * 1000) for c in p) for p in tri}) == 3]


def in_the_way(cells, heights, ground):
    """Which of the scan's cells of bridges are in the way of a funicular's cars: beside its track (not one of
    its own bridges) and over it by less than its cars need. The scan has a footbridge's stairs and what else
    stands by a track as one with the bridge."""
    nodes, ways, *_ = transit_network.read()
    lines = [shapely.LineString([nodes[n] for n in nds]) for tags, nds in ways.values()
             if tags.get('railway') == 'funicular' and tags.get('gauge') == '1000' and 'bridge' not in tags]
    if not lines:
        return np.zeros(len(cells), bool)
    near = shapely.dwithin(shapely.union_all(lines), shapely.points(cells), CAR_SIDE)
    over = np.full(len(cells), np.nan)
    over[near] = heights[near] - ground.heights(cells[near])
    return near & (over > 1) & (over < CAR_ROOM) | funicular_stop.drawn_here(cells)


def scan_decks(city, sheets, paved):
    """The decks of the bridges the scan sees in the sheets (E, N in km) where the city's
    structures (lists of triangles) aren't: for each its triangles, its deck's colour or None (`paved`: bridges.Paved), and the scan's items it is from."""
    cells, heights, items = [], [], {}
    ground = Ground(MADE / 'ground')
    for sheet in sheets:
        item, z = scan_ground(sheet, BRIDGE)
        j, i = np.nonzero(np.isfinite(z))
        if len(i):
            items[sheet] = item
            cells.append(np.stack([sheet[0] * 1000 + (i + 0.5) * STEP, sheet[1] * 1000 + (j + 0.5) * STEP], 1))
            heights.append(z[j, i])
    if not cells:
        return []
    cells, heights = np.concatenate(cells), np.concatenate(heights)
    free = ~in_the_way(cells, heights, ground)
    cells, heights = cells[free], heights[free]
    # the city's triangles that aren't walls, in plan, with their lowest and highest point
    tris = np.array([t for ts in city for t in ts])
    u, v = tris[:, 1, :2] - tris[:, 0, :2], tris[:, 2, :2] - tris[:, 0, :2]
    tris = tris[np.abs(u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0]) > 2e-6]
    plan, low, high = shapely.polygons(tris[..., :2]), tris[..., 2].min(1), tris[..., 2].max(1)
    middle, city = tris[..., :2].mean(1), shapely.STRtree(plan)
    # the cells of a deck: neighbours without a step between them
    a, b = cKDTree(cells).query_pairs(STEP * 1.01, output_type='ndarray').T
    a, b = (x[np.abs(heights[a] - heights[b]) < DECK_STEP] for x in (a, b))
    _, label = connected_components(coo_matrix((np.ones(len(a)), (a, b)), (len(cells),) * 2), directed=False)
    groups = [g for g in np.split(np.argsort(label), np.cumsum(np.bincount(label))[:-1]) if len(g) * STEP ** 2 >= DECK_AREA]
    decks = []
    for group in joined(groups, cells, heights, low, city):
        # around it, by the height of the nearest of its cells: what is over it (higher decks'
        # cells, the city's bridges), and what the city has at its height
        own, top, tree = cells[group], heights[group], cKDTree(cells[group])
        lo, hi = own.min(0) - DECK_HIDDEN, own.max(0) + DECK_HIDDEN
        near = np.flatnonzero(((cells >= lo) & (cells <= hi)).all(1))
        over = near[heights[near] > top[tree.query(cells[near])[1]] + DECK_CLEAR]
        t = city.query(shapely.box(*lo, *hi))
        at = top[tree.query(middle[t])[1]]
        hidden = shapely.union_all([*shapely.box(*(cells[over] - STEP / 2).T, *(cells[over] + STEP / 2).T),
                                    *plan[t[low[t] > at + DECK_CLEAR]]])
        footprint = shapely.union_all(plan[t[(low[t] <= at + DECK_CLEAR) & (high[t] > at - DECK_CLEAR)]])
        decks += deck(own, tree, top, hidden, footprint, ground, paved, tris[t])
    return [(faces, colour, [items[s] for s in sheets_of(faces) if s in items]) for faces, colour in decks]


def city_heights(points, level, tris):
    """The top of the city's decks (triangles) at points on their edges, within LEVEL of the heights `level` there (not a parapet's); NaN elsewhere."""
    out = np.full(len(points), np.nan)
    k, t = shapely.STRtree(shapely.polygons(tris[..., :2])).query(shapely.points(points), 'dwithin', MEETS)
    a, u, v = tris[t, 0], tris[t, 1] - tris[t, 0], tris[t, 2] - tris[t, 0]
    normal = np.cross(u, v)
    lies = np.abs(normal[:, 2]) > 0.7 * np.linalg.norm(normal, axis=1)
    k, a, normal = k[lies], a[lies], normal[lies]
    z = a[:, 2] - ((points[k] - a[:, :2]) * normal[:, :2]).sum(1) / normal[:, 2]
    near = np.abs(z - level[k]) < LEVEL
    np.fmax.at(out, k[near], z[near])
    return out


def joined(groups, cells, heights, low, city):
    """The decks' cells (`groups` of indices), those of one deck that a higher one hides the middle of as one: their
    nearest cells within twice DECK_HIDDEN and DECK_BEHIND in height, and all between them under what is DECK_CLEAR higher."""
    if len(groups) < 2:
        return groups
    every, trees = cKDTree(cells), [cKDTree(cells[g]) for g in groups]
    boxes = shapely.box(*np.array([[*cells[g].min(0), *cells[g].max(0)] for g in groups]).T)

    def hidden(p, z):
        over = every.query_ball_point(p, STEP)
        t = city.query(shapely.Point(p), 'intersects')
        return (heights[over] > z + DECK_CLEAR).any() or (low[t] > z + DECK_CLEAR).any()

    pairs = []
    for i, k in zip(*shapely.STRtree(boxes).query(boxes, 'dwithin', 2 * DECK_HIDDEN)):
        if i >= k:
            continue
        d, at = trees[k].query(cells[groups[i]])
        near = d.argmin()
        a, b = groups[i][near], groups[k][at[near]]
        if d[near] > 2 * DECK_HIDDEN or abs(heights[a] - heights[b]) > DECK_BEHIND:
            continue
        steps = np.linspace(0, 1, max(3, math.ceil(d[near] / STEP) + 1))[1:-1, None]
        z = max(heights[a], heights[b])
        if all(hidden(p, z) for p in cells[a] * (1 - steps) + cells[b] * steps):
            pairs.append((i, k))
    if not pairs:
        return groups
    a, b = np.array(pairs).T
    count, one = connected_components(coo_matrix((np.ones(len(a)), (a, b)), (len(groups),) * 2), directed=False)
    return [np.concatenate([g for g, o in zip(groups, one) if o == k]) for k in range(count)]


def opened(area, width):
    """The area without what is narrower than `width`."""
    return shapely.buffer(shapely.buffer(area, -width / 2, join_style='mitre'), width / 2, join_style='mitre')


def seamless(area):
    """The area without the gaps of up to 10 cm between its parts."""
    return shapely.buffer(shapely.buffer(area, 0.05, join_style='mitre'), -0.05, join_style='mitre')


def surveyed(area):
    """A deck's area with the survey's outlines: its bridges that the scan has SURVEYED of, whole; and beside them, where
    the survey has the street on the deck as its cover, each paved area to its edge where the deck ends within OUTLINE of it.
    What the survey has neither for, as the scan has it. Returns it all, and the bridges."""
    box = shapely.bounds(area) + (-OUTLINE, -OUTLINE, OUTLINE, OUTLINE)
    share = lambda part: shapely.intersection(part, area).area / part.area if part.area else 0
    found = [p for p in under_bridges.outlines(box, under_bridges.BRIDGE) if share(p) >= SURVEYED]
    bridges = shapely.union_all(found)
    rest = shapely.difference(area, shapely.buffer(bridges, OUTLINE))
    if found:
        rest = opened(rest, SPUR)
    if rest.is_empty:
        return bridges, found
    reach, covers = shapely.difference(shapely.buffer(rest, OUTLINE), bridges), []
    for kind, rings in survey_objects(box, 'LCSF'):
        if kind in PAVED and len(rings[0]) >= 4:
            cover = under_bridges.area(rings)
            # on from the scan's outline only to the cover's own edge, where that is near
            on = shapely.union(shapely.intersection(cover, rest),
                               shapely.intersection(shapely.intersection(cover, reach), shapely.buffer(shapely.boundary(cover), OUTLINE)))
            covers += [p for p in shapely.get_parts(on) if share(p) >= SURVEYED]
    paved = shapely.union_all(covers)
    # what is left where the scan has more: not the ragged strip along an edge
    left = shapely.difference(rest, paved)
    more = shapely.union(shapely.buffer(shapely.buffer(left, -OUTLINE), OUTLINE), shapely.difference(left, shapely.buffer(paved, OUTLINE)))
    whole = shapely.union_all([bridges, paved, more])
    # and what the scan has between these, such as a narrow verge
    between = shapely.buffer(shapely.buffer(whole, OUTLINE, join_style='mitre'), -OUTLINE, join_style='mitre')
    whole = shapely.union(whole, shapely.intersection(between, area))
    return seamless(whole), found


def paved_area(box):
    """What is paved on the ground in a box, as the survey has it."""
    return shapely.union_all([under_bridges.area(rings) for kind, rings in survey_objects(box, 'LCSF') if kind in PAVED and len(rings[0]) >= 4])


def landings(poly, height, ground, street):
    """What a deck (an area, `height` of points on its edge) lacks up to the street it leads to: from each of its ends straight out,
    and from the end's corners on along its sides, over paved ground (`street`, an area), to where that is at the deck's height
    within LANDS and goes on so, if the ground before that is GAP_DEEP lower along DECK_WIDTH."""
    near, further = round(LANDS / LANDS_STEP), round(GOES_ON / LANDS_STEP)
    out = np.arange(1, near + further + 1)[:, None] * LANDS_STEP
    wide = shapely.buffer(street, 0.05)   # the edge of the street is often the deck's too
    found, deep = [], []
    oriented = shapely.orient_polygons(poly)
    for ring in (oriented.exterior, *oriented.interiors):
        c = shapely.get_coordinates(shapely.segmentize(ring, 2 * LANDS_STEP))[:-1]
        after = np.roll(c, -1, 0) - c
        after /= np.hypot(*after.T)[:, None]
        before = np.roll(after, 1, 0)
        turn = np.degrees(np.arctan2(before[:, 0] * after[:, 1] - before[:, 1] * after[:, 0], (before * after).sum(1)))
        corner = np.flatnonzero(np.abs(turn) > CORNER)
        for i, j in zip(corner, np.roll(corner, -1)):
            on = np.arange(i, j + 1 if j > i else j + len(c) + 1) % len(c)
            along = before[on] + after[on]
            along[0], along[-1] = after[i], before[j]
            ways = np.stack([along[:, 1], -along[:, 0]], 1) / np.hypot(*along.T)[:, None]
            # the sides' lines only where they don't lead back over the deck
            first, last = turn[i] > 0, turn[j] > 0
            if first:
                on, ways = np.r_[i, on], np.r_[before[[i]], ways]
            if last:
                on, ways = np.r_[on, j], np.r_[ways, -after[[j]]]
            at = c[on]
            points = at[:, None] + out * ways[:, None]
            paved = np.logical_and.accumulate(shapely.contains_xy(wide, points[:, :near, 0], points[:, :near, 1]), axis=1)
            if not paved.any():
                continue
            over = ground.heights(points.reshape(-1, 2)).reshape(len(at), -1) - height(at)[:, None]
            ahead = np.lib.stride_tricks.sliding_window_view(over, further + 1, axis=1)[:, :near]
            rise = ahead[..., -1] - ahead[..., 0]
            off = np.abs(ahead - ahead[..., :1] - rise[..., None] * np.linspace(0, 1, further + 1)).max(2)
            level = paved & (np.abs(over[:, :near]) < LEVEL) & (np.abs(rise) < STEEP * GOES_ON) & (off < SETTLED)
            k, rows = level.argmax(1), np.arange(len(at))
            lowest = np.where(np.arange(near) < k[:, None], over[:, :near], 0).min(1)
            low = (over[:, round(0.5 / LANDS_STEP) - 1] < -GAP_DEEP[0]) | (lowest < -GAP_DEEP[1])
            lands, tips = np.flatnonzero(level.any(1) & (lowest < -LEVEL)), points[rows, k]
            for a, b in zip(lands, lands[1:]):
                # from a corner to the nearest point that lands: between them straight out leads off the street
                if b == a + 1 or (first and a == 0) != (last and b == len(at) - 1) and math.dist(at[a], at[b]) < LANDS:
                    found.append(shapely.convex_hull(shapely.multipoints([at[a], at[b], tips[a], tips[b]])))
                    deep += [shapely.LineString([at[q], (at[a] + at[b]) / 2]) for q in (a, b) if low[q]]
    if not deep:
        return shapely.Polygon()
    # a gap is closed along all of it or not at all: if it is so deep for the least width of a deck
    found = shapely.get_parts(shapely.union_all(found))
    along = shapely.length(shapely.intersection(shapely.buffer(found, 0.01), shapely.union_all(deep)))
    found = found[along >= DECK_WIDTH]
    return shapely.intersection(shapely.union_all(found), street)


def straight(area):
    """A narrow deck as the scan has it, in cells of 1 m, as a strip of the same length and area, if it is straight."""
    box = shapely.oriented_envelope(area)
    a, b, c = shapely.get_coordinates(box)[:3]
    if math.dist(a, b) < math.dist(b, c):
        a, b, c = b, c, a + c - b
    length, wide = math.dist(a, b), math.dist(b, c)
    width = area.area / length
    if width > NARROW or length < 1.5 * width:
        return area
    across = (c - b) / wide
    middle = (shapely.get_coordinates(area.centroid)[0] - a) @ across
    p, q = a + (middle - width / 2) * across, a + (middle + width / 2) * across
    strip = shapely.Polygon([p, p + b - a, q + b - a, q])
    fits = shapely.intersection(strip, area).area >= FILLS * strip.area and shapely.buffer(strip, STEP).contains(area)
    return strip if fits else area


def sheets_of(faces):
    """The sheets of 1 km (E, N in km) that faces' box touches."""
    corners = np.array([p[:2] for f in faces for p in f])
    (e0, n0), (e1, n1) = corners.min(0), corners.max(0)
    return [(e, n) for e in range(math.floor(e0 / 1000), math.floor(e1 / 1000) + 1)
            for n in range(math.floor(n0 / 1000), math.floor(n1 / 1000) + 1)]


def deck(cells, tree, heights, hidden, footprint, ground, paved, city=np.empty((0, 3, 3))):
    """The triangles and colours of the decks from a deck's cells (centres, and a cKDTree of them) and their
    heights: the cells as one area, on under what is over it (`hidden`) where that hides it from the
    scan, its outline the survey's (surveyed) or straightened (not the cells' steps), without what is too narrow or small, and
    without what the city has (`footprint`), whose decks' height it takes where it meets them (its triangles there, `city`)."""
    area = shapely.union_all(shapely.box(*(cells - STEP / 2).T, *(cells + STEP / 2).T))
    closed = shapely.buffer(shapely.buffer(area, DECK_HIDDEN, join_style='mitre'), -DECK_HIDDEN, join_style='mitre')
    area = shapely.union(area, shapely.intersection(closed, hidden))
    area, bridges = surveyed(shapely.simplify(area, STEP))
    area = shapely.difference(shapely.simplify(area, 0.05), footprint)
    wide = opened(area, DECK_WIDTH)
    # a bridge of the survey's may be narrower, unless it is the strip that is left beside the city's deck
    own = [p for p in bridges if shapely.intersection(p, footprint).area < (1 - SURVEYED) * p.area]
    area = seamless(shapely.difference(shapely.union_all([wide, *own]), footprint))

    def tops(points):
        return np.array([heights[k].mean() if k else heights[tree.query(c)[1]] for c, k in zip(points, tree.query_ball_point(points, DECK_SMOOTH))], float)

    street = paved_area(shapely.bounds(area) + (-LANDS, -LANDS, LANDS, LANDS))
    decks = []
    for poly in shapely.get_parts(area):
        if poly.area < DECK_AREA:
            continue
        if not poly.interiors and not any(shapely.intersects(poly, p) for p in bridges):
            poly = max(shapely.get_parts(shapely.difference(straight(poly), footprint)), key=shapely.area)
        poly = shapely.segmentize(shapely.Polygon(poly.exterior, [r for r in poly.interiors if shapely.Polygon(r).area >= DECK_AREA]), DECK_EDGE)
        seen, reach = poly, shapely.difference(landings(poly, tops, ground, street), footprint)
        if not reach.is_empty:
            whole = seamless(shapely.union(poly, shapely.simplify(reach, 0.05)))
            poly = shapely.segmentize(max(shapely.get_parts(whole), key=shapely.area), DECK_EDGE)
        # the top between the outline's corners (a constrained triangulation keeps it within the
        # outline and on the sides' edges), facing up
        top = shapely.orient_polygons(shapely.get_parts(shapely.constrained_delaunay_triangles(poly)))
        corners = np.unique(shapely.get_coordinates(top), axis=0)
        level, on = tops(corners), ground.heights(corners)
        # where it lands, as high as the street
        lands = (shapely.distance(seen, shapely.points(corners)) > 0.1) & (np.abs(on - level) < LIP)
        level = np.where(lands, on, level)
        meets = city_heights(corners, level, city)
        level = np.where(np.isfinite(meets), meets, level)
        height = dict(zip(map(tuple, corners), level.tolist()))
        colour, thin = paved.on(seen)
        depth = SMALL_DEPTH if thin or seen.area <= SMALL_AREA else DECK_DEPTH
        corner = lambda c, down=0: (float(c[0]), float(c[1]), height[tuple(c)] - down)
        faces = []
        for t in top:
            ring = [tuple(c) for c in shapely.get_coordinates(t)[:3]]
            faces += [tuple(corner(c) for c in ring), tuple(corner(c, depth) for c in ring[::-1])]
        # the sides, facing out (the outline counter-clockwise, holes clockwise)
        poly = shapely.orient_polygons(poly)
        for r in [poly.exterior, *poly.interiors]:
            ring = [tuple(c) for c in shapely.get_coordinates(r)]
            for p, q in zip(ring, ring[1:]):
                faces += [(corner(p, depth), corner(q, depth), corner(q)), (corner(p, depth), corner(q), corner(p))]
        under = lambda at: float(heights[tree.query(at)[1]]) - depth
        decks.append((faces + pillars(seen, under, ground), colour))
    return decks


def pillars(area, under, ground):
    """The sides of the survey's pillars under a deck, up to its underside (`under` of a point)."""
    faces = []
    for pillar in under_bridges.outlines(shapely.bounds(area), 'Pfeiler'):
        if shapely.intersection(pillar, area).area < pillar.area / 2:
            continue
        ring = shapely.get_coordinates(shapely.orient_polygons(pillar).exterior)
        foot, top = float(ground.heights(ring).min()), under(shapely.get_coordinates(pillar.centroid)[0])
        if not foot < top - PILLAR_ROOM:
            continue
        foot -= PILLAR_DOWN
        for p, q in zip(ring.tolist(), ring[1:].tolist()):
            faces += [((*p, foot), (*q, foot), (*q, top)), ((*p, foot), (*q, top), (*p, top))]
    return faces


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    version, found = structures()
    with ProcessPoolExecutor() as pool:
        found = dict(zip(found, pool.map(seen_sides, found.values())))
    sheets = sorted(tuple(map(int, k.split('-'))) for k in read_index()['ground']['squares'])
    decks = scan_decks(found.values(), sheets, bridges.Paved(bridges.found()))
    print(f'swissSURFACE3D: {len(decks)} decks the city\'s model doesn\'t have, {sum(len(d) for d, *_ in decks)} triangles', file=sys.stderr)
    squares = defaultdict(list)
    for fid, triangles, colour in [(*f, None) for f in sorted(found.items())] + [(('scan', used), d, colour) for d, colour, used in decks]:
        s = surfaces(triangles)
        if not s:
            continue
        pts = [p for _, tri in s for p in tri]
        # in the square of the middle of its box, as the build puts it in a leaf
        middle = [(min(p[k] for p in pts) + max(p[k] for p in pts)) / 2 for k in (0, 1)]
        squares[(math.floor(middle[0] / 1000), math.floor(middle[1] / 1000))].append((fid, s, colour))
    folder = MADE / 'structures'
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob('*.bin'):
        old.unlink()
    tiles = {}
    for (e, n), items in sorted(squares.items()):
        name = f'{e}-{n}'
        # by the layer's id for each, so that the order is fixed
        data = pack([(0, s, colour) for _, s, colour in items], (e * 1000, n * 1000))
        (folder / f'{name}.bin').write_bytes(data)
        triangles = sum(len(s) for _, s, _ in items)
        scanned = sorted({i for fid, *_ in items if isinstance(fid, tuple) for i in fid[1]})
        sources = {}
        if any(not isinstance(fid, tuple) for fid, *_ in items):
            sources['3D-Stadtmodell der Stadt Bern, Kunstbauten'] = f'{LAYER}, version {version}'
        if scanned:
            sources['swissSURFACE3D'] = scanned
        tiles[name] = {'structures': len(items), 'triangles': triangles, 'bytes': len(data),
                       'sha256': hashlib.sha256(data).hexdigest(), 'sources': sources}
        print(f'{name}: {len(items)} structures, {triangles} triangles, {len(data) // 1024} KB', file=sys.stderr)
    write_index('structures', tiles, {'sources': SOURCES}, replace=True, folder=MADE)


if __name__ == '__main__':
    main()
