"""The ground under the streets made smooth, for swissground.py.

The ground (swissground.py) is from a laser scan: on a street it carries kerbs, scan noise and
small bumps of several centimetres to decimetres, which show as folds in the street and in what
lies on it (parking lines, rails, the kerbs). The usual way, for 3D road networks made from a
terrain model, is to cut the road area out of the heights and smooth it there. Here the street's
height at a point is a plane fitted, by weighted least squares, to the street's own heights round
it (Gaussian weights, SIGMA): a plane keeps the slope along and across, also at the edges, where a
plain average would pull it towards one side. (The sidewalks, two or three metres wide, are too
narrow for the terrain's cells to tell their surface: ground_tin.py builds them from the
street's edge.) Points that stand off the first plane by more than OUTLIER
(kerbs, a car the filter missed) are left out of a second fit. Where the ground isn't one plane
within the reach (a ramp, a wall: the points left stand off it by more than SPREAD), or where the
plane would move a height by more than MOST, there is no plane and the data's height is kept: the
smoothing takes out noise, not real steps. Everything else keeps the data's heights too."""
import numpy as np
import shapely

from swissdata import union

SIGMA = 5        # m, the reach of the fit's weights (the street's own bends are longer)
RADIUS = 10      # m, how far samples are taken from
OUTLIER = 0.15   # m off the first plane
MIN_SAMPLES = 8
SPREAD = 0.05    # m, weighted root mean square of the second fit's residuals
MOST = 0.3       # m
BATCH = 512      # points fitted at once: more don't fit the processor's cache


def mask(grid, polygons):
    """Boolean array (rows north, columns east) over the grid's points: inside any polygon (rings
    of (east, north), the first the outline, then holes)."""
    jj, ii = np.mgrid[0:grid.h, 0:grid.w]
    return shapely.contains_xy(union(polygons), grid.e0 + ii * grid.step, grid.n0 + jj * grid.step)


class Planes:
    """The smooth height of the streets at any point, from the grid's heights as they are when
    made."""

    def __init__(self, grid, polygons):
        self.grid, self.mask = grid, mask(grid, polygons)
        self.z = np.array(grid.z, float)
        self.street = self.mask.ravel() & ~np.isnan(self.z)   # the cells a plane is fitted to

    def at(self, points):
        """The planes' heights at points (n x 2, LV95) in m, NaN where there is none."""
        heights = np.full(len(points), np.nan)
        for k in range(0, len(points), BATCH):
            heights[k:k + BATCH] = self.fit(points[k:k + BATCH])
        return heights

    def fit(self, points):
        g, reach = self.grid, int(RADIUS / self.grid.step)
        # the cells round a point, row by row, without the corners that no point in the middle one reaches
        down, right = np.mgrid[-reach:reach + 1, -reach:reach + 1]
        near = np.hypot(down, right) * g.step <= RADIUS + g.step
        middle = np.rint((points - (g.e0, g.n0)) / g.step).astype(int)
        ii, jj = middle[:, :1] + right[near], middle[:, 1:] + down[near]
        inside = (ii >= 0) & (ii < g.w) & (jj >= 0) & (jj < g.h)
        cell = jj * g.w + ii
        inside[inside] = self.street[cell[inside]]
        # the samples, those of a point side by side: `of` is their point
        of, _ = np.nonzero(inside)
        ii, jj, z = ii[inside], jj[inside], self.z[cell[inside]]
        dx, dy = g.e0 + ii * g.step - points[of, 0], g.n0 + jj * g.step - points[of, 1]
        d2 = dx * dx + dy * dy
        keep = d2 <= RADIUS * RADIUS
        of, dx, dy, z, d2 = of[keep], dx[keep], dy[keep], z[keep], d2[keep]
        w = np.exp(-d2 / (2 * SIGMA * SIGMA))
        # the street's own nearest height in the data: at a street's edge, the terrain between its
        # points already takes in the sidewalk or the garden next to it
        order = np.lexsort((d2, of))   # stable: the first of those as near
        some, first = np.unique(of[order], return_index=True)
        here = np.full(len(points), np.nan)
        here[some] = z[order[first]]
        planes = np.ones(len(points), bool)
        total = lambda v: np.bincount(of, v, len(points))
        for last in (False, True):
            planes &= np.bincount(of, minlength=len(points)) >= MIN_SAMPLES
            wx, wy = w * dx, w * dy
            s, sx, sy, sxx, sxy, syy = (total(v) for v in (w, wx, wy, wx * dx, wx * dy, wy * dy))
            m = np.stack([s, sx, sy, sx, sxx, sxy, sy, sxy, syy], 1).reshape(-1, 3, 3)
            planes &= np.abs(np.linalg.det(m)) >= 1e-9   # all in a line: no plane
            m[~planes] = np.eye(3)
            coef = np.linalg.solve(m, np.stack([total(w * z), total(wx * z), total(wy * z)], 1)[:, :, None])[:, :, 0]
            residual = z - (coef[of, 0] + coef[of, 1] * dx + coef[of, 2] * dy)
            if not last:
                ok = np.abs(residual) <= OUTLIER
                of, dx, dy, z, w = of[ok], dx[ok], dy[ok], z[ok], w[ok]
        spread = np.sqrt(total(w * residual * residual) / np.where(planes, s, 1))
        return np.where(planes & (spread <= SPREAD) & (np.abs(coef[:, 0] - here) <= MOST), coef[:, 0], np.nan)


def smooth_streets(grid, streets):
    """Smooth grid (a swissdata.Grid of the terrain) in place on `streets` (polygons in
    LV95). Returns the streets' Planes (from the heights before), how many heights changed and how many
    were kept as the data has them."""
    street = Planes(grid, streets)
    j, i = np.nonzero(street.mask)
    heights = street.at(np.column_stack((grid.e0 + i * grid.step, grid.n0 + j * grid.step)))
    smooth = ~np.isnan(heights)
    np.asarray(grid.z)[(j * grid.w + i)[smooth]] = heights[smooth]
    return street, int(smooth.sum()), int((~smooth).sum())
