"""The ground as a triangulated surface (a TIN), for swissground.py.

A regular grid of heights can't follow a kerb or the edge of a garden: a triangle reaching from the
street to a corner in the garden behind a wall lifts the street's edge by a metre. The usual way
for a terrain model with roads is a TIN with the road's edges as breaklines; here the edges of the
cadastral survey's streets and sidewalks are the breaklines, so every kerb and the edge of every
street is an edge of the triangles. scipy's Delaunay triangulation doesn't keep given edges, so the
breaklines are split at their middle until each piece is an edge of it (a conforming Delaunay
triangulation, one of the usual ways to put breaklines into a TIN).

Between the breaklines the points come from the terrain's grid (smoothed on streets,
ground_streets): greedy insertion (Garland and Heckbert's, as in Mapbox's martini and
delatin) adds, in every triangle, the point the surface misses most, until it misses none by more
than TOLERANCE (TOLERANCE_STREET on streets and sidewalks, where lines lie on them and kerbs meet
them), the same everywhere. Flat ground takes few triangles, rough ground many.

The sidewalks are too narrow for the terrain's grid to tell their surface (2 m gave slopes of 100%
where it blends a sidewalk with the garden behind it). They are built as road models build a
footway, from a cross-section: along its length a sidewalk follows the street's edge (the nearest
point of the kerb, with the street's height there from a profile along the kerb), KERB above it, rising CROSS_FALL away from
the street (the city of Bern's standard for sidewalks: at most 2%; its lowered kerbs show 4 cm).
A sidewalk further than REACH from a street (a path, a square) takes the terrain. Where a
sidewalk meets the street or anything else, a kerb joins the two, reaching KERB_DOWN below the
lower, so no gap shows. The sidewalks' tops and kerbs are part of the ground's mesh.

Behind a sidewalk there is often a retaining wall or a bank. The terrain's cells blur a wall over a
metre or two, so its height right at the sidewalk's edge is that of the wall's foot, its top or
anything between, by how the cells happen to lie, and a wall drawn from it has a ragged top. A
survey gives such a wall two breaklines, its foot and its top. Here the foot is the sidewalk and
the top comes from the ground behind, which the wall doesn't blur: taken BEHIND the edge and carried
back to it at the slope the ground has there (behind_profile). Level ground behind makes an upright wall, a
bank rising evenly from the sidewalk none.

A railway platform (platforms.py) is built as a sidewalk too, but with a surface of its own height instead of one over a
kerb: beside it the track's bed is carried up to its edge as the ground behind a sidewalk is.

The upper edge of a wall that the survey has (ground_walls.py) is a breakline with two heights: each triangle takes
there the one of the side it lies on, and upright faces join them, as a kerb does. A sidewalk at the foot of such a
wall needs nothing carried up to it."""
import math

import numpy as np
import shapely
from scipy.ndimage import gaussian_filter1d
from scipy.spatial import Delaunay, QhullError, cKDTree

import ground_cache
from ground_streets import mask
from ground_walls import ASIDE, LEVELS, STEP, sides_of
from swissdata import union

TOLERANCE = 0.30           # m off the terrain
TOLERANCE_STREET = 0.08    # m off it on streets and sidewalks
SHORTEST = 0.05           # m: a breakline's piece isn't split further
LONGEST = 4               # m: nor is one left longer
STRIP, APART = 0.4, 0.1   # m between two lines whose corners are to face each other, and between two corners on one
NEAR = 12                 # m round a split that is triangulated again before the whole square is
SNAP = 0.01               # m: the breaklines' corners are put on a grid this fine
KERB = 0.10               # m: a usual kerb (swissALTI3D's own, blurred by its 2 m, was 8 cm)
CROSS_FALL = 0.02         # up away from the street
REACH = 8                 # m from the kerb
KERB_SMOOTH = 2           # m, the Gaussian's along the kerb
KERB_DOWN = 0.05          # m
BEHIND = 1.5              # m behind a sidewalk: where the terrain's cells are free of the step at its edge


def areas_only(geometry):
    """The polygons of a geometry, as a MultiPolygon: cut to a box, areas touching its edge come back
    as a GeometryCollection with points or lines, whose shapely.boundary is None."""
    parts = [p for p in shapely.get_parts(geometry) if p.geom_type in ('Polygon', 'MultiPolygon')]
    return shapely.MultiPolygon([q for p in parts for q in shapely.get_parts(p)])


def are_edges(pieces, triangles, count):
    """Which pieces (n x 2, the lower of `count` points first) are an edge of a triangle."""
    a, b = triangles.ravel(), triangles[:, [1, 2, 0]].ravel()
    edges = np.sort(np.minimum(a, b).astype(np.int64) * count + np.maximum(a, b))
    wanted = pieces[:, 0] * count + pieces[:, 1]
    return edges[np.minimum(np.searchsorted(edges, wanted), len(edges) - 1)] == wanted


def facing(lines):
    """The lines with a corner opposite each corner of another line that is within STRIP. The two sides of a narrow strip,
    such as a wall, are both edges of a Delaunay triangulation in long pieces if their corners face each other; if not,
    each split of a piece on one side asks for one on the other, down to pieces as short as the strip is wide."""
    parts = shapely.get_parts(lines)
    points, of = shapely.get_coordinates(parts, return_index=True)
    first = np.flatnonzero(of[1:] == of[:-1])
    a, b = points[first], points[first + 1]
    corners = np.unique(points, axis=0)
    side, corner = shapely.STRtree(shapely.points(corners)).query(shapely.linestrings(np.stack([a, b], 1)), 'dwithin', STRIP)
    way, length = (b - a)[side], np.hypot(*(b - a)[side].T)
    along = ((corners[corner] - a[side]) * way).sum(1) / length
    inside = (along > APART) & (along < length - APART)
    side, along = side[inside], along[inside]
    order = np.lexsort((along, side))
    side, along = side[order], along[order]
    # of those near each other one
    kept, last = [], (-1, 0)
    for k, (s, x) in enumerate(zip(side.tolist(), along.tolist())):
        if s != last[0] or x - last[1] > APART:
            kept.append(k)
            last = s, x
    side, along = side[kept], along[kept]
    new = a[side] + (b - a)[side] * (along / np.hypot(*(b - a)[side].T))[:, None]
    where = np.concatenate([np.arange(len(points)), first[side] + 0.5])
    order = np.argsort(where, kind='stable')
    points, of = np.concatenate([points, new])[order], np.concatenate([of, of[first[side]]])[order]
    return shapely.multilinestrings(shapely.linestrings(points, indices=of))


class Tin:
    """The ground as drawn: `points` (LV95, n x 2), `triangles` (n x 3, counter-clockwise in east,
    north), the `heights` of their corners (m above the sea) and `walk` (a sidewalk's triangle). A point has a height
    on the `ground`, one on a sidewalk (`walk_heights`) and one on top of a wall whose upper edge it is on (`top`)."""

    def __init__(self, alti, areas, box, street, reach, outlines, own=None, platforms=None, walls=()):
        """`alti`: the terrain (swissdata.Grid, smoothed); `areas`: {kind: [polygon of rings in
        LV95]} of the land cover; `box`: (e0, n0, e1, n1), what is triangulated; `street`: the
        ground_streets.Planes of the streets; `reach`: a larger box that the data covers, from
        which the kerbs' profiles are taken, so that two boxes side by side agree where they
        meet; `outlines`: more polygons (shapely) whose edges are to be edges of the triangles
        too, such as the other kinds of cover, so that each triangle has one; `own`: the heights (LV95 points
        -> m, NaN where it has none; `made_from` tells it from another) of a ground known better than all of these, a photo scan's own
        (sculptures.py), which wins over them; `platforms`: the railway platforms (platforms.Raised), or None; `walls`: the steps at
        walls between two heights, as lines with the higher side on the left (ground_walls.Walled.rises(), whose the terrain is then)."""
        self.alti, self.street, self.own, self.platforms = alti, street, own, platforms
        self.origin = np.array(box[:2], float)
        self.new_feet, self.meeting = [], {}   # the points where walls meet: the ground's levels round them (Walled.levels())
        self.box = box
        square, wide = shapely.box(*box), shapely.box(*reach)
        cut = {kind: areas_only(shapely.intersection(union(polys), wide)) for kind, polys in areas.items()}
        wide_streets, wide_walks = cut.get('street', shapely.Polygon()), cut.get('sidewalk', shapely.Polygon())
        if platforms:
            # a sidewalk beside a platform is the ground there, unless a street's kerb is near: as one area with it the
            # platform would have no edge
            clear = lambda area: shapely.buffer(area, BEHIND + 1.1)
            wide_walks = shapely.difference(wide_walks, shapely.difference(clear(platforms.area), clear(wide_streets)))
            wide_walks = areas_only(shapely.difference(shapely.union_all([wide_walks, platforms.area], grid_size=SNAP), platforms.ramp_area))
        self.walk_area, self.street_area = wide_walks, shapely.buffer(wide_streets, 0.02)
        streets, walks = areas_only(shapely.intersection(wide_streets, square)), areas_only(shapely.intersection(wide_walks, square))
        shapely.prepare(self.walk_area)
        shapely.prepare(self.street_area)
        self.kerb_profile()
        self.behind_profile()

        # the breaklines: the edges of the streets and sidewalks within the box, and the box's edge,
        # on a 1 cm grid and cut wherever they meet (the survey's areas meet within a few cm in
        # places). The other cover outlines keep the colours on their own triangles. The union
        # snap-rounds to the grid, which always converges; noding in floating point failed on one
        # square of Bern.
        lines = shapely.union_all(shapely.GeometryCollection(
            [shapely.boundary(streets), shapely.boundary(walks), shapely.boundary(square)]
            + [shapely.boundary(areas_only(shapely.intersection(o, square))) for o in outlines] + [shapely.intersection(w, square) for w in walls]), grid_size=SNAP)
        # pieces no longer than LONGEST, so that a point near one is found among few (Ruppert's rule
        # below asks, for each point, which pieces' circles it falls in)
        lines = facing(shapely.segmentize(lines, LONGEST))
        keys, points, segments = {}, [], set()
        for line in shapely.get_parts(lines):
            ids = []
            for x, y in shapely.get_coordinates(line):
                k = (round(x / SNAP), round(y / SNAP))
                ids.append(keys.setdefault(k, len(keys)))
                if ids[-1] == len(points):
                    points.append((x, y))
            segments.update((min(i, j), max(i, j)) for i, j in zip(ids, ids[1:]) if i != j)

        # the pieces along a wall's step, and whether the higher side is on the left from the lower point to the higher
        self.feet = {}
        if len(walls):
            pieces, xy = np.array(sorted(segments)), np.array(points, float)
            a, b = xy[pieces].transpose(1, 0, 2)
            sides = sides_of(walls)
            i, side = sides.query_nearest(shapely.points((a + b) / 2), max_distance=1.5 * SNAP, all_matches=False)
            ends = shapely.get_coordinates(sides.geometries[side]).reshape(-1, 2, 2)
            along, way = (b - a)[i], ends[:, 1] - ends[:, 0]
            cosine = (along * way).sum(1) / np.maximum(np.hypot(*along.T) * np.hypot(*way.T), 1e-9)
            self.feet = {tuple(piece): c > 0 for piece, c in zip(pieces[i].tolist(), cosine) if abs(c) > 0.9}

        # the terrain's points, what the surface is to meet (on a sidewalk its footway), and how
        # closely
        g = alti
        jj, ii = np.mgrid[0:g.h, 0:g.w]
        se, sn = g.e0 + ii.ravel() * g.step, g.n0 + jj.ravel() * g.step
        sz = np.array(g.z, float)
        inside = (se >= box[0]) & (se <= box[2]) & (sn >= box[1]) & (sn <= box[3]) & ~np.isnan(sz) & np.logical_not(alti.within)
        samples = np.stack([se[inside], sn[inside]], 1)
        sample_heights = self.own_where_known(samples, self.behind(samples, sz[inside]))
        sample_walk = self.footway(samples)
        smooth = (street.mask | mask(alti, areas.get('sidewalk', []))).ravel()[inside]
        tolerance = np.where(smooth, TOLERANCE_STREET, TOLERANCE)
        points = np.array(points, float)

        # most of the time goes into what follows, so it is kept by all it is made from
        made_from = [box, points, sorted(segments), sorted(self.feet.items()), samples, sample_heights, sample_walk, tolerance, alti.z, *alti.made_from, street.z, street.mask,
                     (alti.e0, alti.n0, alti.w, alti.step), self.walk_area, self.street_area, self.kerb, self.kerb_height, self.edge,
                     self.edge_heights, *(own.made_from if own else ()), *(platforms.made_from if platforms else ())]
        kept = ground_cache.kept('ground_tin.py', 'Tin', made_from, lambda: self.triangulate(points, segments, samples, sample_heights, sample_walk, tolerance))
        self.points, self.heights, self.triangles, self.walk = (kept[k] for k in ('points', 'heights', 'triangles', 'walk'))
        self.rounds, self.given_up = int(kept['rounds']), int(kept['given_up'])

    def triangulate(self, points, segments, samples, sample_heights, sample_walk, tolerance):
        """The triangles that keep the breaklines (`points` and the `segments` between them) and meet the samples, as arrays by name."""
        used, judged = set(), np.zeros(0, np.int64)
        sample_points = shapely.points(samples)
        self.points = points
        self.ground, self.walk_heights = self.ground_heights(self.points), self.footway(self.points)
        self.top = self.ground.copy()
        self.raise_tops(self.feet)
        self.rounds = 0
        while True:
            self.rounds += 1
            self.given_up = self.conform(segments)
            tri = self.tri
            rings = self.points[tri.simplices]
            centres = rings.mean(1)
            walk = shapely.contains_xy(self.walk_area, centres[:, 0], centres[:, 1])
            # Only the triangles that weren't there the round before: what the others miss most is in `used` already.
            x, y, z = np.sort(tri.simplices, 1).astype(np.int64).T   # its corners as one number: no square has 2^21 points
            triangles = x << 42 | y << 21 | z
            new = np.flatnonzero(~np.isin(triangles, judged))
            judged = triangles
            # A spatial index finds the surface at each sample. Walking the Delaunay
            # simplices can fall back to a linear scan near thin triangles.
            tree = shapely.STRtree(shapely.polygons(rings[new]))
            sample, face = tree.query(sample_points, predicate='intersects')
            s = np.full(len(samples), len(rings), dtype=int)
            np.minimum.at(s, sample, new[face])
            here = np.flatnonzero(s < len(rings))   # the samples in them
            if self.rounds == 1 and len(here) < len(samples):
                raise ValueError(f'terrain samples outside the triangulated square {self.box}')
            s = s[here]
            a, b, c = rings[s].transpose(1, 0, 2)
            u, v, p = (b - a).T, (c - a).T, (samples[here] - a).T
            det = u[0] * v[1] - u[1] * v[0]
            weights_b = (p[0] * v[1] - p[1] * v[0]) / det
            weights_c = (u[0] * p[1] - u[1] * p[0]) / det
            bary = np.column_stack([1 - weights_b - weights_c, weights_b, weights_c])
            on_walk = walk[s]
            heights = self.corner_heights(tri.simplices, walk)[s]
            miss = np.abs((bary * heights).sum(1) - np.where(on_walk, sample_walk[here], sample_heights[here])) - tolerance[here]
            # in each triangle, the sample it misses most, if beyond the tolerance
            order = np.lexsort((-miss, s))
            first = np.ones(len(order), bool)
            first[1:] = s[order][1:] != s[order][:-1]
            worst = order[first]
            worst = [k for k in here[worst[miss[worst] > 0]] if k not in used]
            used.update(worst)
            if not worst:
                break
            candidates = samples[worst]
            # a point within the circle over a breakline's piece would take that piece out of the
            # triangulation: the piece is split in the middle instead (Ruppert's rule), and the
            # point left out where the piece is already short
            pieces = np.array(sorted(segments))
            ends = self.points[pieces]
            middles, radii = ends.mean(1), np.linalg.norm(ends[:, 1] - ends[:, 0], axis=1) / 2
            near = cKDTree(middles).query_ball_point(candidates, radii.max())
            add, split = [], set()
            for point, hits in zip(candidates, near):
                hits = np.array(hits, int)
                hit = hits[np.hypot(*(point - middles[hits]).T) < radii[hits]] if len(hits) else hits
                if not len(hit):
                    add.append(point)
                split.update(int(c) for c in hit if radii[c] >= SHORTEST)
            for c in sorted(split):
                i, j = pieces[c]
                m = len(self.points) + len(add)
                add.append(middles[c])
                segments.discard((i, j))
                segments.update(self.halves(i, j, m))
            if not add:
                break
            self.add(np.array(add))
        triangles = self.ccw(tri.simplices)
        return {'points': self.points, 'heights': self.corner_heights(triangles, walk), 'walk': walk, 'triangles': triangles, 'rounds': self.rounds, 'given_up': self.given_up}

    def kerb_profile(self):
        """The kerbs: where the sidewalks meet the streets. Along each, the street's height every
        25 cm, as a road's profile along its edge: the streets' plane where there is one (a street
        isn't a plane across, it is crowned, so at its edge often there is none), else the
        nearest height on the street itself, and smoothed along it over KERB_SMOOTH."""
        kerb, heights = [], []
        g = self.alti
        cells = np.argwhere(self.street.mask)[:, ::-1]
        on_street = np.asarray(g.z).reshape(g.h, g.w)[self.street.mask]
        nearest = cKDTree(cells * g.step + (g.e0, g.n0)) if len(cells) else None
        lines = shapely.line_merge(shapely.intersection(shapely.boundary(self.walk_area), self.street_area))
        for line in shapely.get_parts(lines):
            if line.geom_type != 'LineString' or line.length < 0.01:
                continue
            along = np.linspace(0, line.length, max(2, math.ceil(line.length / 0.25) + 1))
            xy = shapely.get_coordinates(shapely.line_interpolate_point(line, along))
            h = self.street.at(xy)
            unknown = np.isnan(h)
            h[unknown] = on_street[nearest.query(xy[unknown])[1]] if nearest else g.at_many(xy[unknown])
            kerb.append(xy)
            heights.append(gaussian_filter1d(h, KERB_SMOOTH / (along[1] - along[0]), mode='nearest'))
        self.kerb = np.vstack(kerb) if kerb else np.zeros((0, 2))
        self.kerb_height = np.concatenate(heights) if heights else np.zeros(0)
        self.kerb_tree = cKDTree(self.kerb) if len(self.kerb) else None

    def behind_profile(self):
        """The ground's height at the sidewalks' edges away from the street and BEHIND them, every
        25 cm, smoothed along them as the kerbs' are. Not where another street or sidewalk is as
        near, nor where the sidewalk itself takes the terrain."""
        edge, heights = [np.zeros((0, 2))], [np.zeros((0, 2))]
        lines = shapely.line_merge(shapely.difference(shapely.boundary(self.walk_area), self.street_area))
        for line in shapely.get_parts(lines) if self.kerb_tree is not None or self.platforms else ():
            if line.length < 0.5:
                continue
            along = np.linspace(0, line.length, math.ceil(line.length / 0.25) + 1)
            xy = shapely.get_coordinates(shapely.line_interpolate_point(line, along))
            tangent = np.gradient(xy, axis=0)
            away = np.column_stack((tangent[:, 1], -tangent[:, 0])) / np.maximum(np.linalg.norm(tangent, axis=1), 1e-6)[:, None]
            away[shapely.contains_xy(self.walk_area, *(xy + 0.1 * away).T)] *= -1
            near, far = xy + BEHIND * away, xy + (BEHIND + 1) * away
            paved = [shapely.contains_xy(self.walk_area, *p.T) | shapely.contains_xy(self.street_area, *p.T) for p in (near, far)]
            foot, top = self.footway(xy), self.alti.at_many(near)
            slope = np.where(paved[1], 0, self.alti.at_many(far) - top)
            rise = top - foot
            step = np.sign(rise) * np.clip(np.sign(rise) * (rise - BEHIND * slope), 0, np.abs(rise))
            known = np.zeros(len(xy), bool) if self.kerb_tree is None else self.kerb_tree.query(xy)[0] <= REACH
            if self.platforms:
                known |= np.isfinite(self.platforms.heights(xy))
            known &= ~paved[0] & ~self.alti.crossed(xy, far)
            smooth = lambda v: gaussian_filter1d(v, KERB_SMOOTH / along[1], axis=0, mode='nearest')
            weight = smooth(known.astype(float))
            over = smooth(np.column_stack((step, rise)) * known[:, None]) / np.maximum(weight, 1e-6)[:, None]
            edge.append(xy[known])
            heights.append((foot[:, None] + over)[known])
        self.edge, self.edge_heights = np.vstack(edge), np.vstack(heights)
        self.edge_tree = cKDTree(self.edge) if len(self.edge) else None

    def behind(self, points, heights):
        """The terrain's `heights` at the points, but within BEHIND of a sidewalk's edge away from the
        street, the straight line from the edge's height to the one BEHIND it."""
        if self.edge_tree is None:
            return heights
        d, q = self.edge_tree.query(points, distance_upper_bound=BEHIND)
        near = np.isfinite(d) & ~shapely.contains_xy(self.street_area, points[:, 0], points[:, 1])
        at = self.edge_heights[q[near]]
        t = d[near] / BEHIND
        heights = heights.copy()
        heights[near] = at[:, 0] * (1 - t) + at[:, 1] * t
        return heights

    def add(self, points):
        self.points = np.vstack([self.points, points])
        self.ground = np.concatenate([self.ground, self.ground_heights(points)])
        self.walk_heights = np.concatenate([self.walk_heights, self.footway(points)])
        self.top = np.concatenate([self.top, self.ground[len(self.top):]])
        self.raise_tops(self.new_feet, len(self.points) - len(points))
        self.new_feet = []

    def halves(self, i, j, m):
        """Splits a breakline's piece i-j at the new point m, also in `feet`; the two halves."""
        if (i, j) in self.feet:
            left = self.feet.pop((i, j))
            self.feet |= {(i, m): left, (j, m): not left}
            self.new_feet += [(i, m), (j, m)]
        return [(i, m), (j, m)]   # m is the newest

    def raise_tops(self, pieces, first=0):
        """The two heights at the ends of these pieces along the walls' steps and at the walls' other corners, of the points
        from `first` on."""
        ends = {}
        for i, j in pieces:
            a, b = (i, j) if self.feet[i, j] else (j, i)
            for k in (a, b):
                if k >= first and k not in ends:
                    ends[k] = a, b
        if ends:
            self.raise_ends(ends)
        # the other corners of the walls: an outline can have some past a step's end, where a wall meets a building
        k = first + np.flatnonzero(self.alti.outlined(self.points[first:])) if self.feet else np.zeros(0, int)
        k = k[~np.isin(k, list(ends))]
        if len(k):
            levels = self.alti.levels(self.points[k])
            lower = levels[:, 0] < self.ground[k] - STEP   # not NaN
            self.meeting |= dict(zip(k[lower].tolist(), levels[lower]))
            self.ground[k[lower]] = levels[lower, 0]

    def raise_ends(self, ends):
        """The two heights at points on a step (`ends`: the piece it is an end of, with the higher side on the left)."""
        k, (a, b) = np.array(list(ends)), np.array(list(ends.values())).T
        low, found, several = self.alti.across(self.points[k], self.points[a] - self.points[b])
        levels = self.alti.levels(self.points[k[several]])
        some = np.isfinite(levels[:, 0])
        low[np.flatnonzero(several)[some]] = levels[some, 0]
        self.meeting |= dict(zip(k[several][some].tolist(), levels[some]))
        self.ground[k] = np.where(found, np.minimum(low, self.ground[k]), self.ground[k])

    def corner_heights(self, triangles, walk):
        """The heights of the triangles' corners (n x 3): on a sidewalk its own, else the ground's, and at the edge of a wall
        that of the side the triangle lies on: of the nearest piece round the corner, in its direction."""
        heights = np.where(walk[:, None], self.walk_heights[triangles], self.ground[triangles])
        if not self.feet:
            return heights
        i, j = np.array(list(self.feet)).T
        left = np.array(list(self.feet.values()))
        # each piece from both ends, by the end
        at, to, left = np.concatenate([i, j]), np.concatenate([j, i]), np.concatenate([left, ~left])
        order = np.argsort(at, kind='stable')
        at, to, left = at[order], to[order], left[order]
        t, k = np.nonzero((self.top > self.ground)[triangles] & ~walk[:, None])
        corner = triangles[t, k]
        first = np.searchsorted(at, corner)
        count = np.searchsorted(at, corner, 'right') - first
        of = np.repeat(np.arange(len(t)), count)
        piece = np.arange(len(of)) - np.repeat(np.cumsum(count) - count, count) + first[of]
        unit = lambda v: v / np.maximum(np.hypot(*v.T), 1e-12)[:, None]
        u = unit(self.points[to[piece]] - self.points[corner[of]])
        v = unit(self.points[triangles[t]].mean(1) - self.points[corner])[of]
        order = np.lexsort((-(u * v).sum(1), of))
        some, nearest = np.unique(of[order], return_index=True)
        nearest = order[nearest]
        up = (u[nearest, 0] * v[nearest, 1] - u[nearest, 1] * v[nearest, 0] > 0) == left[piece[nearest]]
        # well off the step the wall itself tells, or a building, also past the step's end
        off = (u[nearest] * v[nearest]).sum(1) < 0.9
        up[off] = ~self.alti.solid(self.points[corner[some[off]]] + ASIDE * v[nearest[off]])
        single = np.flatnonzero(count == 0)   # a corner off the steps
        some = np.concatenate([some, single])
        up = np.concatenate([up, ~self.alti.solid(self.points[corner[single]] + ASIDE * unit(self.points[triangles[t[single]]].mean(1) - self.points[corner[single]]))])
        heights[t[some[up]], k[some[up]]] = self.top[corner[some[up]]]
        # where walls meet, the level that the triangle's own way out of them leads to
        below = some[~up]
        below = below[np.isin(corner[below], list(self.meeting))]
        if len(below):
            t, k, corner = t[below], k[below], corner[below]
            low, found, _ = self.alti.out(self.points[corner], unit(self.points[triangles[t]].mean(1) - self.points[corner]))
            levels = np.array([self.meeting[c] for c in corner[found].tolist()]).reshape(-1, LEVELS)   # none where none has a way out
            nearest = np.nanargmin(np.abs(levels - low[found, None]), 1)
            heights[t[found], k[found]] = np.minimum(levels[np.arange(len(levels)), nearest], self.top[corner[found]])
        return heights

    def conform(self, segments):
        """Triangulate, splitting breakline pieces in the middle until each is an edge; returns how
        many pieces were left as they are at SHORTEST.

        Most splits only matter round them, and the whole square takes a second to triangulate. A piece that is
        no edge among some of the points is none among all of them either, so after each split only the points within
        NEAR of the new ones are triangulated, until that finds no more; then the whole square again, which finds the rest."""
        given_up = set()
        while True:
            self.tri = self.delaunay(self.points)
            active = np.array(sorted(segments - given_up), dtype=np.int64).reshape(-1, 2)
            lost = ~are_edges(active, self.tri.simplices, len(self.points))
            if not lost.any():
                return len(given_up)
            # Of four points on one circle either diagonal is right, and fewer points can give the other one: then a piece
            # is split that needn't be, 14 in the whole city.
            while lost.any():
                count, halves = len(self.points), self.split(active[lost], segments, given_up)
                if not len(halves):
                    break
                active = np.concatenate([active[~lost], halves])
                near = np.isfinite(cKDTree(self.points[count:]).query(self.points, distance_upper_bound=NEAR)[0])
                number = np.cumsum(near) - 1
                try:
                    tri = self.delaunay(self.points[near])
                except QhullError:   # all in a line
                    break
                here = np.flatnonzero(near[active].all(1))
                lost = np.zeros(len(active), bool)
                lost[here] = ~are_edges(number[active[here]], tri.simplices, len(number))

    def delaunay(self, points):
        # Qhull's precision depends on the size of the coordinates. The input is a
        # kilometre square, but LV95 eastings are in the millions of metres.
        return Delaunay(points - self.origin)

    def split(self, pieces, segments, given_up):
        """Split breakline pieces in the middle, but for those at SHORTEST, which are given up; the halves."""
        new, halves = [], []
        for i, j in pieces.tolist():
            a, b = self.points[i], self.points[j]
            if np.linalg.norm(b - a) < 2 * SHORTEST:
                given_up.add((i, j))
                continue
            m = len(self.points) + len(new)
            new.append((a + b) / 2)
            segments.discard((i, j))
            halves += self.halves(i, j, m)
        segments.update(halves)
        if new:
            self.add(np.array(new))
        return np.array(halves, dtype=np.int64).reshape(-1, 2)

    def ground_heights(self, points):
        """On a kerb its profile, on a street the street's plane, elsewhere the terrain,
        behind a sidewalk without what its wall blurs."""
        heights = self.behind(points, self.alti.at_many(points))
        on_kerb = np.zeros(len(points), dtype=bool)
        if self.kerb_tree is not None:
            d, q = self.kerb_tree.query(points)
            on_kerb = d < 0.15
            heights[on_kerb] = self.kerb_height[q[on_kerb]]
        on_street = shapely.contains_xy(self.street_area, points[:, 0], points[:, 1]) & ~on_kerb
        planes = self.street.at(points[on_street])
        heights[on_street] = np.where(np.isnan(planes), heights[on_street], planes)
        if self.platforms:
            heights = self.platforms.down(self.platforms.ramps, points, heights)
        return self.own_where_known(points, heights)

    def own_where_known(self, points, heights):
        if self.own is None:
            return heights
        better = self.own(points)
        return np.where(np.isnan(better), heights, better)

    def footway(self, points):
        """A sidewalk's height at each point: from the nearest kerb within REACH, else the terrain; a platform's own."""
        d, q = (self.kerb_tree.query(points) if self.kerb_tree is not None
                else (np.full(len(points), np.inf), np.zeros(len(points), int)))
        h = self.kerb_height[q] + KERB + CROSS_FALL * d if len(self.kerb) else np.zeros(len(points))
        far = d > REACH
        h[far] = self.alti.at_many(points[far])
        if self.platforms:
            raised = self.platforms.heights(points)
            h = np.where(np.isnan(raised), h, raised)
        return self.own_where_known(points, h)

    def ccw(self, simplices):
        p = self.points[simplices]
        cross = (p[:, 1, 0] - p[:, 0, 0]) * (p[:, 2, 1] - p[:, 0, 1]) - (p[:, 1, 1] - p[:, 0, 1]) * (p[:, 2, 0] - p[:, 0, 0])
        out = simplices.copy()
        out[cross < 0] = simplices[cross < 0][:, [0, 2, 1]]
        return out

    def mesh(self, skip=None):
        """The ground as drawn: corners (n x 3: east, north, height) and triangles (counter-clockwise
        seen from above or from the lower side of a kerb or a wall), and how many of these are its top; the upright ones come
        after them. The two have corners of their own, so the viewer's smooth normals don't bend round the kerb's edge.
        `skip`, if given, marks TIN triangles replaced by 3D stairs (ground_stairs.py), which join themselves to those round them."""
        count = len(self.triangles)
        # the sides of the triangles, those of an edge after each other
        ends = np.stack([self.triangles, self.triangles[:, [1, 2, 0]]], 2).reshape(-1, 2)
        heights = np.stack([self.heights, self.heights[:, [1, 2, 0]]], 2).reshape(-1, 2)
        turned = ends[:, 0] > ends[:, 1]
        edges = np.sort(ends, 1)
        order = np.lexsort(edges.T[::-1])
        pair = (edges[order[1:]] == edges[order[:-1]]).all(1)
        one, two = order[:-1][pair], order[1:][pair]
        level = lambda side: np.where(turned[side, None], heights[side][:, ::-1], heights[side])
        # an upright face where a sidewalk meets something else, and where the two sides have different heights
        kept = np.ones(count, bool) if skip is None else ~skip
        face = kept[one // 3] & kept[two // 3] & ((self.walk[one // 3] != self.walk[two // 3]) | (np.abs(level(one) - level(two)) > 1e-3).any(1))
        one, two = one[face], two[face]
        # `one` the higher: seen from the other the face goes on under it
        lower = level(one).sum(1) < level(two).sum(1)
        one, two = np.where(lower, two, one), np.where(lower, one, two)
        rim, own = ends[one], heights[one]
        other = np.where((turned[one] == turned[two])[:, None], heights[two], heights[two][:, ::-1])
        low, high = np.minimum(own, other) - KERB_DOWN, np.maximum(own, other)
        quads = np.column_stack([rim, rim[:, ::-1]])
        quad_heights = np.column_stack([low, high[:, ::-1]])
        # the corners: a point at a height, of the top (a sidewalk's and the ground's apart) or of a face
        turns = [0, 1, 2, 0, 2, 3]
        point = np.concatenate([self.triangles[kept].ravel(), quads[:, turns].ravel()])
        height = np.concatenate([self.heights[kept].ravel(), quad_heights[:, turns].ravel()])
        layer = np.concatenate([np.repeat(self.walk[kept].astype(int), 3), np.full(6 * len(quads), 2)])
        key = np.column_stack([layer, point, np.round(height * 1000).astype(np.int64)])
        _, first, index = np.unique(key, axis=0, return_index=True, return_inverse=True)
        return np.column_stack([self.points[point[first]], height[first]]), index.reshape(-1, 3), int(kept.sum())
