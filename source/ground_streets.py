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
import math

import numpy as np
import shapely

from swissdata import union

SIGMA = 5        # m, the reach of the fit's weights (the street's own bends are longer)
RADIUS = 10      # m, how far samples are taken from
OUTLIER = 0.15   # m off the first plane
MIN_SAMPLES = 8
SPREAD = 0.05    # m, weighted root mean square of the second fit's residuals
MOST = 0.3       # m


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
        self.z = np.array(grid.z, float).reshape(grid.h, grid.w)

    def at(self, e, n):
        """The plane's height at (e, n) in m, or None where there is none."""
        g, reach = self.grid, int(RADIUS / self.grid.step)
        ci, cj = round((e - g.e0) / g.step), round((n - g.n0) / g.step)
        i0, i1 = max(ci - reach, 0), min(ci + reach + 1, g.w)
        j0, j1 = max(cj - reach, 0), min(cj + reach + 1, g.h)
        if i0 >= i1 or j0 >= j1:
            return None
        jj, ii = np.nonzero(self.mask[j0:j1, i0:i1])
        dx = g.e0 + (ii + i0) * g.step - e
        dy = g.n0 + (jj + j0) * g.step - n
        z = self.z[jj + j0, ii + i0]
        d2 = dx * dx + dy * dy
        keep = (d2 <= RADIUS * RADIUS) & ~np.isnan(z)
        dx, dy, z, w = dx[keep], dy[keep], z[keep], np.exp(-d2[keep] / (2 * SIGMA * SIGMA))
        z0, d0 = z, d2[keep]
        for first in (True, False):
            if len(z) < MIN_SAMPLES:
                return None
            a = np.stack([np.ones_like(dx), dx, dy], 1)
            m = a.T @ (a * w[:, None])
            if abs(np.linalg.det(m)) < 1e-9:   # all in a line: no plane
                return None
            coef = np.linalg.solve(m, a.T @ (w * z))
            residual = z - a @ coef
            if first:
                ok = np.abs(residual) <= OUTLIER
                dx, dy, z, w = dx[ok], dy[ok], z[ok], w[ok]
        spread = math.sqrt((w * residual * residual).sum() / w.sum())
        # the street's own nearest height in the data: at a street's edge, the terrain between its
        # points already takes in the sidewalk or the garden next to it
        here = z0[np.argmin(d0)]
        if spread > SPREAD or abs(coef[0] - here) > MOST:
            return None
        return float(coef[0])


def smooth_streets(grid, streets):
    """Smooth grid (a swissdata.Grid of the terrain) in place on `streets` (polygons in
    LV95). Returns the streets' Planes (from the heights before), how many heights changed and how many
    were kept as the data has them."""
    street = Planes(grid, streets)
    changed = kept = 0
    for j, i in zip(*np.nonzero(street.mask)):
        v = street.at(grid.e0 + i * grid.step, grid.n0 + j * grid.step)
        if v is None:
            kept += 1
            continue
        grid.z[j * grid.w + i] = v
        changed += 1
    return street, changed, kept
