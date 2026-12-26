"""The city's short funicular stands on a steel frame, which no source has: the height of its rails, for the cars
(transit.py), the rails (swissrails.py) and the frame itself (streetfurniture.py). Its operator's data sheet gives
the platforms' heights and one slope all the way."""
import math

import numpy as np

GAUGE = '900'                # as OpenStreetMap has it (its operator: 800 mm)
PLATFORMS = 507.1, 539.3     # m above the sea
FLOOR = 0.95                 # m from a car's rails to its floor, level with the platforms (a guess)
RAIL = 0.17                  # m from its top to the beam it lies on
BEAM, TIE, TIES, LEGS = 0.3, 0.08, 1.2, 9.0   # m: the beams' depth, the ties', and from one tie, or pair of legs, to the next


def on_frame(tags):
    return tags.get('railway') == 'funicular' and tags.get('gauge') == GAUGE


def rail_heights(lines, ground):
    """The rails' height at points (n × 2), as a function, from the lines of (east, north) on the frame:
    straight from the end that is lower down the hill to the other. None without any."""
    pts = [p for line in lines for p in line if ground.inside(*p)]
    if not pts:
        return None
    a, b = max(((p, q) for p in pts for q in pts), key=lambda pair: math.dist(*pair))
    at = ground.heights(np.array([a, b], float))
    a, b = (np.array(p, float) for p in ((a, b) if at[0] < at[1] else (b, a)))
    low, high = (z - FLOOR for z in PLATFORMS)
    return lambda points: low + (high - low) * ((np.asarray(points, float) - a) @ (b - a)) / ((b - a) @ (b - a))


def steelwork(lines, ground, solid):
    """The frame under each line: two beams, the ties between them and legs down to the ground, as
    attractions.solid()'s surfaces."""
    heights, out = rail_heights(lines, ground), []
    if heights is None:
        return out
    def beam(p, q, half, top, depth):
        d = (q - p) / max(np.linalg.norm(q - p), 1e-9)
        side = np.array([-d[1], d[0]]) * half
        ring = [p - side, q - side, q + side, p + side]
        z = heights(np.array(ring)) - top
        return solid([(*c, h - depth) for c, h in zip(ring, z)], [(*c, h) for c, h in zip(ring, z)])
    for line in lines:
        pts = np.array(line, float)
        along = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
        point = lambda s: np.array([np.interp(s, along, pts[:, k]) for k in (0, 1)])
        def right(s):
            d = point(min(s + 0.5, along[-1])) - point(max(s - 0.5, 0))
            return np.array([d[1], -d[0]]) / max(np.linalg.norm(d), 1e-9)
        for p, q, s, t in zip(pts, pts[1:], along, along[1:]):
            for side in (-0.44, 0.44):
                out += beam(p + right(s) * side, q + right(t) * side, 0.07, RAIL, BEAM)
        for s in np.arange(TIES / 2, along[-1], TIES):
            out += beam(point(s) - right(s) * 0.75, point(s) + right(s) * 0.75, 0.06, RAIL + BEAM, TIE)
        for s in np.arange(LEGS / 2, along[-1], LEGS):
            for side in (-0.6, 0.6):
                c = point(s) + right(s) * side
                foot, top = ground.heights(c[None])[0], heights(c[None])[0] - RAIL - BEAM
                if top - foot > 0.3:
                    ring = [c + np.array(o) * 0.09 for o in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
                    out += solid([(*r, foot - 0.3) for r in ring], [(*r, top) for r in ring])
    return out
