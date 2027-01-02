"""What swissSURFACE3D's laser scan shows on a road: the paint, which reflects the laser more strongly than asphalt does, and
the kerbs, as steps. This only recognises: lines along a road (Road.line), the rhythm of dashes or bars (rhythm), a
Symbol by its outline (Road.symbols) and kerbs (Road.kerbs). What to look for and what to draw where nothing is seen are
the rules of who asks: motorway.py, and bridge_lanes.py for the roads on bridges, where the cadastral survey has no street's edges.

The points within NEAR m of those roads are kept in ~/.cache/bern-3d/downloads, one file for each square, as reading
them out of a square's whole point cloud takes half a minute. scan.py reads the clouds too, without the reflection:
GitHub keeps what it makes by that file's contents, so this has a reader of its own."""
import hashlib, itertools, zipfile
from typing import NamedTuple

import numpy as np
import shapely
from scipy import ndimage
from scipy.spatial import cKDTree

from scan import scan_item
from swissdata import CACHE, fetch

NEAR = 16          # m from a road's axis
BIN = 0.1          # m across the road
WINDOW = 30        # m along the road that one measurement takes together
BRIGHT = 1.35      # of the road round it, how strongly paint reflects at least (1.7 to 2.3 for lines in good state)
BENDS = 1.0        # how much brighter a line must be to be followed 1 m sideways from one window to the next
# Set by what is found where nothing is painted: in the middle of 104 stretches of lane one in 208 searches for dashes is over
# RHYTHM, where real ones are at 1.7.
RHYTHM = 1.3       # how much more strongly a line's dashes must reflect than its gaps
RHYTHM_CELL = 0.25 # m
SYMBOL_STEP = 0.25 # m
SYMBOL_NEAR = 1.5  # m from where its faintest stroke is clearest to the place of a whole symbol
CAR = 0.25         # m above the road
KERB = 0.06, 0.25  # m, the height of a kerb


class Symbol(NamedTuple):
    """A painted symbol, as it is looked for: outlines in m ahead of an origin and to the left."""
    strokes: list            # what is painted, each of which has to be bright
    bare: shapely.Polygon    # beside them, without paint, where a line that looks like a stroke would go on
    least: float             # how much more strongly than the road its faintest stroke reflects, to be one
    apart: float             # m between two, at least


def between(one, two):
    """The area between two lines of corners that go the same way."""
    return shapely.make_valid(shapely.Polygon(np.vstack([one, two[::-1]])))


def read(path):
    """(east, north, height, reflection) of a zipped LAS file's points, in chunks."""
    with zipfile.ZipFile(path) as z, z.open(z.namelist()[0]) as las:
        head = las.read(227)
        offset, = np.frombuffer(head, '<u4', 1, 96)
        length, count = int(np.frombuffer(head, '<u2', 1, 105)[0]), int(np.frombuffer(head, '<u4', 1, 107)[0])
        if head[25] >= 4:   # LAS 1.4: the count of 64 bits, after the header's first 227 bytes
            head += las.read(375 - 227)
            count = int(np.frombuffer(head, '<u8', 1, 247)[0])
        scale, origin = np.frombuffer(head, '<f8', 3, 131), np.frombuffer(head, '<f8', 3, 155)
        las.read(int(offset) - len(head))
        record = np.dtype({'names': ['x', 'y', 'z', 'i'], 'formats': ['<i4', '<i4', '<i4', '<u2'], 'offsets': [0, 4, 8, 12], 'itemsize': length})
        while count and (data := las.read(min(1 << 20, count) * length)):
            p = np.frombuffer(data[:len(data) // length * length], record)
            count -= len(p)
            yield np.c_[p['x'] * scale[0] + origin[0], p['y'] * scale[1] + origin[1], p['z'] * scale[2] + origin[2], p['i']]


def points(square, lines):
    """The scan's points of a square near `lines`: (east, north, height, reflection)."""
    box = shapely.box(square[0] * 1000, square[1] * 1000, square[0] * 1000 + 1000, square[1] * 1000 + 1000).buffer(NEAR)
    near = [shapely.get_coordinates(shapely.segmentize(part, 4)) for line in lines if not (part := shapely.intersection(line, box)).is_empty]
    if not near:
        return np.zeros((0, 4))
    near = np.round(np.concatenate(near), 2)
    item, url = scan_item(square)
    kept = CACHE / f'{item}-roads-{hashlib.sha256(near.tobytes()).hexdigest()[:12]}.npy'
    if not kept.exists():
        tree = cKDTree(near)
        found = [p[np.isfinite(tree.query(p[:, :2], distance_upper_bound=NEAR)[0])] for p in read(fetch(url, f'{item}.las.zip'))]
        part = kept.with_suffix('.part.npy')
        np.save(part, np.concatenate(found).astype(np.float64))
        part.replace(kept)
    return np.load(kept)


def shown(s, bright, start, period, dash):
    """How much more strongly points at `s` m along something reflect on the dashes of a rhythm than between them."""
    on = (s - start) % period < dash
    return bright[on].mean() / bright[~on].mean() if on.sum() > 10 and (~on).sum() > 10 else 0.0


class Scan:
    """The scan's points near `lines` (the same ones each time, as the extracts are kept by them), in squares of 1 km."""

    def __init__(self, squares, lines):
        self.squares, self.lines, self.read = squares, lines, {}

    def cloud(self, bounds):
        """The points in a box."""
        (e0, n0), (e1, n1) = np.reshape(bounds, (2, 2))
        found = [np.zeros((0, 4))]
        for square in itertools.product(range(int(e0 // 1000), int(e1 // 1000) + 1), range(int(n0 // 1000), int(n1 // 1000) + 1)):
            if square in self.squares:
                if square not in self.read:
                    self.read[square] = points(square, self.lines)
                p = self.read[square]
                found.append(p[(p[:, 0] > e0) & (p[:, 0] < e1) & (p[:, 1] > n0) & (p[:, 1] < n1)])
        return np.concatenate(found)

    def road(self, axis):
        """The Road along an axis, or None where there is no scan."""
        cloud = self.cloud(axis.buffer(NEAR).bounds)
        return Road(axis, cloud) if len(cloud) > 200 else None


def best_way(gain, bend):
    """Which cell of each row a line goes through that gains the most of them all; `bend`: what a cell to the side costs."""
    cells = np.arange(gain.shape[1])
    turn = bend * np.abs(cells[:, None] - cells[None])
    best, came = gain[0], []
    for row in gain[1:]:
        total = best[None] - turn
        came.append(total.argmax(1))
        best = total.max(1) + row
    at = [int(best.argmax())]
    for back in came[::-1]:
        at.append(int(back[at[-1]]))
    return np.array(at[::-1])


def rhythm(s, bright, dash, gap):
    """Where points at `s` m along something are brighter at a regular distance, as on dashes or the bars of a hatching: (the start of a dash,
    the length of one with its gap, as measured, how much brighter they are), or None if they aren't."""
    if len(s) < 100:
        return None
    best = 0, 0, 0
    for period in (dash + gap) * np.linspace(0.98, 1.02, 41):
        cells = round(period / RHYTHM_CELL)
        cell = (s % period / period * cells).astype(int) % cells
        mean = np.bincount(cell, bright, cells) / np.maximum(np.bincount(cell, minlength=cells), 1)
        wide = round(dash / RHYTHM_CELL)
        inside = np.convolve(np.r_[mean, mean[:wide - 1]], np.ones(wide), 'valid')
        first = int(inside.argmax())
        share = inside[first] / wide / max((mean.sum() - inside[first]) / (cells - wide), 1e-9)
        best = max(best, (share, first * period / cells, period))
    return (best[1], best[2], best[0]) if best[0] > RHYTHM else None


class Road:
    """The scan along a road's axis: each point's way along it and its distance to the left of it."""

    def __init__(self, axis, cloud):
        corners = shapely.get_coordinates(shapely.segmentize(axis, 2))
        step = np.diff(corners, axis=0)
        length = np.hypot(*step.T)
        at = np.r_[0, np.cumsum(length)]
        cloud = cloud[np.isfinite(cKDTree(corners).query(cloud[:, :2], distance_upper_bound=NEAR)[0])]
        # of each point the segment whose middle is nearest
        k = cKDTree((corners[1:] + corners[:-1]) / 2).query(cloud[:, :2])[1]
        along, r = step[k] / length[k, None], cloud[:, :2] - corners[k]
        self.s, self.left = at[k] + (r * along).sum(1), along[:, 0] * r[:, 1] - along[:, 1] * r[:, 0]
        self.z, self.bright, self.length = cloud[:, 2], cloud[:, 3], at[-1]
        self.shines = self.low = None

    def windows(self):
        return np.arange(0, max(self.length - WINDOW / 2, 1), WINDOW / 2)

    def profile(self, start, values, share=0.5):
        """Across the road from `start` on, over WINDOW m: the value that a `share` of the points has less than, of their `values` at road height by
        BIN from -NEAR to NEAR; NaN where there are too few."""
        here = (self.s >= start) & (self.s < start + WINDOW)
        middle = here & (np.abs(self.left) < 1.5)
        out = np.full(round(2 * NEAR / BIN), np.nan)
        if middle.sum() < 20:
            return out
        here &= np.abs(self.z - np.median(self.z[middle])) < 1.0
        cell, v = np.floor((self.left[here] + NEAR) / BIN).astype(int), values[here]
        inside = (cell >= 0) & (cell < len(out))
        cell, v = cell[inside], v[inside]
        v = v[np.lexsort((v, cell))]   # cell by cell, each from its lowest value up
        many = np.bincount(cell, minlength=len(out))
        pick = np.cumsum(many) - many + np.floor(share * np.maximum(many - 1, 0)).astype(int)
        enough = many >= 4
        out[enough] = v[pick[enough]]
        return out

    def shine(self):
        """[(way along the axis, how much more strongly than what is round it each BIN across the road reflects)]."""
        if self.shines is None:
            self.shines = []
            for start in self.windows():
                p = self.profile(start, self.bright, 0.7)
                if np.isnan(p).mean() < 0.8:
                    p = np.where(np.isnan(p), np.nanmedian(p), p)
                    self.shines.append((min(start + WINDOW / 2, self.length), ndimage.uniform_filter1d(p / ndimage.median_filter(p, round(2.5 / BIN)), 2)))
        return self.shines

    def line(self, where, reach, most=np.inf):
        """A line along the road that is some `where` m left of the axis, within `reach` and at most `most` m further left: [(way along the axis, m left of the
        axis)] of the windows that show it. Of all the ways through the windows it is the brightest that bends little,
        so that single bright spots and other lines don't draw it away."""
        offsets = -NEAR + (np.arange(round(2 * NEAR / BIN)) + 0.5) * BIN
        near = np.flatnonzero((np.abs(offsets - where) < reach) & (offsets - where < most))
        rows = self.shine()
        if not rows or not len(near):
            return np.zeros((0, 2))
        shines = np.array([p[near] for _, p in rows])
        gain = np.clip(shines - 1, 0, 1) - 0.1 * np.abs(offsets[near] - where)
        at = best_way(gain, BENDS * BIN)
        seen = shines[np.arange(len(at)), at] > BRIGHT
        return np.c_[[s for s, _ in rows], offsets[near[at]]][seen]

    def rhythm(self, at, where, dash, gap):
        """rhythm() of a dashed line along the road that is `where` m left of the axis at `at` m along it."""
        on = np.abs(self.left - np.interp(self.s, at, where)) < 0.12
        return rhythm(self.s[on], self.bright[on], dash, gap) if self.length > 3 * (dash + gap) else None

    def clear(self):
        """Which points are on the road itself and not on what drives there: within CAR of its height round them."""
        if self.low is None:
            s = np.clip(self.s, 0, self.length)
            part = (s / 10).astype(int)
            order = np.lexsort((self.z, part))
            many = np.bincount(part)
            first = np.cumsum(many) - many
            have = np.flatnonzero(many)
            # along the road by what is low over 10 m, then across it
            level = self.z - np.interp(self.s, 10 * have + 5, self.z[order][(first + many // 5)[have]])
            strip = (s / 40).astype(int) * 1000 + ((self.left + NEAR) / 0.5).astype(int)
            _, strip = np.unique(strip, return_inverse=True)
            self.low = level - ndimage.median(level, strip, np.arange(strip.max() + 1))[strip] < CAR
        return self.low

    def symbols(self, symbol, at, where):
        """Where the scan shows a Symbol whose origin is about `where` m left of the axis at `at` m along it: [(way along the axis, m left
        of it)]. Of two that are too near the clearer one counts. Vehicles don't."""
        strokes, bare = symbol.strokes, symbol.bare
        x, y = self.s, self.left - np.interp(self.s, at, where)
        whole = shapely.union_all(strokes)
        (x0, _, x1, _), (behind, low, _, high) = whole.bounds, whole.union(bare).bounds
        use = np.flatnonzero(self.clear() & (y > low - 0.5) & (y < high + 0.5))
        use = use[np.argsort(x[use])]
        x, y, bright = x[use], y[use], self.bright[use]
        if len(x) < 100:
            return []
        # what goes on along the whole lane: worn wheel tracks, lines beside it
        across = np.unique((y / 0.2).astype(int), return_inverse=True)[1]
        bright = bright / ndimage.median(bright, across, np.arange(across.max() + 1))[across]
        shapely.prepare([whole, bare, *strokes])
        found, fits = [], []
        for start in np.arange(at[0] - x0, at[-1] - x1, SYMBOL_STEP):
            here = slice(*np.searchsorted(x, (start + behind - 0.5, start + x1 + 0.5)))
            for aside in np.arange(-4, 5) * 0.1:
                px, py, b = x[here] - start, y[here] - aside, bright[here]
                road = ~shapely.contains_xy(whole, px, py)
                parts = [b[shapely.contains_xy(stroke, px, py)] for stroke in strokes]
                # enough of each free of vehicles
                if road.sum() < 20 or any(len(part) < 5 * stroke.area for part, stroke in zip(parts, strokes)):
                    continue
                road = b[road].mean()
                share, beside = min(part.mean() for part in parts) / road, b[shapely.contains_xy(bare, px, py)]
                fits.append((np.concatenate(parts).mean() / road, start, aside))
                if share > symbol.least and (len(beside) < 3 or beside.mean() / road < 1 + (share - 1) / 3):
                    found.append((share, start))
        places = []
        for _, start in sorted(found, reverse=True):
            if all(abs(start - other) > symbol.apart for other, _ in places):
                # the faintest stroke tells that it is one, all of them together where
                _, start, aside = max(fit for fit in fits if abs(fit[1] - start) <= SYMBOL_NEAR)
                places.append((float(start), float(np.interp(start, at, where) + aside)))
        return sorted(places)

    def kerbs(self, least):
        """[(way along the axis, right kerb, left kerb)] in m left of the axis, NaN where none is seen: the nearest step up on
        either side from `least` m outwards."""
        out, half = [], round(0.5 / BIN)
        for start in self.windows():
            p = self.profile(start, self.z)
            sides = []
            for side in (-1, 1):
                h = p[round(NEAR / BIN):] if side > 0 else p[:round(NEAR / BIN)][::-1]
                kerb = np.nan
                for c in range(round(least / BIN), len(h) - half - 2):
                    inner, outer = h[c - half:c], h[c + 1:c + 1 + half]
                    if (np.isfinite(inner).sum() > 2 and np.isfinite(outer).sum() > 2
                            and KERB[0] < np.nanmedian(outer) - np.nanmedian(inner) < KERB[1]):
                        # the steepest place of the step
                        rise = [np.nanmedian(h[k + 1:k + 4]) - np.nanmedian(h[k - 3:k]) if np.isfinite(h[k - 3:k + 4]).sum() > 4 else 0
                                for k in range(c, c + half)]
                        kerb = side * (c + int(np.argmax(rise)) + 0.5) * BIN
                        break
                sides.append(kerb)
            out.append((start + WINDOW / 2, *sides))
        return np.array(out).reshape(-1, 3)
