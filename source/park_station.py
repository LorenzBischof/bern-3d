"""The station of a park's miniature railway, for source/attractions.py: a small timber building where its
tickets are sold, too small for swissBUILDINGS3D. Its outline is OpenStreetMap's; what it looks like, and the
heights, are read off a photo by the outline's width (bls.ch, an excursion page's): a light bay towards the
track with a window along it, a sign over it and a bench under it, between darker boards, and a flat roof."""
import math

import numpy as np
import shapely

NEAR = 10                # m from a miniature railway's track: its station
FILTER = ['w/building=train_station']
BOARDS, BAY, GLASS, ROOF = (92, 58, 42), (164, 104, 64), (52, 62, 68), (128, 126, 120)
GREEN, BLUE, BENCH = (166, 190, 30), (38, 58, 150), (112, 178, 28)   # the operator's sign, and the bench
EAVES, SLAB = 2.45, 0.14           # m over the ground: the roof's underside; its thickness
OVER, CANOPY = 0.35, 0.7           # m the roof reaches out in front; to the right, as one looks at the bay


def is_station(tags, ring, tracks):
    """Whether a building is the station of one of the miniature railway's tracks (lines)."""
    return tags.get('building') == 'train_station' and len(ring) > 3 and any(
        shapely.LineString(t).distance(shapely.Polygon(ring)) < NEAR for t in tracks)


def station(ring, tracks, ground, solid):
    """Its parts, as (surfaces, colour); `ring` is its outline, closed."""
    outline = shapely.orient_polygons(shapely.Polygon(ring).simplify(0.15))
    ring = np.array(outline.exterior.coords)
    line = shapely.union_all([shapely.LineString(t) for t in tracks])
    # the bay: the wall over 2 m long that is nearest to the track
    walls = [e for e in zip(ring, ring[1:]) if math.dist(*e) > 2]
    heights = ground.heights(ring[:-1])
    if not walls or not np.isfinite(heights).all():
        return []
    a, b = min(walls, key=lambda e: line.distance(shapely.Point((e[0] + e[1]) / 2)))
    z, foot = float(np.median(heights)), float(heights.min()) - 0.2
    # seen from the track the wall runs from its left end `a` to its right one, `out` points at who looks
    wide = math.dist(a, b)
    right = (b - a) / wide
    out = np.array([right[1], -right[0]])

    def box(s0, s1, d0, d1, low, high):
        """A block from s0 to s1 m along the bay and d0 to d1 m in front of it, between heights over the ground."""
        corners = [a + right * s + out * d for s, d in ((s0, d1), (s1, d1), (s1, d0), (s0, d0))]
        return solid([(*p, z + low) for p in corners], [(*p, z + high) for p in corners])

    along, deep = (ring - a) @ right, (ring - a) @ out
    parts = [(solid([(*p, foot) for p in ring[:-1]], [(*p, z + EAVES) for p in ring[:-1]]), BOARDS),
             (box(along.min() - 0.1, along.max() + CANOPY, deep.min() - 0.1, OVER, EAVES, EAVES + SLAB), ROOF),
             (box(0, wide, 0, 0.04, foot - z, EAVES), BAY),
             (box(0.06 * wide, 0.95 * wide, 0.04, 0.05, 0.95, 2.15), GLASS)]
    for at in (0.34, 0.50, 0.66):   # the window's bars
        parts.append((box(at * wide - 0.03, at * wide + 0.03, 0.05, 0.07, 0.95, 2.15), BAY))
    parts += [(box(0.26 * wide, 0.42 * wide, 0.08, 0.12, 2.02, 2.31), GREEN),
              (box(0.42 * wide, 0.76 * wide, 0.08, 0.12, 2.02, 2.31), BLUE),
              (box(0.38 * wide, 0.92 * wide, 0.2, 0.6, 0.42, 0.47) + box(0.38 * wide, 0.92 * wide, 0.16, 0.2, 0.5, 0.85), BENCH)]
    for at in (0.42, 0.88):
        parts.append((box(at * wide - 0.03, at * wide + 0.03, 0.2, 0.55, -0.2, 0.42), GLASS))
    return parts
