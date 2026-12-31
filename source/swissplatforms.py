"""The railway platforms that stand over their tracks, into tiles/platforms.json, for source/swissground.py to raise out of the ground.

    nix develop -c python3 source/swissplatforms.py

The outlines are the cadastral survey's (Bahnsteig), measured to some cm, and swissTLM3D's (Perron) where the survey has none.
OpenStreetMap's cover the same stations. The trams' stops aren't among them: they are the survey's sidewalks, with a kerb.

The laser scan has a platform's height right but its edge blurred, as its cells are 1 m wide: a bank from the track up to the
platform. So a platform is raised (platforms.py) where it is STEP over what lies beside it at the track. The others are in tunnels, under a
station's roof the scan can't see through, or level with the ground. Some are so only in part, over an underpass or under a roof:
there the outline is cut (level_part), and the ground stays as it is.

A row for each: its `source`, its `outline` ([ring, ...] in LV95 m, the outer one first), how far it is over the track's bed (`step`, m), and the white
line along the tracks' side (`lines`, outlines): LINE_IN from the edge and LINE_WIDE, as SWISSIMAGE has it at the five
stations looked at."""
import math, sys

import numpy as np
import shapely

import osm
from platforms import FILE, Heights, cells_in
from scan import scan_ground
from streetfurniture import read_osm
from survey import SOURCE as SURVEY, objects
from swissdata import alti_items, municipality, write_index, write_rows
from swissground import ground_of, land_cover
from swissstairs import RELEASE, fetch

LAYER = 'TLM_BAUTEN/swissTLM3D_TLM_VERKEHRSBAUTE_PLY.shp'
SOURCES = {
    'Cadastral survey (platforms)': SURVEY,
    f'swissTLM3D {RELEASE}, Bauten (Perrons)': {
        'url': 'https://www.swisstopo.admin.ch/en/landscape-model-swisstlm3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'OpenStreetMap (at which side the tracks are)': {'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    'swissSURFACE3D (which are over the tracks)': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'}}
TRACK = 2.6          # m from the platform's edge to the middle of its track, at most
SIDE = 10.0          # m of edge along a track that a platform has at least
STEP = 0.2, 1.4      # m over the track's bed
OFF = 1.0            # m from the platform's even slope: what is further off isn't its surface
MARGIN = 50          # m round a platform that its ground is made with
BED = 1.5            # m from the edge to where the bed's height is taken
SHARED = 0.3         # of a platform's area that another source has already: it is the same one
LINE_IN, LINE_WIDE = 1.2, 0.3   # m


class Bare:
    """The scan's ground, its sheets as they are asked for."""

    def __init__(self):
        self.sheets = {}

    def __call__(self, points):
        out = np.full(len(points), np.nan)
        square = np.floor(points / 1000).astype(int)
        for key in {tuple(k) for k in square.tolist()}:
            if key not in self.sheets:
                self.sheets[key] = scan_ground(key)[1]
            pick = (square == key).all(1)
            i, j = np.floor(points[pick] - np.array(key) * 1000).astype(int).T
            out[pick] = self.sheets[key][j, i]
        return out


def beside(area, tracks):
    """The parts of a platform's edge that lie along a track."""
    edge = shapely.segmentize(shapely.boundary(area), 1.0)
    pieces = [shapely.LineString(pair) for line in shapely.get_parts(edge) for c in [shapely.get_coordinates(line)] for pair in zip(c, c[1:])]
    out = []
    for piece in pieces:
        p, q = shapely.get_coordinates(piece)
        ends = shapely.get_coordinates(tracks.geometries[tracks.query(piece.centroid, 'dwithin', TRACK)]).reshape(-1, 2, 2)
        ways = ends[:, 1] - ends[:, 0]
        if (abs(ways @ (q - p)) > 0.9 * np.hypot(*ways.T) * np.hypot(*(q - p))).any():
            out.append(piece)
    return shapely.line_merge(shapely.union_all(out)) if out else shapely.LineString()


def level_part(area, ground):
    """A platform without the wide parts where the `ground`, as it is made, is far off the even slope of most of it."""
    heights = Heights.of(area, ground)
    if heights is None:
        return area
    # along its longer axis: the line through two of its places that the most others are near
    around = heights.cells - heights.cells.mean(0)
    along = around @ np.linalg.svd(around, full_matrices=False)[2][0]
    a, b = np.random.default_rng(0).integers(len(along), size=(2, 500))
    a, b = (k[abs(along[a] - along[b]) > np.ptp(along) / 10] for k in (a, b))
    slopes = (heights.heights[b] - heights.heights[a]) / (along[b] - along[a])
    off = abs(heights.heights - heights.heights[a, None] - slopes[:, None] * (along - along[a, None])) > OFF
    off = off[off.sum(1).argmin()]
    cells = cells_in(shapely.buffer(area, 1))
    cells = cells[off[heights.tree.query(cells)[1]]]
    cut = shapely.union_all(shapely.box(*(cells - 0.5).T, *(cells + 0.5).T))
    left = shapely.buffer(shapely.simplify(shapely.difference(area, cut), 0.7), -0.7)
    return shapely.intersection(area, shapely.buffer(left, 0.8, join_style='mitre')) if len(cells) else area


def step(area, side, ground):
    """How far a platform is over the bed of the track beside it, by the scan's ground, or None."""
    heights = Heights.of(area, ground)
    if heights is None:
        return None
    at = shapely.get_coordinates(shapely.line_interpolate_point(shapely.get_parts(side)[:, None], np.arange(0.5, side.length, 2)[None]))
    edge = shapely.boundary(area)
    found = []
    for p in np.unique(at, axis=0):
        way = shapely.get_coordinates(shapely.line_interpolate_point(edge, shapely.line_locate_point(edge, shapely.Point(p)) + np.array([-0.2, 0.2])))
        if len(way) < 2 or not (length := math.dist(*way)):
            continue
        across = np.array([way[1, 1] - way[0, 1], way[0, 0] - way[1, 0]]) / length
        out = p + across * BED
        if shapely.contains_xy(area, *(p + across * 0.1)):
            out = p - across * BED
        if not shapely.contains_xy(area, *out):
            found.append((p, out))
    if not found:
        return None
    inner, outer = np.array(found).transpose(1, 0, 2)
    over = heights(inner) - ground(outer)
    return float(np.nanmedian(over)) if np.isfinite(over).mean() > 0.3 else None


def line(area, side):
    """The white line along the tracks."""
    band = shapely.buffer(side, LINE_IN + LINE_WIDE, cap_style='flat') - shapely.buffer(side, LINE_IN, cap_style='flat')
    band = shapely.intersection(band, shapely.buffer(area, -LINE_IN + 0.05))
    return [p for p in shapely.get_parts(shapely.simplify(band, 0.02)) if p.geom_type == 'Polygon' and p.area > 1]


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    corners = np.array(municipality(351)) * 1000
    box = (*corners.min(0).tolist(), *(corners.max(0) + 1000).tolist())
    city = shapely.union_all(shapely.box(*corners.T, *(corners + 1000).T))
    nodes, ways = read_osm(osm.only('platforms', 'w/railway=rail,narrow_gauge,light_rail'))
    tracks = [shapely.LineString((a, b)) for tags, ids in ways if tags.get('tunnel', 'no') == 'no'
              for points in [[nodes[i][:2] for i in ids if i in nodes]] for a, b in zip(points, points[1:]) if a != b]
    tracks = shapely.STRtree(tracks)

    outlines = [('survey', shapely.Polygon(rings[0], rings[1:])) for kind, rings in objects(box, 'SOSF') if kind == 'Bahnsteig']
    surveyed = shapely.union_all(shapely.make_valid([area for _, area in outlines]))
    for f in fetch(LAYER, box):
        g = f['geometry']
        for part in [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']:
            area = shapely.force_2d(shapely.make_valid(shapely.Polygon(part[0], part[1:])))
            if area.intersection(surveyed).area < SHARED * area.area:
                outlines.append(('swissTLM3D', area - surveyed))
    ground, rows, items = Bare(), [], alti_items((box[0] - MARGIN, box[1] - MARGIN, box[2] + MARGIN, box[3] + MARGIN))
    for source, area in outlines:
        area = shapely.make_valid(area)
        if not area.intersects(city):
            continue
        reach = [int(v) for v in (*np.floor(area.bounds[:2]) - MARGIN, *np.ceil(area.bounds[2:]) + MARGIN)]
        area = level_part(area, ground_of(reach, land_cover(objects(reach, 'LCSF')), list(objects(reach, 'SOSF')), items, list(objects(reach, 'SOLI')))[0].at_many)
        if area.is_empty:
            continue
        side = beside(area, tracks)
        over = step(area, side, ground) if side.length > SIDE else None
        e, n = area.centroid.coords[0]
        raised = over is not None and STEP[0] <= over <= STEP[1]
        print(f'{source} {e:.0f} {n:.0f}: {area.area:.0f} m2, {side.length:.0f} m at a track, '
              f'{"no height" if over is None else f"{over:.2f} m over it"}{"" if raised else ", left out"}', file=sys.stderr)
        if raised:
            rings = lambda p: [[[round(x, 2), round(y, 2)] for x, y in r.coords] for r in (p.exterior, *p.interiors)]
            rows += [{'source': source, 'step': round(over, 2), 'outline': rings(p), 'lines': [rings(q) for q in line(p, side)]}
                     for p in shapely.get_parts(area) if p.geom_type == 'Polygon' and p.area > 20]
    write_rows(FILE, rows)
    print(f'{len(rows)} platforms of {len(outlines)}', file=sys.stderr)
    write_index('platforms', {}, {'sources': SOURCES, 'file': FILE.name, 'about': 'railway platforms: source/swissplatforms.py says what a row has'}, replace=True)


if __name__ == '__main__':
    main()
