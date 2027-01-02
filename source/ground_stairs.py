"""3D stepped geometry for outdoor stairs, integrated into the ground TIN (swissground.py / ground_tin.py).

Sources combined (without duplicating any stair):
1. Canton of Bern cadastral survey (source/survey/): SOSF `wichtige_Treppe` polygons and SOLI
   `wichtige_Treppe` step nosings (Stufenkanten), which give exact tread and landing outlines for
   most surveyed stairs, including side cheek walls (Treppenwangen) where surveyed inside SOSF.
2. OpenStreetMap (`highway=steps`, via osm.py): fills in outdoor stairs the survey omits (park,
   footpath and residential stairs), and supplies `step_count` and `width` when a surveyed stair
   lacks SOLI lines.
3. swisstopo swissTLM3D (`tiles/stairs.json`, from source/swissstairs.py): fills in outdoor stairs
   that neither the survey nor OpenStreetMap has, and supplies road-class widths.

Architectural rules:
- Each stair is decomposed and solved from the whole object inside the square's margin before
  clipping to the 1 km square, so two squares meet seamlessly at the exact same step heights.
- Surveyed areas that share an edge are one stair: those without step edges between the flights are flat
  landings, and narrow strips on which the steps end are cheek walls.
- An OpenStreetMap stair along a surveyed path is as wide as the path; any other ends at the street.
- Steps within a flight are strictly horizontal, monotonic and evenly spaced in height.
- Synthesized stairs (surveyed without SOLI, OSM or TLM) follow Blondel's rule (2R + T ~ 63 cm,
  target riser 16.5 cm, min tread 26 cm), align cuts square to the stair's straight walls or
  flight axis, split multi-segment polylines at bends (>= 25 deg) with flat landings, and insert
  intermediate landings on long flights (> 18 steps).
- All stair footprints are mutually disjoint and replace the underlying TIN triangles cleanly so
  neither grass nor ground overlaps the steps."""
import json, math
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
import shapely
from scipy.sparse import coo_matrix, diags_array, lil_matrix
from scipy.sparse.csgraph import connected_components
from scipy.sparse.linalg import spsolve
from scipy.spatial import cKDTree
from shapely.ops import polygonize

from swissdata import to_lv95, union

SNAP = 0.01              # m: coordinate snap grid (matches ground_tin.py)
EXTEND = 0.03            # m: extend SOLI endpoints to close mm-scale digitization gaps
MAX_GAP = 0.5            # m: further than this from the next edge, a SOLI endpoint is meant to be loose
MIN_CELL_AREA = 0.02     # m²: ignore degenerate sliver polygons from polygonize
MIN_EDGE_LEN = 0.08      # m: minimum shared step-edge length between adjacent treads
MIN_RISER = 0.025        # m: below this height difference, treat adjacent cells as flush
MIN_STAIR_DROP = 0.15    # m: leave nearly flat polygons on the smooth ground TIN
TARGET_RISER = 0.165     # m: estimated outdoor riser height
MIN_TREAD = 0.26         # m: architectural minimum tread depth (Blondel 2R + T ~ 63 cm)
MAX_RISER = 0.22         # m: architectural maximum synthesized riser height
CHEEK_WIDTH = 0.65       # m: narrow flank strip on whose side >= 4 treads end is a sloped cheek wall
CHEEK_NEIGHBORS = 4
CHEEK_RAISE = 0.10       # m: stone coping height above adjacent treads on surveyed cheek walls
DEFAULT_WIDTH = 1.3      # m: usual park/footpath stair width when unmapped (a guess)
URBAN_WIDTH = 1.8        # m: usual urban/sidewalk stair width when unmapped (a guess)
URBAN_COVER = {'Trottoir', 'uebrige_befestigte', 'Verkehrsinsel'}
TLM_WIDTHS = {'1m Weg': 1.2, '2m Weg': 2.0, '3m Strasse': 2.6, '4m Strasse': 3.2, '6m Strasse': 4.0}
STREET = 'Strasse_Weg'
EXCLUDED_COVER = {'Gebaeude', 'Bahn', 'Wasserbecken',
                  'Gewaesser_stehendes', 'Gewaesser_fliessendes'}
TURN_ANGLE_DEG = 25.0    # deg: split multi-segment OSM/TLM stairs into straight flights + landing
EQUAL, NEARLY_EQUAL = 1e6, 100.0   # how much a flight's equal risers count against the ground's heights
CLIMBABLE = 0.3          # m: no riser is higher
MAX_FLIGHT_STEPS = 18    # insert an intermediate landing on longer synthesized flights
FLIGHT_CHUNK = 16        # steps per flight between synthesized landings
SHARED_EDGE = 0.3        # m: surveyed areas with this much edge in common are one stair
LANDING_LENGTH = 4.5     # m: a surveyed area without step edges that is longer than this
LANDING_DROP = 1.2       # m: and falls this much is a flight whose edges are missing, and one this
                         # far over or under its neighbours doesn't belong to them
ON_PATH = 0.7            # share of an OSM stair's line on a surveyed street or path: the path is the stair
PAINT_CLEAR = 1.0        # m: more than between a crossing's stripes, so that no step is left between them
MAX_PATH = 5.0           # m: a wider street than this doesn't give the stair's width


def read_osm_steps(path):
    """Read OSM `highway=steps` ways from an OSM XML extract (from osm.only).
    Returns list of dicts: {line: [(e, n), ...], step_count, width, outdoor}."""
    if not path or not Path(path).is_file():
        return []
    root = ET.parse(path).getroot()
    nodes = {nd.get('id'): to_lv95(float(nd.get('lat')), float(nd.get('lon'))) for nd in root.iter('node')}
    out = []
    for way in root.iter('way'):
        tags = {t.get('k'): t.get('v') for t in way.findall('tag')}
        if tags.get('highway') != 'steps':
            continue
        pts = [nodes[r.get('ref')] for r in way.findall('nd') if r.get('ref') in nodes]
        if len(pts) < 2:
            continue
        sc = None
        if 'step_count' in tags:
            try:
                v = int(tags['step_count'].split(';')[0].strip())
                if 2 <= v <= 500:
                    sc = v
            except ValueError:
                pass
        width = None
        if 'width' in tags:
            try:
                w = float(tags['width'].replace('m', '').strip().split(';')[0])
                if 0.6 <= w <= 12.0:
                    width = w
            except ValueError:
                pass
        outdoor = (
            tags.get('indoor', 'no') == 'no'
            and tags.get('tunnel', 'no') == 'no'
            and tags.get('bridge', 'no') == 'no'
            and tags.get('conveying', 'no') == 'no'
        )
        out.append({
            'line': pts,
            'step_count': sc,
            'width': width,
            'outdoor': outdoor,
        })
    return out


def read_tlm_stairs(path):
    """Read swissTLM3D stairs from `tiles/stairs.json` (source/swissstairs.py)."""
    p = Path(path)
    if not p.is_file():
        return []
    raw = json.loads(p.read_text())
    out = []
    for item in raw:
        pts = [(2600000 + e / 10, 1200000 + n / 10) for e, n, _ in item['line']]
        if len(pts) >= 2:
            out.append({
                'line': pts,
                'width': TLM_WIDTHS.get(item.get('class'), DEFAULT_WIDTH),
                'kind': item.get('kind', 'Treppe'),
            })
    return out


def _as_polygons(geom):
    if geom is None or geom.is_empty:
        return []
    out = []
    for part in shapely.get_parts(geom):
        if part.geom_type == 'Polygon' and part.area >= MIN_CELL_AREA:
            out.append(part)
        elif part.geom_type == 'MultiPolygon':
            out.extend(q for q in shapely.get_parts(part) if q.area >= MIN_CELL_AREA)
    return out


def _clean_poly(rings):
    if not rings or len(rings[0]) < 4:
        return None
    p = shapely.Polygon(rings[0], rings[1:])
    if not p.is_valid:
        p = shapely.make_valid(p)
    parts = _as_polygons(p)
    return max(parts, key=lambda q: q.area) if parts else None


def path_sides(line, street):
    """How far the surveyed path that a stair's line runs on reaches to its (right, left), the medians along
    it; None where the line isn't on a path (ON_PATH), or on one too wide to be the stair (MAX_PATH)."""
    if line.intersection(street).length < ON_PATH * line.length:
        return None
    sides = []
    coords = np.asarray(line.coords, float)[:, :2]
    for a, b in zip(coords, coords[1:]):
        length = math.hypot(*(b - a))
        if length < 0.1:
            continue
        across = np.array([a[1] - b[1], b[0] - a[0]]) / length   # to the left
        for t in np.linspace(0, 1, max(2, math.ceil(length)) + 1)[1:-1]:
            at = a + t * (b - a)
            if not shapely.intersects_xy(street, *at):
                continue
            here = []
            for side in (-1, 1):
                ray = shapely.LineString([at, at + side * MAX_PATH * across])
                hit = shapely.get_parts(ray.intersection(street))
                here.append(max((h.length for h in hit if h.distance(shapely.Point(at)) < SNAP), default=0.0))
            sides.append(here)
    if not sides:
        return None
    right, left = np.median(sides, axis=0)
    return (float(right), float(left)) if 0.6 <= right + left <= MAX_PATH else None


def collect_stairs(reach, survey_sosf, survey_soli, land_covers, osm_steps=(), tlm_stairs=(), paint=()):
    """Collect mutually disjoint stair specs intersecting `reach`: survey SOSF+SOLI first, then
    non-overlapping outdoor OSM steps, then non-overlapping swissTLM3D stairs. These two keep PAINT_CLEAR off
    the street's `paint` (areas): where it has crossings or parking spaces, no steps are.
    Returns list of dicts: {poly, soli, osm_line, step_count, width, source}."""
    reach_box = shapely.box(*reach)
    specs = []

    soli_lines = [shapely.LineString(line) for line in survey_soli if len(line) >= 2]
    soli_tree = shapely.STRtree(soli_lines) if soli_lines else None

    # Filter OSM steps and TLM stairs to reach
    osm_in = []
    for s in osm_steps:
        ls = shapely.LineString(s['line'])
        if ls.intersects(reach_box) and 0.4 <= ls.length <= 1000:
            osm_in.append((s, ls))
    osm_tree = shapely.STRtree([ls for _, ls in osm_in]) if osm_in else None

    tlm_in = []
    for t in tlm_stairs:
        ls = shapely.LineString(t['line'])
        if ls.intersects(reach_box) and 0.4 <= ls.length <= 1000:
            tlm_in.append((t, ls))
    tlm_tree = shapely.STRtree([ls for _, ls in tlm_in]) if tlm_in else None

    # 1. Cadastral survey stairs (SOSF + SOLI), keeping polygons mutually disjoint
    taken_union = shapely.Polygon()
    for rings in survey_sosf:
        poly = _clean_poly(rings)
        if poly is None or not poly.intersects(reach_box):
            continue
        if not taken_union.is_empty and poly.intersects(taken_union):
            clipped = _as_polygons(shapely.difference(poly, taken_union))
            if not clipped:
                continue
            poly = max(clipped, key=lambda q: q.area)
            if poly.area < 0.2:
                continue
        taken_union = shapely.union(taken_union, poly)
        hits = []
        if soli_tree is not None:
            for idx in soli_tree.query(poly, predicate='intersects'):
                line = soli_lines[idx]
                inter = line.intersection(poly)
                if inter.length > 0.05 and not shapely.buffer(poly.boundary, EXTEND).contains(inter):
                    hits.append(line)
        step_count, osm_line = None, None
        if osm_tree is not None:
            ohits = [osm_in[i] for i in osm_tree.query(poly, predicate='intersects')]
            if len(ohits) == 1:
                step_count, osm_line = ohits[0][0]['step_count'], ohits[0][1]
        specs.append({
            'poly': poly, 'soli': hits, 'osm_line': osm_line,
            'step_count': step_count, 'width': None, 'source': 'survey',
        })

    if not osm_in and not tlm_in:
        return specs

    # Exclusion area for synthesized OSM / TLM stairs: buildings, roads, water, rail, and all prior stairs
    street = union(land_covers.get(STREET, []))
    paint = [p for p in paint if shapely.intersects(p, reach_box)]
    excl_parts = [union(land_covers[k]) for k in EXCLUDED_COVER if k in land_covers and land_covers[k]]
    excl_parts.extend(shapely.buffer(paint, PAINT_CLEAR))
    if not taken_union.is_empty:
        excl_parts.append(taken_union)
    excluded = shapely.union_all(excl_parts) if excl_parts else shapely.Polygon()

    urban_parts = [union(land_covers[k]) for k in URBAN_COVER if k in land_covers and land_covers[k]]
    urban_area = shapely.union_all(urban_parts) if urban_parts else shapely.Polygon()
    if not urban_area.is_empty:
        shapely.prepare(urban_area)

    survey_buf = shapely.buffer(taken_union, 1.5) if not taken_union.is_empty else shapely.Polygon()
    if not survey_buf.is_empty:
        shapely.prepare(survey_buf)

    def infer_width(line, explicit_width):
        if explicit_width is not None:
            return max(0.8, min(5.0, explicit_width))
        if tlm_tree is not None:
            hits = tlm_tree.query(line, predicate='dwithin', distance=2.5)
            if len(hits):
                return max(0.8, min(5.0, tlm_in[int(hits[0])][0]['width']))
        if not urban_area.is_empty and shapely.intersects(urban_area, line):
            return URBAN_WIDTH
        return DEFAULT_WIDTH

    def add_line_stair(line, width, step_count, source, existing_buf):
        nonlocal excluded
        if line.length < 0.8:
            return
        if not existing_buf.is_empty and shapely.intersects(existing_buf, line):
            outside = shapely.difference(line, existing_buf)
            if outside.length < 0.7 * line.length:
                return
        # not swissTLM3D's, whose lines run on over the paths between the flights
        on_path = source == 'osm' and line.intersection(street).length >= ON_PATH * line.length
        sides = path_sides(line, street) if on_path and width is None else None
        w = infer_width(line, width)
        poly = shapely.buffer(line, w / 2, cap_style='flat', join_style='mitre', mitre_limit=2.0)
        if sides:   # the path's width on it, the usual one where the stair goes on beyond
            filled = shapely.buffer(line, max(sides), cap_style='flat', join_style='mitre', mitre_limit=2.0)
            poly = shapely.union(shapely.intersection(filled, street), shapely.difference(poly, street))
            w = max(w, 2 * max(sides))
        elif not on_path:
            poly = shapely.difference(poly, street)
        poly = shapely.difference(poly, excluded)
        for part in _as_polygons(poly):
            if part.area < 0.8:
                continue
            specs.append({
                'poly': part, 'soli': [], 'osm_line': line,
                'step_count': step_count, 'width': w, 'source': source,
            })
            excluded = shapely.union(excluded, part) if not excluded.is_empty else part

    # 2. Outdoor OSM highway=steps not covered by the survey
    for s, ls in osm_in:
        if not s['outdoor']:
            continue
        add_line_stair(ls, s['width'], s['step_count'], 'osm', survey_buf)

    # 3. swissTLM3D outdoor stairs not covered by survey or OSM
    if tlm_in:
        osm_all = [ls for _, ls in osm_in]
        covered_parts = ([survey_buf] if not survey_buf.is_empty else []) + (
            [shapely.buffer(shapely.union_all(osm_all), 3.0)] if osm_all else []
        )
        tlm_excl = shapely.union_all(covered_parts) if covered_parts else shapely.Polygon()
        if not tlm_excl.is_empty:
            shapely.prepare(tlm_excl)
        for t, ls in tlm_in:
            if t['kind'] != 'Treppe':   # bridges and underpasses have their own structures/tunnels
                continue
            add_line_stair(ls, t['width'], None, 'tlm', tlm_excl)

    return specs


def join_surveyed(specs, surface_fn):
    """The specs with the surveyed areas that share an edge joined to one stair, so that its heights are solved
    together. The survey often has each flight, landing and side wall of a stair as an area of its own. One without
    step edges beside one that has them is a landing or a wall, not a flight to make up steps for, unless it is
    long and steep (LANDING_LENGTH, LANDING_DROP), or lies at the foot of the others rather than at their level."""
    surveyed = [s for s in specs if s.get('source', 'survey') == 'survey']
    polys = [s['poly'] for s in surveyed]
    if not polys:
        return specs
    tree = shapely.STRtree(polys)
    near = [[] for _ in polys]
    for i, j in zip(*tree.query(polys, predicate='dwithin', distance=SNAP)):
        if i < j and shapely.buffer(polys[i], SNAP).intersection(polys[j].boundary).length >= SHARED_EDGE:
            near[i].append(int(j))
            near[j].append(int(i))
    stepped = [len(s['soli']) >= 2 for s in surveyed]

    def separate(i):
        if stepped[i]:
            return False
        edges = {line for j in near[i] for line in surveyed[j]['soli']}
        if sum(shapely.dwithin(polys[i], line, 2 * EXTEND) for line in edges) >= CHEEK_NEIGHBORS:
            return False   # a wall beside the steps
        corners = np.asarray(polys[i].minimum_rotated_rectangle.exterior.coords)
        long = np.linalg.norm(np.diff(corners[:3], axis=0), axis=1).max()
        if long > LANDING_LENGTH and _cell_ext_drop(polys[i], surface_fn) > LANDING_DROP:
            return True
        level = _sample_cells_heights([polys[i]], surface_fn)[0]
        beside = [part for j in near[i] if stepped[j] for part in _as_polygons(shapely.buffer(polys[i], 0.6).intersection(polys[j]))]
        return bool(beside) and np.abs(_sample_cells_heights(beside, surface_fn) - level).min() > LANDING_DROP
    alone = [separate(i) for i in range(len(polys))]
    pairs = np.array([(i, j) for i in range(len(polys)) for j in near[i] if not alone[i] and not alone[j]], int).reshape(-1, 2)
    count, label = connected_components(coo_matrix((np.ones(len(pairs)), pairs.T), shape=(len(polys),) * 2))
    out = [s for s in specs if s.get('source', 'survey') != 'survey']
    for one in range(count):
        group = np.flatnonzero(label == one)
        whole = shapely.union_all([polys[k] for k in group], grid_size=SNAP)
        if len(group) == 1 or not any(stepped[k] for k in group) or whole.geom_type != 'Polygon':
            out.extend(surveyed[k] for k in group)
            continue
        # each edge once, also where it runs through two of the areas
        edges = list(dict.fromkeys(line for k in group for line in surveyed[k]['soli']))
        out.append({**surveyed[group[0]], 'poly': whole, 'soli': edges, 'parts': [polys[k] for k in group], 'osm_line': None, 'step_count': None})
    return out


def _extend_lines(lines, outlines):
    """The step edges, longer by EXTEND at both ends, and by up to MAX_GAP where one ends short of the `outlines` or
    another edge: an edge with a loose end divides nothing, and its steps would become one."""
    tree = shapely.STRtree([*outlines, *lines])
    out = []
    for k, line in enumerate(lines):
        coords = np.asarray(line.coords, float)[:, :2]
        ends = []
        for p, q in ((coords[0], coords[1]), (coords[-1], coords[-2])):
            length = math.hypot(*(p - q))
            if length < 1e-6:
                ends.append(p)
                continue
            ahead = (p - q) / length
            others = [i for i in tree.query(shapely.Point(p), predicate='dwithin', distance=MAX_GAP) if i != len(outlines) + k]
            near = shapely.union_all(tree.geometries.take(others))
            gap = EXTEND
            if not shapely.dwithin(near, shapely.Point(p), EXTEND):
                hit = shapely.LineString([p, p + MAX_GAP * ahead]).intersection(near)
                if not hit.is_empty:
                    gap += hit.distance(shapely.Point(p))
            ends.append(p + gap * ahead)
        out.append(shapely.LineString([ends[0], *coords[1:-1], ends[1]]))
    return out


def _sample_cells_heights(cells, surface_fn):
    """Vectorized robust representative terrain height for each cell (median of interior points)."""
    all_pts = []
    slices = []
    for cell in cells:
        start = len(all_pts)
        rep = cell.representative_point()
        center = np.array([rep.x, rep.y], float)
        all_pts.append(center)
        cx, cy = cell.centroid.x, cell.centroid.y
        if cell.contains(shapely.Point(cx, cy)):
            all_pts.append(np.array([cx, cy], float))
        ext = np.asarray(cell.exterior.coords, float)[:, :2]
        if len(ext) > 1:
            step = max(1, len(ext) // 8)
            for p in center + 0.7 * (ext[::step] - center):
                all_pts.append(p)
        slices.append((start, len(all_pts)))
    if not all_pts:
        return np.zeros(0, float)
    zs = surface_fn(np.asarray(all_pts, float))
    out = np.full(len(cells), np.nan, float)
    for k, (a, b) in enumerate(slices):
        v = zs[a:b]
        f = v[np.isfinite(v)]
        if len(f):
            out[k] = float(np.median(f))
    return out


def _cell_ext_drop(cell, surface_fn):
    ext = np.asarray(cell.exterior.coords, float)[:, :2]
    zs = surface_fn(ext)
    finite = zs[np.isfinite(zs)]
    return float(finite.max() - finite.min()) if len(finite) else 0.0


def _adjacency(cells):
    """Return `(step_edges, all_edges)`: pairs (i, j) with i < j where cells share >= MIN_EDGE_LEN, and
    all of them as (i, j, shared length). `all_edges` includes every touching pair (so risers/side faces seal cleanly with no gaps).
    `step_edges` excludes short side-end touches (e.g., a 35 cm tread end touching a flanking terrace
    when the tread's real nosings are several metres long), while never isolating any cell."""
    n = len(cells)
    if n < 2:
        return [], []
    tree = shapely.STRtree(cells)
    ai, bi = tree.query(cells, predicate='touches')
    elens = []
    max_e = np.zeros(n, float)
    for i, j in zip(ai, bi):
        if i >= j:
            continue
        L = cells[i].boundary.intersection(cells[j].boundary).length
        if L >= MIN_EDGE_LEN:
            i, j = int(i), int(j)
            elens.append((i, j, float(L)))
            if L > max_e[i]:
                max_e[i] = L
            if L > max_e[j]:
                max_e[j] = L
    step_edges = [
        (i, j) for i, j, L in elens
        if not (L < 0.85 and (L < 0.35 * max_e[i] or L < 0.35 * max_e[j]))
    ]
    # Never leave a cell disconnected from the step graph if it had touching neighbors
    deg = np.zeros(n, int)
    for i, j in step_edges:
        deg[i] += 1
        deg[j] += 1
    if (deg == 0).any():
        step_set = set(step_edges)
        for c in np.flatnonzero(deg == 0):
            cands = [(L, i, j) for i, j, L in elens if i == c or j == c]
            if cands:
                _, i, j = max(cands)
                if (i, j) not in step_set:
                    step_edges.append((i, j))
                    step_set.add((i, j))
    return step_edges, elens


def _flight_cut_positions(L, dz, width, step_count=None):
    """Return sorted distances `s` along a straight flight [0, L] where step nosings sit.
    Follows Blondel's rule (2R + T ~ 63 cm) on steep ground, naturally producing longer treads on
    gently sloped ground (stepped ramps down to 5% grade), and inserts flat architectural landings
    on long steep flights."""
    if L < 0.45 or dz < MIN_STAIR_DROP or dz / L < 0.05:
        return []
    if step_count is not None and 0.10 <= dz / step_count <= 0.24 and L / step_count >= 0.22:
        n_steps = int(step_count)
    else:
        n_steps = max(2, int(round(dz / TARGET_RISER)))
        max_by_tread = max(2, int(math.floor(L / MIN_TREAD)))
        min_by_riser = max(2, int(math.ceil(dz / MAX_RISER)))
        n_steps = max(min_by_riser, min(n_steps, max_by_tread))
    if n_steps < 2:
        return []

    # Long steep synthesized flight -> break into evenly spaced sub-flights with flat landings
    # (gently sloped stepped ramps already have long treads >= 0.60 m and need no extra landings)
    if n_steps > MAX_FLIGHT_STEPS and (L / n_steps) < 0.60:
        n_flights = max(2, int(math.ceil(n_steps / FLIGHT_CHUNK)))
        landing_len = max(1.1, min(1.8, width or DEFAULT_WIDTH))
        avail = L - (n_flights - 1) * landing_len
        if avail >= n_steps * MIN_TREAD:
            base = n_steps // n_flights
            rem = n_steps % n_flights
            tread = avail / n_steps
            cuts = []
            pos = 0.0
            for f in range(n_flights):
                nf = base + (1 if f < rem else 0)
                for k in range(1, nf):
                    cuts.append(pos + k * tread)
                pos += nf * tread
                if f + 1 < n_flights:
                    cuts.append(pos)             # start of landing
                    pos += landing_len
                    cuts.append(pos)             # end of landing
            return [s for s in cuts if 0.05 < s < L - 0.05]

    return [L * k / n_steps for k in range(1, n_steps)]


def _split_polyline_flights(coords):
    """Split a 2D polyline into straight flights whenever consecutive segments turn by >= TURN_ANGLE_DEG.
    Returns list of (p0, p1) flight segments."""
    pts = [np.asarray(c[:2], float) for c in coords]
    # Remove duplicate / tiny steps
    clean = [pts[0]]
    for p in pts[1:]:
        if math.hypot(*(p - clean[-1])) > 0.05:
            clean.append(p)
    if len(clean) < 2:
        return []
    cos_thresh = math.cos(math.radians(TURN_ANGLE_DEG))
    flights = []
    start = clean[0]
    prev_dir = clean[1] - clean[0]
    prev_dir /= math.hypot(*prev_dir)
    for i in range(1, len(clean) - 1):
        v = clean[i + 1] - clean[i]
        L = math.hypot(*v)
        if L < 1e-6:
            continue
        d = v / L
        if float(np.dot(prev_dir, d)) < cos_thresh:
            flights.append((start, clean[i]))
            start = clean[i]
            prev_dir = d
    flights.append((start, clean[-1]))
    return [(a, b) for a, b in flights if math.hypot(*(b - a)) >= 0.4]


def _synthesize_polyline_cells(poly, line, width, surface_fn, step_count=None):
    """Synthesize straight, evenly spaced flights and corner landings for an OSM/TLM polyline stair."""
    flights = _split_polyline_flights(list(line.coords))
    if not flights:
        return []
    w = width if width is not None else DEFAULT_WIDTH
    half_cut = w * 0.75 + 0.5
    cuts = []
    single_sc = step_count if len(flights) == 1 else None
    has_turns = len(flights) > 1
    landing_pad = min(0.7, w * 0.55) if has_turns else 0.0

    for fi, (a, b) in enumerate(flights):
        v = b - a
        L = math.hypot(v[0], v[1])
        if L < 0.45:
            continue
        u = v / L
        perp = np.array([-u[1], u[0]])
        # Leave room for a flat square landing at bends between flights
        s_start = landing_pad if (has_turns and fi > 0) else 0.0
        s_end = L - (landing_pad if (has_turns and fi + 1 < len(flights)) else 0.0)
        if s_end - s_start < 0.45:
            continue
        # Sample terrain along this flight
        sample_s = np.linspace(s_start, s_end, max(4, int(math.ceil((s_end - s_start) / 0.5)) + 1))
        pts = a + sample_s[:, None] * u
        zs = surface_fn(pts)
        ok = np.isfinite(zs)
        if ok.sum() < 2:
            continue
        dz = abs(float(zs[ok][-1] - zs[ok][0]))
        rel_cuts = _flight_cut_positions(s_end - s_start, dz, w, single_sc)
        if has_turns and fi > 0:
            rel_cuts = [0.0] + rel_cuts
        if has_turns and fi + 1 < len(flights):
            rel_cuts = rel_cuts + [s_end - s_start]
        for s in rel_cuts:
            mid = a + u * (s_start + s)
            cuts.append(shapely.LineString([tuple(mid - perp * half_cut), tuple(mid + perp * half_cut)]))

    if not cuts:
        return []
    net = shapely.union_all([poly.boundary, *cuts], grid_size=SNAP)
    return [c for c in polygonize(net) if poly.contains(c.representative_point()) and c.area >= MIN_CELL_AREA]


def _snap_direction_to_mrr(poly, u):
    """Snap climb direction `u` to the polygon's minimum rotated rectangle axis when aligned within 35 deg,
    so synthesized steps sit strictly square to the stair's straight side walls."""
    mrr = poly.minimum_rotated_rectangle
    if mrr is None or mrr.geom_type != 'Polygon':
        return u
    c = np.asarray(mrr.exterior.coords, float)[:, :2]
    if len(c) < 4:
        return u
    best_axis, best_dot = None, 0.0
    for i in (0, 1):
        v = c[i + 1] - c[i]
        L = math.hypot(v[0], v[1])
        if L < 1e-6:
            continue
        axis = v / L
        d = abs(float(np.dot(axis, u)))
        if d > best_dot:
            best_dot = d
            best_axis = axis if float(np.dot(axis, u)) >= 0 else -axis
    if best_axis is not None and best_dot >= math.cos(math.radians(35.0)):
        return best_axis
    return u


def _synthesize_cells(poly, surface_fn, osm_line=None, step_count=None, width=None, source='survey'):
    """Cut a stair polygon without SOLI lines into evenly spaced, square step treads."""
    if source in ('osm', 'tlm') and osm_line is not None and len(osm_line.coords) >= 2:
        cells = _synthesize_polyline_cells(poly, osm_line, width, surface_fn, step_count)
        if len(cells) >= 2:
            return cells

    ext = np.asarray(poly.exterior.coords, float)[:, :2]
    if len(ext) < 4:
        return []
    minx, miny, maxx, maxy = poly.bounds
    nx = max(3, min(20, int(math.ceil((maxx - minx) / 0.5)) + 1))
    ny = max(3, min(20, int(math.ceil((maxy - miny) / 0.5)) + 1))
    gx, gy = np.meshgrid(np.linspace(minx, maxx, nx), np.linspace(miny, maxy, ny))
    grid = np.column_stack([gx.ravel(), gy.ravel()])
    inside = shapely.contains_xy(poly, grid[:, 0], grid[:, 1])
    samples = np.vstack([ext, grid[inside]]) if inside.any() else ext
    zs = surface_fn(samples)
    ok = np.isfinite(zs)
    if ok.sum() < 3:
        return []
    pts, zs = samples[ok], zs[ok]
    origin = pts.mean(0)
    rel = pts - origin
    A = np.column_stack([rel[:, 0], rel[:, 1], np.ones(len(rel))])
    coef, *_ = np.linalg.lstsq(A, zs, rcond=None)
    grad = coef[:2]
    gnorm = math.hypot(grad[0], grad[1])

    u = None
    if osm_line is not None and osm_line.length >= 0.4:
        c = np.asarray(osm_line.coords, float)[:, :2]
        v = c[-1] - c[0]
        vn = math.hypot(v[0], v[1])
        if vn > 0.3:
            u = v / vn
            if gnorm > 1e-4 and float(np.dot(u, grad)) < 0:
                u = -u
    if u is None:
        if gnorm < 0.05:
            return []
        u = grad / gnorm
    # Keep synthesized steps square to the stair polygon's straight side walls
    u = _snap_direction_to_mrr(poly, u)

    proj = (ext - origin) @ u
    s0, s1 = float(proj.min()), float(proj.max())
    L = s1 - s0
    if L < 0.45:
        return []
    p_proj = rel @ u
    lo_m = p_proj <= s0 + max(0.3, 0.15 * L)
    hi_m = p_proj >= s1 - max(0.3, 0.15 * L)
    z_lo = float(np.median(zs[lo_m])) if lo_m.any() else float(zs.min())
    z_hi = float(np.median(zs[hi_m])) if hi_m.any() else float(zs.max())
    # Combine end-band difference with fitted plane slope across full span L so gentle slopes
    # aren't underestimated by the 15% end margins.
    dz = max(abs(z_hi - z_lo), min(float(zs.max() - zs.min()), abs(float(np.dot(grad, u))) * L))

    perp = np.array([-u[1], u[0]])
    w_est = float(np.ptp((ext - origin) @ perp))
    cut_s = _flight_cut_positions(L, dz, width or w_est, step_count)
    if not cut_s:
        return []
    w_span = w_est + 2.0
    cuts = []
    for s in cut_s:
        mid = origin + u * (s0 + s)
        cuts.append(shapely.LineString([tuple(mid - perp * w_span), tuple(mid + perp * w_span)]))
    net = shapely.union_all([poly.boundary, *cuts], grid_size=SNAP)
    return [c for c in polygonize(net) if poly.contains(c.representative_point()) and c.area >= MIN_CELL_AREA]


def decompose_stair(spec, surface_fn):
    """Decompose a stair spec into (treads, cheeks):
    - treads: list of flat step/landing Polygons
    - cheeks: list of narrow sloped side cheek-wall Polygons (surveyed inside SOSF)."""
    poly, soli = spec['poly'], spec['soli']
    cells = []
    if len(soli) >= 2:
        outlines = [p.boundary for p in spec.get('parts', [poly])]
        net = shapely.union_all([*outlines, *_extend_lines(soli, outlines)], grid_size=SNAP)
        cells = [c for c in polygonize(net) if poly.contains(c.representative_point()) and c.area >= MIN_CELL_AREA]

    if len(cells) < 2:
        cells = _synthesize_cells(
            poly, surface_fn, spec.get('osm_line'), spec.get('step_count'),
            spec.get('width'), spec.get('source', 'survey'),
        )
        return cells, []

    # Detect long narrow cheek-wall strips that flank a flight of steps
    _, all_edges = _adjacency(cells)
    # how many others end on each one's side: a tread between two walls touches four cells too, but the next treads
    # along its whole length
    span = [math.dist(b[:2], b[2:]) for b in shapely.bounds(cells)]
    ends = np.zeros(len(cells), int)
    for i, j, shared in all_edges:
        ends[i] += shared < 0.5 * span[i]
        ends[j] += shared < 0.5 * span[j]
    treads, cheeks = [], []
    for idx, c in enumerate(cells):
        width = 2.0 * c.area / c.length if c.length > 0 else 0.0
        if ends[idx] >= CHEEK_NEIGHBORS and width < CHEEK_WIDTH:
            cheeks.append(c)
        else:
            treads.append(c)
    return treads, cheeks


def solve_step_heights(treads, surface_fn):
    """Assign a clean, monotonic, architecturally even flat height `z_k` to each tread/landing cell.
    Returns the heights or None if the stair is effectively flat."""
    m = len(treads)
    if m < 2:
        return None
    h = _sample_cells_heights(treads, surface_fn)
    if not np.isfinite(h).all():
        finite = np.isfinite(h)
        if finite.sum() < 2:
            return None
        centers = np.array([[c.centroid.x, c.centroid.y] for c in treads])
        _, near = cKDTree(centers[finite]).query(centers[~finite])
        h[~finite] = h[finite][near]
    if float(h.max() - h.min()) < MIN_STAIR_DROP:
        return None

    step_edges, all_edges = _adjacency(treads)
    if not step_edges:
        return None

    adj = [[] for _ in range(m)]
    for i, j in step_edges:
        adj[i].append(j)
        adj[j].append(i)

    areas = np.array([c.area for c in treads], float)
    med_area = float(np.median(areas))
    z = h.copy()
    visited = np.zeros(m, bool)

    for start in range(m):
        if visited[start]:
            continue
        comp = []
        stack = [start]
        visited[start] = True
        while stack:
            u = stack.pop()
            comp.append(u)
            for v in adj[u]:
                if not visited[v]:
                    visited[v] = True
                    stack.append(v)
        n = len(comp)
        if n < 2:
            continue
        local = {g: i for i, g in enumerate(comp)}
        cedges = [(local[i], local[j]) for i in comp for j in adj[i] if i < j]
        hc = h[comp]
        ac = areas[comp]

        # 1. Area-weighted Laplacian-smoothed height `s` for robust uphill edge orientation
        L = lil_matrix((n, n), dtype=float)
        rhs_s = np.zeros(n, float)
        for i in range(n):
            ws = math.sqrt(max(ac[i], 0.25))
            L[i, i] = ws
            rhs_s[i] = ws * hc[i]
        for i, j in cedges:
            L[i, i] += 16.0
            L[j, j] += 16.0
            L[i, j] -= 16.0
            L[j, i] -= 16.0
        s = spsolve(L.tocsc(), rhs_s)

        # A narrow degree-2 step tread sandwiched between two neighbors cannot be a local peak or
        # dip in real architecture (only landings/terraces can reverse direction). Relax any noisy
        # LiDAR hump/dip on narrow treads so the flight stays strictly monotonic from end to end.
        cadj = [[] for _ in range(n)]
        for i, j in cedges:
            cadj[i].append(j)
            cadj[j].append(i)
        narrow = [len(cadj[i]) == 2 and ac[i] <= 2.2 * med_area for i in range(n)]
        for _ in range(n + 4):
            changed = False
            for i in range(n):
                if not narrow[i]:
                    continue
                a, b = cadj[i]
                lo_s, hi_s = (s[a], s[b]) if s[a] <= s[b] else (s[b], s[a])
                if s[i] > hi_s or s[i] < lo_s:
                    s[i] = 0.5 * (lo_s + hi_s)
                    changed = True
            if not changed:
                break

        lowers = [[] for _ in range(n)]
        highers = [[] for _ in range(n)]
        for i, j in cedges:
            lo, hi = (i, j) if s[i] <= s[j] else (j, i)
            lowers[hi].append(lo)
            highers[lo].append(hi)

        # 2. Least-squares solve: strong anchors on terminal steps and landings, gentle data weight on interior flight treads
        # so 1 m LiDAR bumps never compress or stretch individual risers.
        anchors, rhs = np.zeros(n, float), np.zeros(n, float)
        for i in range(n):
            is_end = (len(lowers[i]) == 0) or (len(highers[i]) == 0)
            is_landing = ac[i] > 2.2 * med_area
            anchors[i] = 8.0 if is_end else (3.0 if is_landing else 0.15)
            rhs[i] = anchors[i] * hc[i]

        # Equal-riser smoothness ((z_hi - z_mid) - (z_mid - z_lo)) = 0 on interior flight treads
        flight = []
        for mid in range(n):
            if len(lowers[mid]) == 1 and len(highers[mid]) == 1:
                lo, hi = lowers[mid][0], highers[mid][0]
                if ac[mid] <= 2.2 * min(ac[lo], ac[hi]):
                    flight.append((lo, mid, hi))

        bends = coo_matrix((np.tile([1.0, -2.0, 1.0], len(flight)),
                            (np.repeat(np.arange(len(flight)), 3), np.ravel(flight).astype(int))), (len(flight), n))

        # A flight's risers are all the same, whatever the ground beside it does (under a roof it is that of the gardens round the
        # stair). Where that gives none that anybody could climb, the survey lacks a landing, and they follow the ground.
        for equal in (EQUAL, NEARLY_EQUAL):
            zc = spsolve((diags_array(anchors) + equal * bends.T @ bends).tocsc(), rhs)
            if all(abs(zc[mid] - zc[lo]) <= CLIMBABLE for lo, mid, _ in flight):
                break

        # 3. Monotonicity projection along topological order of s so no step ever goes backwards
        order = np.argsort(s)
        for _ in range(12):
            changed = False
            for u in order:
                for hi in highers[u]:
                    if zc[hi] < zc[u]:
                        avg = 0.5 * (zc[hi] + zc[u])
                        zc[u] = zc[hi] = avg
                        changed = True
            if not changed:
                break

        z[comp] = zc

    if float(z.max() - z.min()) < MIN_STAIR_DROP:
        return None
    if not any(abs(z[j] - z[i]) >= MIN_RISER for i, j, _ in all_edges):
        return None
    return z


def _triangulate_poly(poly):
    """Counter-clockwise 2D triangles [(p0, p1, p2), ...] covering `poly` without Steiner points."""
    tris = []
    for tri in shapely.get_parts(shapely.constrained_delaunay_triangles(poly)):
        if tri.geom_type != 'Polygon' or tri.area < 1e-7:
            continue
        c = list(shapely.orient_polygons(tri).exterior.coords)[:3]
        if len(c) == 3:
            tris.append(((c[0][0], c[0][1]), (c[1][0], c[1][1]), (c[2][0], c[2][1])))
    return tris


def _emit_vertical_quad(verts, tris, kinds, p0, p1, z0_lo, z1_lo, z0_hi, z1_hi, kind, flip=False):
    """Emit a vertical quad (2 CCW triangles) along (p0 -> p1) from lo to hi.
    When `flip=False`, the quad faces to the RIGHT of (p0 -> p1) in LV95 (e, n)."""
    base = len(verts)
    verts.extend([
        (p0[0], p0[1], z0_lo),
        (p1[0], p1[1], z1_lo),
        (p1[0], p1[1], z1_hi),
        (p0[0], p0[1], z0_hi),
    ])
    if not flip:
        tris.append((base, base + 1, base + 2))
        tris.append((base, base + 2, base + 3))
    else:
        tris.append((base, base + 2, base + 1))
        tris.append((base, base + 3, base + 2))
    kinds.extend([kind, kind])


def _emit_seam_skirt(verts, tris, kinds, p0, p1, z_out0, z_out1, z_in0, z_in1, kind, kerb_down):
    """Emit vertical skirt quad(s) connecting outside TIN edge (p0 -> p1) at (z_out0, z_out1)
    to stair edge at (z_in0, z_in1). Outside lies to the RIGHT of (p0 -> p1), stair to the LEFT."""
    d0 = z_in0 - z_out0
    d1 = z_in1 - z_out1
    if max(abs(d0), abs(d1)) < 0.005:
        return

    def emit_span(q0, q1, zo0, zo1, zi0, zi1):
        mid_diff = 0.5 * ((zi0 - zo0) + (zi1 - zo1))
        lo0 = min(zo0, zi0) - kerb_down
        lo1 = min(zo1, zi1) - kerb_down
        hi0 = max(zo0, zi0)
        hi1 = max(zo1, zi1)
        if max(hi0 - lo0, hi1 - lo1) < 0.005:
            return
        _emit_vertical_quad(verts, tris, kinds, q0, q1, lo0, lo1, hi0, hi1, kind, flip=(mid_diff < 0))

    if d0 * d1 < -1e-6:
        t = d0 / (d0 - d1)
        pm = (p0[0] + t * (p1[0] - p0[0]), p0[1] + t * (p1[1] - p0[1]))
        zm = z_out0 + t * (z_out1 - z_out0)
        emit_span(p0, pm, z_out0, zm, z_in0, zm)
        emit_span(pm, p1, zm, z_out1, zm, z_in1)
    else:
        emit_span(p0, p1, z_out0, z_out1, z_in0, z_in1)


def _on_box_edge(p0, p1, box, tol=0.0005):
    return (
        (abs(p0[0] - box[0]) < tol and abs(p1[0] - box[0]) < tol)
        or (abs(p0[0] - box[2]) < tol and abs(p1[0] - box[2]) < tol)
        or (abs(p0[1] - box[1]) < tol and abs(p1[1] - box[1]) < tol)
        or (abs(p0[1] - box[3]) < tol and abs(p1[1] - box[3]) < tol)
    )


def _cheek_profile(cheek, treads, heights):
    """Follow the tread centres along the cheek, including beyond the last centre.
    Averaging nearby heights flattens the ends and raises the lip at the foot."""
    corners = np.array(cheek.minimum_rotated_rectangle.exterior.coords)
    edges = np.diff(corners, axis=0)
    axis = max(edges, key=np.linalg.norm)
    axis /= np.linalg.norm(axis)
    origin = corners[0]
    samples = []
    boundary = cheek.boundary
    for tread, z in zip(treads, heights):
        edge = boundary.intersection(tread.boundary)
        if edge.length >= MIN_EDGE_LEN:
            samples.append(((np.array(edge.centroid.coords[0]) - origin) @ axis, z))
    if len(samples) == 1:
        return origin, axis, [0.], [samples[0][1] + CHEEK_RAISE]
    if not samples:
        nearest = min(range(len(treads)), key=lambda i: treads[i].distance(cheek))
        return origin, axis, [0.], [heights[nearest] + CHEEK_RAISE]
    samples.sort()
    x, h = np.array(samples).T
    # Keep landings, extrapolating only the end slopes by at most one metre.
    dx = np.diff(x)
    slopes = np.clip(np.diff(h) / np.maximum(dx, 0.05), -1., 1.)
    return (origin, axis, np.r_[x[0] - 1, x, x[-1] + 1],
            np.r_[h[0] - np.median(slopes[:3]), h, h[-1] + np.median(slopes[-3:])] + CHEEK_RAISE)


def _partition(domain, cells):
    """Node all tread edges against the actual hole in the TIN. Assign even the
    slivers between snapped survey edges and terrain edges to a neighbouring cell."""
    tree = shapely.STRtree(cells)
    net = shapely.union_all([domain.boundary, *shapely.boundary(cells)], grid_size=0.001)
    shapely.prepare(domain)
    for part in polygonize(net):
        point = part.representative_point()
        if domain.contains(point):
            yield part, tree.nearest(point)


def build_stairs_mesh(specs, tin, box, kinds_map, kerb_down=0.05):
    """Build 3D stepped mesh for all active stairs in `specs` over `tin`."""
    square = shapely.box(*box)

    def surface_fn(xy):
        xy = np.asarray(xy, float).reshape(-1, 2)
        on_walk = shapely.contains_xy(tin.walk_area, xy[:, 0], xy[:, 1])
        z = tin.ground_heights(xy)
        if on_walk.any():
            z = z.copy()
            z[on_walk] = tin.footway(xy[on_walk])
        if tin.platforms:   # whose stairs the scan often doesn't see
            z = tin.platforms.down(tin.platforms.stairs, xy, z)
        return z

    # 1. Solve every stair WHOLE (over reach) before clipping to box
    solved = []
    for spec in join_surveyed(specs, surface_fn):
        if not spec['poly'].intersects(square):
            continue
        treads, cheeks = decompose_stair(spec, surface_fn)
        if not treads:
            continue
        z = solve_step_heights(treads, surface_fn)
        if z is None:
            continue
        solved.append((spec['poly'], treads, cheeks, z))

    nt_tin = len(tin.triangles)
    replaced = np.zeros(nt_tin, bool)
    if not solved:
        return replaced, np.zeros((0, 3), float), np.zeros((0, 3), np.int64), np.zeros(0, np.uint8)

    # 2. Mark TIN triangles inside active 3D stairs as replaced (centroid inside, or majority area
    # overlap if the TIN had to give up on a tiny <5 cm breakline segment).
    tri_xy = tin.points[tin.triangles]
    centres = tri_xy.mean(1)
    stair_union = shapely.union_all([poly for poly, *_ in solved])
    shapely.prepare(stair_union)
    replaced = shapely.contains_xy(stair_union, centres[:, 0], centres[:, 1])
    # Also catch any straddling grass/ground triangle whose overlap with a stair exceeds half its area
    near_boxes = [p.bounds for p, *_ in solved]
    near_mask = np.zeros(nt_tin, bool)
    for b in near_boxes:
        near_mask |= ((centres[:, 0] >= b[0] - 4.0) & (centres[:, 0] <= b[2] + 4.0)
                      & (centres[:, 1] >= b[1] - 4.0) & (centres[:, 1] <= b[3] + 4.0))
    for ti in np.flatnonzero(near_mask & ~replaced):
        tp = shapely.Polygon(tri_xy[ti])
        if tp.area > 1e-6 and shapely.intersects(stair_union, tp):
            if tp.intersection(stair_union).area > 0.5 * tp.area:
                replaced[ti] = True

    if not replaced.any():
        return replaced, np.zeros((0, 3), float), np.zeros((0, 3), np.int64), np.zeros(0, np.uint8)

    # Find kept edges bordering the hole and the heights at their ends.
    rep = tin.triangles[replaced]
    domain = shapely.coverage_union_all(shapely.polygons(tin.points[rep]))
    adjacent = ~replaced & (np.isin(tin.triangles, np.unique(rep)).sum(axis=1) >= 2)
    edges = {tuple(sorted((u, v))) for a, b, c in rep for u, v in ((a, b), (b, c), (c, a))}
    seam_edges = []
    for i in np.flatnonzero(adjacent):
        for k, l in ((0, 1), (1, 2), (2, 0)):
            u, v = tin.triangles[i][[k, l]]
            if tuple(sorted((u, v))) in edges:
                seam_edges.append((tin.points[u], tin.points[v], *tin.heights[i][[k, l]]))

    seam_lines = [shapely.LineString([e[0], e[1]]) for e in seam_edges]
    seam_tree = shapely.STRtree(seam_lines) if seam_lines else None

    def outside_height_on_seam(p0, p1):
        """Return (zo0, zo1) linearly interpolated from the matching kept TIN seam edge, or None."""
        if seam_tree is None:
            return None
        mx, my = (p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5
        mid = shapely.Point(mx, my)
        best_i = seam_tree.nearest(mid)
        if seam_lines[best_i].distance(mid) > 3 * SNAP:
            return None
        s0, s1, zs0, zs1 = seam_edges[best_i]
        dx, dy = s1[0] - s0[0], s1[1] - s0[1]
        L2 = dx * dx + dy * dy
        if L2 < 1e-10:
            return zs0, zs1
        t0 = max(0.0, min(1.0, ((p0[0] - s0[0]) * dx + (p0[1] - s0[1]) * dy) / L2))
        t1 = max(0.0, min(1.0, ((p1[0] - s0[0]) * dx + (p1[1] - s0[1]) * dy) / L2))
        return zs0 + t0 * (zs1 - zs0), zs0 + t1 * (zs1 - zs0)

    verts, tris, kinds = [], [], []
    K_TREAD = kinds_map['Treppe']
    K_RISER = kinds_map['Stufenkante']
    K_CHEEK = kinds_map['Randstein']

    cells, levels = [], []
    for _, treads, cheeks, z in solved:
        cells.extend(treads)
        levels.extend(z)
        if cheeks:
            cells.extend(cheeks)
            levels.extend(_cheek_profile(ch, treads, z) for ch in cheeks)

    # Pair the oriented edges of the actual top triangles. Internal diagonals
    # cancel, different heights need a riser, and unpaired edges meet the TIN.
    pending = {}
    vertices = {}
    for part, owner in _partition(domain, cells):
        level = levels[owner]
        cheek = isinstance(level, tuple)
        for tri in _triangulate_poly(part):
            if cheek:
                origin, axis, x, h = level
                zs = np.interp((np.array(tri) - origin) @ axis, x, h)
            else:
                zs = [level] * 3
            ids = []
            for xy, height in zip(tri, zs):
                point = (*xy, height)
                if point not in vertices:
                    vertices[point] = len(verts)
                    verts.append(point)
                ids.append(vertices[point])
            tris.append(tuple(ids))
            kinds.append(K_CHEEK if cheek else K_TREAD)
            for i, j in ((0, 1), (1, 2), (2, 0)):
                a, b = tri[i], tri[j]
                other = pending.pop((b, a), None)
                if other is None:
                    pending[a, b] = zs[i], zs[j], cheek
                else:
                    zb, za, side = other
                    kind = K_CHEEK if cheek or side else K_RISER
                    _emit_seam_skirt(verts, tris, kinds, a, b, za, zb, zs[i], zs[j], kind, 0)

    for (a, b), (za, zb, _) in pending.items():
        if _on_box_edge(a, b, box):
            continue
        outside = outside_height_on_seam(a, b)
        if outside is None:
            outside = surface_fn([a, b])
        _emit_seam_skirt(verts, tris, kinds, a, b, *outside, za, zb, K_CHEEK, kerb_down)

    if not tris:
        return np.zeros(nt_tin, bool), np.zeros((0, 3), float), np.zeros((0, 3), np.int64), np.zeros(0, np.uint8)

    return (
        replaced,
        np.asarray(verts, float),
        np.asarray(tris, np.int64),
        np.asarray(kinds, np.uint8),
    )
