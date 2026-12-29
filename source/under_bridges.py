"""The ground under bridges, for swissground.py: the laser scan sees none there, and swissALTI3D's bare earth, which
fills its other holes, is drawn across from one bank to the other and has banks lying on the tracks and roads that go through.

The cadastral survey has the bridges' outlines, and in them the cover of what lies below. What goes through under one
(a street or a railway) comes out on the bridge's sides, where the scan sees it. So where the ground on it is higher
than at all of these (OFF), it is a bank that isn't there, and is made the smoothest surface between what is
round it on that street or railway (Laplace's equation, nothing across the cover's edge). The street that leads onto the bridge has
the same cover and touches it too, but there the ground is as high as the deck (LEVEL), and doesn't count. What
lies beside it under the bridge moves with it, less and less towards the ground that the scan sees. Where the survey has a tunnel or an
underpass its cover is that of the street on top, and the ground stays as it is."""
import numpy as np
import shapely
from scipy.ndimage import binary_dilation, label, median_filter
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import spsolve
from scipy.spatial import cKDTree

from survey import objects as survey_objects

BRIDGE, TUNNEL = 'Bruecke_Passerelle', 'Tunnel_Unterfuehrung_Galerie'
# the covers that go through under a bridge, those of one line together (a street with its sidewalks)
THROUGH = (('Strasse_Weg', 'Trottoir', 'Verkehrsinsel'), ('Bahn',))
LEVEL = 1.5       # m: ground this near a deck's height is what leads onto it
BESIDE = 4        # m: from a deck this near
SEEDS = 3         # cells of the scan's ground beside it that tell the height of what goes through, at least
OFF = 0.3         # m higher than all of these
ROUND = 2         # cells round what is wrong that are made anew with it
DECKED = 0.3      # the share of what goes through that the scan must have the deck over: else its height isn't known
SIDES = ((0, 1), (1, 0), (0, -1), (-1, 0))


def outlines(box, kind):
    """The survey's bridges or tunnels (`kind`) that meet the box, as shapely areas, the smallest first."""
    return areas_of(survey_objects(box, 'SOSF'), kind)


def areas_of(objects, kind):
    """The areas of a kind among the survey's objects (kind, rings), the smallest first."""
    found = [area(rings) for k, rings in objects if k == kind and len(rings[0]) >= 4]
    return sorted((p for p in found if not p.is_empty), key=lambda p: p.area)


def area(rings):
    """One of the survey's areas, without lines or points where it crosses itself."""
    return shapely.make_valid(shapely.Polygon(rings[0], [r for r in rings[1:] if len(r) >= 4]), method='structure', keep_collapsed=False)


def smoothest(z, unknown, known):
    """Sets z on the cells `unknown` to the smoothest surface between the cells `known`: each the mean of its
    neighbours among both. Those that no known one is connected to stay as they are."""
    parts, _ = label(unknown)
    found = np.isin(parts, parts[binary_dilation(known) & unknown])
    count = int(found.sum())
    if not count:
        return
    number = np.full(z.shape, -1)
    number[found] = np.arange(count)
    j, i = np.nonzero(found)
    rows, cols, degree, right = [], [], np.zeros(count), np.zeros(count)
    for dj, di in SIDES:
        jj, ii = j + dj, i + di
        inside = (jj >= 0) & (jj < z.shape[0]) & (ii >= 0) & (ii < z.shape[1])
        me, jj, ii = np.flatnonzero(inside), jj[inside], ii[inside]
        other, seen = number[jj, ii], known[jj, ii]
        rows.append(me[other >= 0])
        cols.append(other[other >= 0])
        degree[me] += (other >= 0) | seen
        right[me[seen]] += z[jj[seen], ii[seen]]
    rows, cols = np.concatenate(rows), np.concatenate(cols)
    every = np.arange(count)
    a = coo_matrix((np.concatenate([degree, -np.ones(len(rows))]), (np.concatenate([every, rows]), np.concatenate([every, cols]))),
                   (count, count)).tocsc()
    z[found] = spsolve(a, right)


def fill(z, seen, deck, centres, covers, bridges, tunnels):
    """The heights z (rows north, columns east) without the banks on what goes through under the bridges. `seen`: where
    the scan has the ground; `deck`: the scan's heights of bridges, or NaN; `centres`: the cells' (east, north), rows x
    columns x 2; `covers`: {kind: area}; `bridges`, `tunnels`: areas (outlines()). Returns the heights and which cells
    of what goes through were made anew."""
    within = lambda area: shapely.contains_xy(area, centres[..., 0], centres[..., 1])
    out, made = z.copy(), np.zeros(z.shape, bool)
    if not bridges:
        return out, made
    step = centres[0, 1, 0] - centres[0, 0, 0]
    # the scan's heights without single cells that are partly a wall
    smooth = np.where(seen, np.minimum(median_filter(z, 3), z), z)
    closed = ~seen & ~within(shapely.union_all(tunnels))
    lines = [within(shapely.union_all([covers[k] for k in kinds if k in covers])) for kinds in THROUGH]
    under, reach = np.zeros(z.shape, bool), round(BESIDE / step)
    for bridge in bridges:
        # its cells, with what is just outside it, as the scan's hole is some cells wider than the survey's outline
        (e0, n0, e1, n1), (ce, cn) = bridge.bounds, centres[0, 0]
        cut = (slice(max(int((n0 - cn) / step) - reach, 0), max(int((n1 - cn) / step) + reach + 2, 0)),
               slice(max(int((e0 - ce) / step) - reach, 0), max(int((e1 - ce) / step) + reach + 2, 0)))
        at = centres[cut]
        if not at.size:
            continue
        inside = shapely.contains_xy(shapely.buffer(bridge, step), at[..., 0], at[..., 1])
        own = np.isfinite(deck[cut]) & shapely.contains_xy(bridge, at[..., 0], at[..., 1])
        if not own.any():
            continue
        ground = seen[cut]
        # what leads onto the bridge: near one of its cells, in plan and in height
        scale = lambda cells, heights: np.column_stack([at[cells] / BESIDE, heights[cut][cells] / LEVEL])
        level = np.zeros(ground.shape, bool)
        level[ground] = np.isfinite(cKDTree(scale(own, deck)).query(scale(ground, z), p=np.inf, distance_upper_bound=1)[0])
        # a deck of another bridge under this one, whose height counts for what comes out onto it
        lower = np.isfinite(deck[cut]) & ~own
        lower[lower] = deck[cut][lower] < deck[cut][own][cKDTree(at[own]).query(at[lower])[1]] - 2 * LEVEL
        hidden = inside & closed[cut] & ~made[cut]
        under[cut] |= hidden
        for line in lines:
            parts, count = label(hidden & line[cut])
            for part in range(1, count + 1):
                cells = parts == part
                ring = binary_dilation(cells) & line[cut]
                beside = ring & ground & ~level
                if beside.sum() < SEEDS or own[cells].mean() < DECKED:
                    continue
                highest = max(smooth[cut][beside].max(), deck[cut][ring & lower].max(initial=-np.inf))
                wrong = cells & (z[cut] > highest + OFF)
                if not wrong.any():
                    continue
                wrong = binary_dilation(wrong, iterations=ROUND) & cells
                heights = np.where(cells, out[cut], smooth[cut])
                smoothest(heights, wrong, beside | cells & ~wrong)
                out[cut] = np.where(wrong, heights, out[cut])
                made[cut] |= wrong
    if not made.any():
        return out, made
    # what lies beside it moves with it
    moved, bank = out - z, under & ~np.logical_or.reduce(lines)
    smoothest(moved, bank, ~bank)
    return z + moved, made
