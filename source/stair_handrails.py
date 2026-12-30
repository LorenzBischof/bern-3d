"""Outdoor stair handrails from OpenStreetMap (`highway=steps` with `handrail*` tags) and the
cadastral survey's Aare water-entry stairs (red one-sided exit railings, Bern's iconic Aare
Ausstiegsstangen), standing on the city's 3D stepped ground (tiles/made/ground), for
streetfurniture.py.

Each handrail is a ruler-straight rail bar (~0.92–0.95 m above the step slope, estimated)
on slender vertical posts spaced every ~2 m, placed just inside the surveyed stair edge where the
cadastral survey has the stair (`SOSF` `wichtige_Treppe`) or the path it is on, or at half the stair's width otherwise."""
import math

import numpy as np
import shapely

from ground_stairs import MIN_STAIR_DROP, path_sides
from survey import objects as survey_objects
from swissdata import union

RAIL_HEIGHT = 0.95    # m above the step nosing line (a guess)
RAIL_WIDTH = 0.045    # m: rail bar width & thickness
POST_SIZE = 0.036     # m: post width
POST_STEP = 2.0       # m between vertical posts
POST_SINK = 0.15      # m into the step / cheek wall
EDGE_INSET = 0.10     # m inside the surveyed stair edge
DEFAULT_HALF = 0.60   # m half-width when neither survey nor OSM width is known (a guess)
DARK_METAL = (62, 66, 70)

# Bern's Aare river-entry stairs: iconic red tubular exit railing on one side (sizes are a guess)
AARE_RED = (204, 42, 38)
AARE_MIN_RIVER_AREA = 50_000.0  # m²: keeps the Aare, skips small creeks/canals
AARE_DIST = 1.5                 # m from the Aare polygon to a river-entry stair
AARE_MAX_AREA = 34.0            # m²: small bank stairs, excluding hillside stairways
AARE_MAX_WIDTH = 3.5            # m
AARE_RAIL_HEIGHT = 0.30         # m above the steps, estimated low grab rail
LIDO_HEIGHT = 0.92              # m, estimated full-height rail at the swimming baths
AARE_RAIL_WIDTH = 0.044         # m: estimated outside diameter of the tube
AARE_POST_SIZE = 0.036          # m
AARE_POST_SINK = 0.25           # m into the bottom step / riverbed
AARE_EDGE_INSET = 0.08          # m inside the stair edge


def _sides_of(tags, total_width, left_lower):
    """Return tuple of side indicators in {-1 (right), 0 (center), +1 (left)} for a stair way."""
    hr = (tags.get('handrail') or '').lower()
    sides = set()
    if tags.get('handrail:left', '').lower() == 'yes' or hr == 'left':
        sides.add(1)
    if tags.get('handrail:right', '').lower() == 'yes' or hr == 'right':
        sides.add(-1)
    if tags.get('handrail:center', '').lower() == 'yes' or hr == 'center':
        sides.add(0)
    if hr == 'both':
        sides.update((-1, 1))
    if hr == 'yes' and not sides:
        if total_width >= 2.2:
            sides.update((-1, 1))
        else:
            # On a hillside, place a single handrail on the downhill side (fall protection)
            sides.add(1 if left_lower else -1)
    return tuple(sorted(sides))


def _quad_prism(a, b, z_a_lo, z_b_lo, z_a_hi, z_b_hi, half_w):
    """A sloped rectangular bar from 2D point `a` to `b` with half-width `half_w`."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    L = math.hypot(dx, dy)
    if L < 1e-4:
        return []
    px, py = -dy / L * half_w, dx / L * half_w
    a0, a1 = (a[0] - px, a[1] - py), (a[0] + px, a[1] + py)
    b0, b1 = (b[0] - px, b[1] - py), (b[0] + px, b[1] + py)
    return [
        # top
        ('RoofSurface', [(*a0, z_a_hi), (*b0, z_b_hi), (*b1, z_b_hi), (*a1, z_a_hi)]),
        # bottom
        ('RoofSurface', [(*a1, z_a_lo), (*b1, z_b_lo), (*b0, z_b_lo), (*a0, z_a_lo)]),
        # right side
        ('RoofSurface', [(*a0, z_a_lo), (*b0, z_b_lo), (*b0, z_b_hi), (*a0, z_a_hi)]),
        # left side
        ('RoofSurface', [(*b1, z_b_lo), (*a1, z_a_lo), (*a1, z_a_hi), (*b1, z_b_hi)]),
        # caps
        ('RoofSurface', [(*a1, z_a_lo), (*a0, z_a_lo), (*a0, z_a_hi), (*a1, z_a_hi)]),
        ('RoofSurface', [(*b0, z_b_lo), (*b1, z_b_lo), (*b1, z_b_hi), (*b0, z_b_hi)]),
    ]


def _post(e, n, z_lo, z_hi, half_w):
    r = ((e - half_w, n - half_w), (e + half_w, n - half_w),
         (e + half_w, n + half_w), (e - half_w, n + half_w))
    faces = [('RoofSurface', [(*r[k], z_lo), (*r[(k + 1) % 4], z_lo),
                              (*r[(k + 1) % 4], z_hi), (*r[k], z_hi)]) for k in range(4)]
    faces.append(('RoofSurface', [(*p, z_hi) for p in r]))
    return faces


def _stepped(line, ground):
    """Whether the ground along a stair's line has its steps (ground_stairs.py leaves out a stair where the terrain
    doesn't rise): level for most of the way, and yet rising."""
    z = ground.heights(shapely.get_coordinates(shapely.line_interpolate_point(line, np.arange(0, line.length, 0.05))))
    return np.ptp(z) >= MIN_STAIR_DROP and np.mean(np.abs(np.diff(z)) < 0.001) > 0.5


def _probe_half_widths(poly, mid, perp):
    """Measure (right_dist, left_dist) from `mid` to `poly.boundary` along `perp`, or None."""
    ray = shapely.LineString([(mid[0] - 4.0 * perp[0], mid[1] - 4.0 * perp[1]),
                              (mid[0] + 4.0 * perp[0], mid[1] + 4.0 * perp[1])])
    hit = ray.intersection(poly.boundary)
    if hit.is_empty:
        return None
    pts = shapely.get_coordinates(hit)
    if len(pts) < 2:
        return None
    proj = (pts[:, 0] - mid[0]) * perp[0] + (pts[:, 1] - mid[1]) * perp[1]
    pos, neg = proj[proj > 0.1], -proj[proj < -0.1]
    if not len(pos) or not len(neg):
        return None
    left_d = min(3.5, float(pos.min()))
    right_d = min(3.5, float(neg.min()))
    return right_d, left_d


def _tube(origin, direction, path, diameter):
    """Sweep a hexagonal tube along a path in the vertical plane of a flight."""
    axis = np.array([*direction, 0.])
    up = np.array([0., 0., 1.])
    across = np.cross(up, axis)
    points = [np.array([*origin, 0.]) + x * axis + z * up for x, z in path]
    tangents = np.diff(points, axis=0)
    tangents /= np.linalg.norm(tangents, axis=1)[:, None]
    faces = []
    for i, point in enumerate(points):
        tangent = tangents[max(0, i - 1)] + tangents[min(i, len(tangents) - 1)]
        normal = np.cross(tangent / np.linalg.norm(tangent), across)
        ring = [tuple(point + diameter / 2 * (math.cos(a) * across + math.sin(a) * normal))
                for a in np.arange(6) * math.pi / 3]
        if i:
            faces.extend(('RoofSurface', [prev[k-1], prev[k], ring[k], ring[k-1]]) for k in range(6))
        prev = ring
    return faces


def _exit_rail(a, b, za, zb, ground, narrow, height):
    # Estimated proportions from photos of the narrow swimming exits. The grip
    # projects into the river and returns horizontally to the last upright.
    length = math.dist(a, b)
    direction = (np.asarray(b) - a) / length
    top = za + height
    end = zb + height
    foot_a, foot_b = ground.heights(np.array([a, b]))
    base_a = min(za, foot_a) - AARE_POST_SINK
    base_b = min(zb, foot_b) - AARE_POST_SINK
    if height == AARE_RAIL_HEIGHT:
        # A low grab bar with two bent ends. The clear span and height
        # are estimates where no detailed survey of the fixture exists.
        slope = (end - top) / length
        return _tube(a, direction, [(0, base_a), (0, top - 0.06),
                     (0.02, top - 0.015), (0.06, top + 0.06 * slope),
                     (length - 0.06, end - 0.06 * slope), (length - 0.02, end - 0.015),
                     (length, end - 0.06), (length, base_b)], AARE_RAIL_WIDTH)
    grip = 0.43
    path = [(0, base_a), (0, top - 0.08), (0.02, top - 0.025),
            (0.07, top + 0.07 * (zb - za) / length),
            (length - 0.04, end + 0.04 * (za - zb) / length)]
    if narrow:
        # Keep the return above the last tread. Running it back up the slope
        # from the bottom of the flight would bury it in the steps.
        tip = length + min(0.65, 0.25 * length)
        path += [(length, end), (tip - 0.04, end - 0.06), (tip, end - 0.10),
                 (tip, end - grip + 0.04), (tip - 0.04, end - grip), (length, end - grip)]
    else:
        path += [(length, end - 0.04), (length, base_b)]
    faces = _tube(a, direction, path, AARE_RAIL_WIDTH)
    posts = np.linspace(0, length, math.ceil(length / 1.5) + 1)[1:]
    for x in posts if narrow else posts[:-1]:
        foot = ground.heights(np.array([a + direction * x]))[0]
        z = za + (zb - za) * x / length
        low = min(z, foot) - AARE_POST_SINK
        faces.extend(_tube(a, direction, [(x, low), (x, z + height)], AARE_POST_SIZE))
    return faces


def _build_rail(ra, rb, ground, height=RAIL_HEIGHT, rail_w=RAIL_WIDTH, post_w=POST_SIZE, sink=POST_SINK,
                join_start=False, join_end=False, exit_width=None):
    """Build one straight rail bar + vertical posts from `ra` to `rb` following `ground.heights`."""
    L = math.hypot(rb[0] - ra[0], rb[1] - ra[1])
    if not 0.05 <= L <= 1000:
        return []
    n_samp = max(3, int(math.ceil(L / 0.5)) + 1)
    ts = np.linspace(0.0, 1.0, n_samp)
    spts = np.column_stack([ra[0] + ts * (rb[0] - ra[0]), ra[1] + ts * (rb[1] - ra[1])])
    gz = ground.heights(spts)
    ok = np.isfinite(gz)
    if ok.sum() < 2:
        return []
    m_slope, c_int = np.polyfit(ts[ok], gz[ok], 1)
    za, zb = float(c_int), float(m_slope + c_int)
    if join_start and ok[0]:
        za = gz[0]
    if join_end and ok[-1]:
        zb = gz[-1]
    if abs(zb - za) > 1.5 * L + 1.0:
        return []   # wild vertical jump (e.g. off a retaining wall)
    if exit_width is not None:
        # Allow clearance above a projecting step on an uneven bank.
        lift = min(0.15, max(0., np.max(gz[ok] - (za + ts[ok] * (zb - za))) + 0.06 - height))
        return _exit_rail(ra, rb, za + lift, zb + lift, ground, exit_width <= 2.0, height)
    surfaces = _quad_prism(
        ra, rb,
        za + height - rail_w, zb + height - rail_w,
        za + height, zb + height,
        rail_w * 0.5,
    )
    n_posts = max(2, int(math.ceil(L / POST_STEP)) + 1)
    for k in range(int(join_start), n_posts):
        t = k / (n_posts - 1)
        pe = ra[0] + t * (rb[0] - ra[0])
        pn = ra[1] + t * (rb[1] - ra[1])
        z_rail = za + t * (zb - za) + height - rail_w * 0.5
        z_foot = float(ground.heights(np.array([(pe, pn)]))[0])
        if not math.isfinite(z_foot):
            z_foot = za + t * (zb - za)
        z_foot = min(z_foot, za + t * (zb - za)) - sink
        if z_rail > z_foot + 0.15:
            surfaces.extend(_post(pe, pn, z_foot, z_rail, post_w * 0.5))
    return surfaces


def _wet_steps(poly, mid, downhill, width, aare, ground):
    """Continue a flight over the water mesh, which stays intact above submerged treads.
    The survey ends at the bank. Depth and tread sizes below it are estimates."""
    axis = shapely.LineString([mid, mid + downhill * 50]).intersection(poly)
    if axis.is_empty:
        return []
    edge = mid + downhill * ((shapely.get_coordinates(axis) - mid) @ downhill).max()
    across = np.array([-downhill[1], downhill[0]])
    half = max(0.2, width / 2 - 0.22)
    # Only project into open river, never along a path or across a landing.
    probes = edge + np.array([0.4, 1.5, 3., 4.])[:, None] * downhill
    if not all(aare.covers(shapely.Point(probes[0] + side * across)) for side in (-half, half)):
        return []
    if not shapely.contains_xy(aare, *probes[1:].T).all():
        return []
    levels = ground.heights(probes[1:])
    top = ground.heights(np.array([edge - 0.10 * downhill]))[0]
    water = np.median(levels)
    if not -0.1 <= top - water <= 1.25:
        return []
    count = math.ceil((top - water + 0.35) / 0.17)
    faces = []
    for i in range(count):
        a = edge + i * 0.28 * downhill
        b = a + 0.28 * downhill
        z = top - (i + 1) * 0.17
        block = _quad_prism(a, b, water - 0.65, water - 0.65, z, z, half)
        faces.extend([block[0], block[2], block[3]])
        faces.append(_quad_prism(a, b, z - 0.17, z - 0.17, z, z, half)[5])
    return faces


def _aare_railing(poly, aare, ground, osm_override=None, height=AARE_RAIL_HEIGHT, steps=None):
    """Build one red Aare exit railing along one side of a surveyed river-entry stair `poly`."""
    mrr = poly.minimum_rotated_rectangle
    coords = np.asarray(mrr.exterior.coords, float)
    if len(coords) < 4:
        return []
    e0, e1 = coords[1] - coords[0], coords[2] - coords[1]
    L0, L1 = float(np.linalg.norm(e0)), float(np.linalg.norm(e1))
    if min(L0, L1) < 0.4 or max(L0, L1) < 1.2:
        return []
    u0, u1 = e0 / L0, e1 / L1
    mid = np.asarray(mrr.centroid.coords[0], float)

    # Pick whichever MRR axis carries the descent into the water
    best = None
    for u, L, W in ((u0, L0, L1), (u1, L1, L0)):
        ts = np.linspace(-0.42 * L, 0.42 * L, 5)
        pts = mid[None, :] + ts[:, None] * u[None, :]
        zs = ground.heights(pts)
        ok = np.isfinite(zs)
        if ok.sum() < 2:
            continue
        slope = float(np.polyfit(ts[ok], zs[ok], 1)[0])
        dz = abs(slope) * L
        if best is None or dz > best[0]:
            best = (dz, slope, u, L, W)
    if best is None or best[0] < 0.30 or best[3] < 1.2:
        return []
    _, slope, u, L, W = best
    # Orient `u` downhill (from bank top toward the water)
    if slope > 0:
        u = -u
    perp = np.array([-u[1], u[0]])  # left when looking downhill
    half_w = W * 0.5

    # Choose one side: explicit OSM left/right if present, else water-facing side for bank-parallel
    # stairs, else lower/open side (default +1 so every perpendicular stair gets one clean rail).
    side = None
    if osm_override is not None:
        osm_side, osm_dir = osm_override
        sign = 1 if (osm_dir[0] * u[0] + osm_dir[1] * u[1]) >= 0 else -1
        side = osm_side * sign
    if side is None:
        d_left = shapely.Point(mid + (half_w + 0.6) * perp).distance(aare)
        d_right = shapely.Point(mid - (half_w + 0.6) * perp).distance(aare)
        if abs(d_left - d_right) > 0.3:
            side = 1 if d_left < d_right else -1
        else:
            sz = ground.heights(np.array([
                mid - (half_w + 0.5) * perp,
                mid + (half_w + 0.5) * perp,
            ]))
            if np.isfinite(sz).all() and abs(sz[1] - sz[0]) > 0.25:
                side = 1 if sz[1] < sz[0] else -1
            else:
                side = 1

    if steps is not None:
        steps.extend(_wet_steps(poly, mid, u, W, aare, ground))
    off = side * max(0.20, half_w - AARE_EDGE_INSET)
    p0 = mid + off * perp - (L * 0.55) * u
    p1 = mid + off * perp + (L * 0.55) * u
    clipped = shapely.LineString([p0, p1]).intersection(poly)
    parts = [g for g in shapely.get_parts(clipped) if g.geom_type == 'LineString' and g.length >= 0.8]
    if not parts:
        return []
    seg = max(parts, key=lambda g: g.length)
    ra, rb = tuple(seg.coords[0][:2]), tuple(seg.coords[-1][:2])
    if np.dot(np.subtract(rb, ra), u) < 0:
        ra, rb = rb, ra
    return _build_rail(ra, rb, ground, height=height, exit_width=W)


def handrails(nodes, ways, ground):
    """Yield `(square_center, [(surfaces, colour), ...])` for outdoor OSM stairs with handrails
    and Bern's Aare river-entry stairs (red one-sided exit railing)."""
    corners = np.array(list(ground.squares)) * 1000
    box = (*corners.min(0), *(corners.max(0) + 1000))
    survey_polys = []
    for kind, rings in survey_objects(box, 'SOSF'):
        if kind == 'wichtige_Treppe' and len(rings[0]) >= 4:
            p = shapely.Polygon(rings[0], rings[1:])
            if not p.is_valid:
                p = shapely.make_valid(p)
            for part in shapely.get_parts(p):
                if part.geom_type == 'Polygon' and part.area >= 0.5:
                    survey_polys.append(part)
    poly_tree = shapely.STRtree(survey_polys) if survey_polys else None

    # Find the Aare polygon to identify surveyed water-entry stairs
    water, paths = [], []
    for kind, rings in survey_objects(box, 'LCSF'):
        if kind == 'Strasse_Weg':
            paths.append(rings)
        if kind == 'Gewaesser_fliessendes' and len(rings[0]) >= 4:
            p = shapely.Polygon(rings[0], rings[1:])
            if not p.is_valid:
                p = shapely.make_valid(p)
            water.append(p)
    paths = union(paths)
    shapely.prepare(paths)
    aare = None
    if water:
        parts = [g for g in shapely.get_parts(shapely.unary_union(water))
                 if g.geom_type == 'Polygon' and g.area >= AARE_MIN_RIVER_AREA]
        if parts:
            aare = shapely.unary_union(parts)

    aare_stair_ids = set()
    if aare is not None:
        for idx, p in enumerate(survey_polys):
            if p.area <= AARE_MAX_AREA and p.distance(aare) <= AARE_DIST:
                c = np.asarray(p.minimum_rotated_rectangle.exterior.coords, float)
                if len(c) >= 4 and min(np.linalg.norm(c[1] - c[0]), np.linalg.norm(c[2] - c[1])) <= AARE_MAX_WIDTH:
                    aare_stair_ids.add(idx)

    # Track explicit OSM handrail overrides for Aare stairs (e.g., handrail=no or handrail:left=yes)
    aare_no_rail = set()
    aare_side_override = {}

    baths = []
    for tags, ids in ways:
        if tags.get('wikidata') == 'Q1515399':
            outline = [nodes[i][:2] for i in ids if i in nodes]
            if len(outline) >= 4 and outline[0] == outline[-1]:
                baths.append(shapely.Polygon(outline))
            continue
        if tags.get('highway') != 'steps':
            continue
        if (tags.get('indoor', 'no') != 'no' or tags.get('tunnel', 'no') != 'no'
                or tags.get('bridge', 'no') != 'no' or tags.get('conveying', 'no') != 'no'):
            continue
        pts = [nodes[i][:2] for i in ids if i in nodes]
        if len(pts) < 2:
            continue
        mid_all = pts[len(pts) // 2]
        if not ground.inside(*mid_all):
            continue

        line = shapely.LineString(pts)
        if not 0.8 <= line.length <= 1000:
            continue
        matched_idx, matched_poly = None, None
        if poly_tree is not None:
            hits = poly_tree.query(line, predicate='intersects')
            if len(hits):
                matched_idx = max((int(i) for i in hits),
                                  key=lambda i: line.intersection(survey_polys[i]).length)
                matched_poly = survey_polys[matched_idx]

        # If this OSM way lies on an Aare water-entry stair, record explicit tags and let the red
        # Aare exit-railing pass emit its single red rail (avoiding a duplicate dark-metal rail).
        if matched_idx in aare_stair_ids:
            hr = (tags.get('handrail') or '').lower()
            if hr == 'no':
                aare_no_rail.add(matched_idx)
            else:
                left = tags.get('handrail:left', '').lower() == 'yes' or hr == 'left'
                right = tags.get('handrail:right', '').lower() == 'yes' or hr == 'right'
                if left ^ right:
                    d = np.array([pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1]], float)
                    if np.linalg.norm(d) > 0.2:
                        aare_side_override[matched_idx] = (1 if left else -1, d / np.linalg.norm(d))
            continue

        if not any(tags.get(k, '').lower() in ('yes', 'both', 'left', 'right', 'center')
                   for k in ('handrail', 'handrail:left', 'handrail:right', 'handrail:center')):
            continue

        if matched_poly is None and not _stepped(line, ground):
            continue   # a rail over a bare slope

        explicit_w = None
        if 'width' in tags:
            try:
                w = float(tags['width'].replace('m', '').strip().split(';')[0])
                if 0.6 <= w <= 12.0:
                    explicit_w = w
            except ValueError:
                pass

        if matched_poly is not None:
            # Clip the OSM centerline to the actual surveyed stair footprint so handrails
            # never overshoot out into adjacent streets, promenades or footways.
            clipped = line.intersection(matched_poly)
            parts = [g for g in shapely.get_parts(clipped) if g.geom_type == 'LineString' and g.length >= 0.8]
            if not parts:
                continue
            line = max(parts, key=lambda g: g.length)
            pts = [(float(c[0]), float(c[1])) for c in line.coords]
            if np.ptp(ground.heights(np.array(pts))) < MIN_STAIR_DROP:
                continue   # surveyed as a stair, but too flat for steps

        # Measure a consistent half-width across the stair so handrails stay straight across segments
        hw_r_vals, hw_l_vals = [], []
        if matched_poly is not None:
            for a, b in zip(pts, pts[1:]):
                L = math.hypot(b[0] - a[0], b[1] - a[1])
                if L < 0.5:
                    continue
                perp = (-(b[1] - a[1]) / L, (b[0] - a[0]) / L)
                probed = _probe_half_widths(matched_poly, ((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5), perp)
                if probed is not None:
                    hw_r_vals.append(probed[0])
                    hw_l_vals.append(probed[1])

        if hw_r_vals:
            hw_r, hw_l = float(np.median(hw_r_vals)), float(np.median(hw_l_vals))
        elif matched_poly is None and explicit_w is None and (sides := path_sides(line, paths)):
            hw_r, hw_l = sides   # as wide as ground_stairs.py makes it
        else:
            hw_r = hw_l = explicit_w * 0.5 if explicit_w is not None else DEFAULT_HALF

        # Choose the open side once per way, then offset the whole line so
        # neighbouring bars meet at bends.
        left = line.parallel_offset(hw_l + 0.6, 'left')
        right = line.parallel_offset(hw_r + 0.6, 'right')
        left_lower = False
        if not left.is_empty and not right.is_empty:
            samples = [g.interpolate(0.5, normalized=True).coords[0] for g in (left, right)]
            zl, zr = ground.heights(np.asarray(samples))
            left_lower = zl < zr
        surfaces = []
        for side in _sides_of(tags, hw_r + hw_l, left_lower):
            distance = side * max(0.25, (hw_l if side > 0 else hw_r) - EDGE_INSET)
            rail = shapely.offset_curve(line, distance, join_style='mitre', mitre_limit=2) if side else line
            for segment in shapely.get_parts(rail):
                coords = list(segment.coords)
                for i, (a, b) in enumerate(zip(coords, coords[1:])):
                    surfaces.extend(_build_rail(a, b, ground, join_start=i > 0, join_end=i < len(coords) - 2))

        if surfaces:
            yield mid_all, [(surfaces, DARK_METAL)]

    # Emit one red exit railing for each surveyed Aare river-entry stair
    if aare is not None:
        for idx in sorted(aare_stair_ids):
            poly = survey_polys[idx]
            c = poly.centroid
            if not ground.inside(c.x, c.y):
                continue
            height = LIDO_HEIGHT if any(poly.distance(b) < 2 for b in baths) else AARE_RAIL_HEIGHT
            steps, parts = [], []
            surfaces = _aare_railing(poly, aare, ground, aare_side_override.get(idx), height, steps)
            if surfaces and idx not in aare_no_rail:
                parts.append((surfaces, AARE_RED))
            if steps:
                parts.append((steps, (161, 159, 153)))
            if parts:
                yield (c.x, c.y), parts
