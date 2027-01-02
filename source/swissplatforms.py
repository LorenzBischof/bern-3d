"""The railway platforms that stand over their tracks, into tiles/platforms.json, for source/swissground.py to raise out of the ground.

    nix develop -c python3 source/swissplatforms.py

The outlines are the cadastral survey's (Bahnsteig), measured to some cm, and swissTLM3D's (Perron) where the survey has none.
OpenStreetMap's cover the same stations. The trams' stops in the street aren't among them: they are the survey's sidewalks, with a kerb.

A platform runs along its track, level across and the same step over the track from one end to the other: that is how people get into
the trains. Where the laser scan sees both, its step varies by some 5 cm. But it sees nothing under a roof or a road bridge,
stairs and ramps that go down in it are pits to it, and its cells of 1 m blur the edge. So the scan tells only the
step (where it is near the platform's usual one, OFF), which goes on evenly between such places, and the ramps, as even slopes; the height is that of the track
(tiles/made/rails.bin, smooth and going on under what hides it) and the step.
Left out are those without STEP: in tunnels, under a roof from end to end, or level with the ground. And the parts on a bridge's deck
(tiles/made/structures), which the ground goes on under.

It needs the ground, the structures and the rails of tiles/made/: docs/updating-data.md, "Railway platforms".

A row for each: its `source`, its `outline` ([ring, ...] in LV95 m, the outer one first), how far it is over the track's bed (`step`, m), its
`edges` along the tracks (lines of east, north and the surface's height), the `stairs` and `ramps` in it that go down to an
underpass (`outline`, the middle of the `top` and the `foot`, how far `down`, m), and the white
line along the tracks' side (`lines`, outlines): LINE_IN from the edge and LINE_WIDE, as SWISSIMAGE has it at the five
stations looked at."""
import json, math, struct, sys

import numpy as np
import shapely
from scipy.ndimage import gaussian_filter1d
from scipy.spatial import cKDTree

import osm
from city_ground import Ground
from ground_tin import areas_only
from platforms import FILE, OFF, Heights, cells_in
from polyline import straight
from scan import scan_ground
from survey import SOURCE as SURVEY, objects
from swissdata import MADE, municipality, write_index, write_rows
from swissground import STEPS as STAIRS
from swissstairs import RELEASE, fetch
from transit import Decks
from under_bridges import BRIDGE, TUNNEL

LAYER = 'TLM_BAUTEN/swissTLM3D_TLM_VERKEHRSBAUTE_PLY.shp'
SOURCES = {
    'Cadastral survey (platforms)': SURVEY,
    f'swissTLM3D {RELEASE}, Bauten (Perrons)': {
        'url': 'https://www.swisstopo.admin.ch/en/landscape-model-swisstlm3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'OpenStreetMap (the tracks)': {'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    'swissSURFACE3D (the tracks\' heights, and how far the platforms are over them)': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'}}
TRACK = 2.6          # m from the platform's edge to the middle of its track, at most
SIDE = 10.0          # m of edge along a track that a platform has at least
STEP = 0.2, 1.4      # m over the track's bed
CORE = 1.0           # m from the edge: from here on the scan's cells are the platform's alone
ROUND = 4.0          # m round a place at the edge whose middle height in the scan is taken, past stairs and benches
SMOOTH = 5.0         # m along the edge, the Gaussian's that the step is smoothed with
FEW = 0.1            # of an edge, whose step the scan must tell at least
COVER = 2.0          # m over a track from which on the ground is something over it, and not its bed
SHORT = 2.0          # m of a track that is hidden or not
CROSSING = 60.0      # m of a track under a bridge, at most
WIDE = 15.0          # m that a platform is, at most
FINE = 0.01          # m that an edge's line may be off
SHARED = 0.3         # of a platform's area that another source has already: it is the same one
BESIDE = 0.5         # m from a platform to stairs that start on it, at most
IN_LINE = 1.5        # times the flights' own area that stairs in a line take up, at most
LANDING = 2.5        # m between two flights in a line, at most
FOOT = 1.5           # m from a stair's end to the underpass that it goes down to
AT_FOOT = 2.0        # m round that, where the scan tells how deep it is, if it sees it
NOSING = 0.8         # m that a step's edge is long, at least: shorter lines are the sides between them
TREAD = 0.2          # m between two steps' edges, at least
RISER = 0.16         # m: where it doesn't, from the surveyed steps; the median of those it sees
DEEP = 1.5, 7.0      # m
RAMP = 0.04, 0.16    # how steep one is
RAMP_LONG = 10.0     # m at least
RAMP_OFF = 0.2       # m that the scan is off its slope, in the median
DECK = 0.3, 1.5      # m from the deck that a platform stands on to its surface
DECK_CELLS = 20      # m2 of a platform on one, at least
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


def read_tracks(path=MADE / 'rails.bin'):
    """The pieces of the tracks on ballast (swissrails.py), n x 2 ends x (east, north, height of the bed's top), and which are seen: not in
    a tunnel or under a ground that is made over them (COVER), as in a station below a square."""
    data = path.read_bytes()
    length, = struct.unpack_from('<I', data, 8)
    head, at = json.loads(data[12:12 + length]), 12 + length
    lines, points = head['lines'], head['points']
    first = np.frombuffer(data, '<u4', lines + 1, at)
    ranks = np.frombuffer(data, np.uint8, 2 * lines, at + 4 * (lines + 1))[1::2]
    at += 4 * (lines + 1) + 2 * lines + (-2 * lines & 3)
    xyz = np.frombuffer(data, '<i4', 3 * points, at).reshape(-1, 3) / 100 + [*head['origin'], 0]
    seen = np.frombuffer(data, np.uint8, points, at + 12 * points) > 0
    piece = np.repeat(ranks < 2, np.diff(first))
    piece[first[1:] - 1] = False
    k = np.flatnonzero(piece)
    # in short ones, as a straight track's are longer than what hides it
    parts = np.ceil(np.linalg.norm(xyz[k + 1] - xyz[k], axis=1) / SHORT).astype(int).clip(1)
    k, at = np.repeat(k, parts), np.concatenate([np.arange(n) for n in parts])[:, None]
    parts, way = np.repeat(parts, parts)[:, None], xyz[k + 1] - xyz[k]
    pieces = np.stack([xyz[k] + way * at / parts, xyz[k] + way * (at + 1) / parts], 1)
    middles = pieces.mean(1)
    under = Ground(MADE / 'ground').heights(middles[:, :2]) > middles[:, 2] + COVER
    # but not where it comes out again soon: that is a road's bridge that the scan takes for ground
    lengths, line = np.linalg.norm(pieces[:, 1] - pieces[:, 0], axis=1), np.searchsorted(first, k, 'right')
    for track in np.split(np.arange(len(k)), np.flatnonzero(np.diff(line)) + 1):
        for run in np.split(track, np.flatnonzero(np.diff(under[track])) + 1)[1:-1]:
            if lengths[run].sum() < CROSSING:
                under[run] = False
    return pieces, seen[k] & ~under


def beside(area, tracks, tree):
    """The parts of a platform's edge that lie along one of the `tracks` (read_tracks(); `tree`: of their pieces): lines of (east, north, the
    track's height there), and apart from them the places at the edge whose track is hidden."""
    tracks, shown = tracks
    edges, hidden, near = [], [np.zeros((0, 2))], lambda at: tree.query(shapely.Point(at), 'dwithin', TRACK)
    for ring in shapely.get_rings(shapely.get_parts(shapely.segmentize(area, 1.0))):
        c = shapely.get_coordinates(ring)
        c = c[:-1]
        ways, height = np.roll(c, -1, 0) - c, np.full(len(c), np.nan)   # of the piece from each corner on
        for i, (at, way) in enumerate(zip(c + ways / 2, ways)):
            k = near(at)
            along = tracks[k, 1] - tracks[k, 0]
            k = k[abs(along[:, :2] @ way) > 0.9 * np.hypot(*along[:, :2].T) * np.hypot(*way)]
            found, along = tracks[k], tracks[k, 1] - tracks[k, 0]
            if len(k):
                t = np.clip(((at - found[:, 0, :2]) * along[:, :2]).sum(1) / (along[:, :2] ** 2).sum(1), 0, 1)[:, None]
                foot = found[:, 0] + t * along
                nearest = np.hypot(*(foot[:, :2] - at).T).argmin()
                if shown[k[nearest]]:
                    height[i] = foot[nearest, 2]
                else:
                    hidden.append(at[None])
        known = np.isfinite(height)
        if not known.any():
            continue
        turn = 0 if known.all() else int(np.flatnonzero(~known)[0])
        c, ways, height, known = (np.roll(v, -turn, 0) for v in (c, ways, height, known))
        for run in np.split(np.arange(len(c)), np.flatnonzero(np.diff(known)) + 1):
            if known[run[0]]:
                corners = np.vstack([c[run], c[run[-1]] + ways[run[-1]]])
                middles = height[run]
                edges.append(np.column_stack([corners, np.concatenate([middles[:1], (middles[1:] + middles[:-1]) / 2, middles[-1:]])]))
    return edges, np.concatenate(hidden)


def open_part(area, edges, hidden):
    """A platform without what lies along the `hidden` parts of its edge: under a station, whose ground is its roof's."""
    if not edges:
        return area
    cells = cells_in(shapely.buffer(area, 1))
    cells = cells[cKDTree(hidden).query(cells)[0] < cKDTree(np.concatenate(edges)[:, :2]).query(cells)[0]]
    # one whose other track is seen stays whole
    across = shapely.buffer(shapely.MultiLineString([edge[:, :2] for edge in edges]), WIDE, cap_style='flat')
    return without(area, cells[~shapely.contains_xy(across, *cells.T)])


def without(area, cells):
    """A platform without the scan's `cells`, and what is narrow then."""
    if not len(cells):
        return area
    left = shapely.buffer(shapely.simplify(shapely.difference(area, squares(cells)), 0.7), -0.7)
    return areas_only(shapely.intersection(area, shapely.buffer(left, 0.8, join_style='mitre')))


def squares(cells):
    """The area of the scan's cells."""
    return shapely.union_all(shapely.box(*(cells - 0.5).T, *(cells + 0.5).T))


def groups(cells):
    """Which of the cells are in each group of those that touch."""
    if not len(cells):
        return
    for group in shapely.get_parts(shapely.buffer(squares(cells), 0.1)):
        yield np.flatnonzero(shapely.contains_xy(group, *cells.T))


def off_decks(area, heights, decks):
    """A platform without what stands on a bridge, whose deck is then the tracks' bed: raised out of the ground it would fill the bridge.
    Where the deck is as high as the platform, the ground goes on over an underpass."""
    cells = cells_in(area)
    over = np.array([z - decks.height(*cell, z, DECK[1]) for cell, z in zip(cells, heights(cells))])
    cells, over = cells[np.isfinite(over)], over[np.isfinite(over)]
    on = np.zeros(len(cells), bool)
    for group in groups(cells):
        if len(group) >= DECK_CELLS and np.median(over[group]) > DECK[0]:
            e, n = cells[group].mean(0)
            print(f'  {len(group)} m2 at {e:.0f} {n:.0f} on a bridge, left out', file=sys.stderr)
            on[group] = True
    return without(area, cells[on])


def ramps(area, heights, ground):
    """The ramps in a platform that go down to an underpass, as the scan sees them (`area`: without its stairs), as rows of tiles/platforms.json."""
    cells = cells_in(area)
    deep = heights(cells) - ground(cells)
    cells, deep = cells[deep > OFF], deep[deep > OFF]
    for group in groups(cells):
        at, down = cells[group], deep[group]
        if down.max() < DEEP[0]:
            continue
        middle = at.mean(0)
        way = np.linalg.svd(at - middle, full_matrices=False)[2][0]
        side = np.array([-way[1], way[0]])
        along, across = (at - middle) @ way, (at - middle) @ side
        metre = np.floor(along)
        metres = np.unique(metre)
        floor = np.array([np.percentile(down[metre == m], 80) for m in metres])   # past the cells that the sides blur
        slope = (floor > 0.1 * floor.max()) & (floor < 0.9 * floor.max())
        place = f'{middle[0]:.0f} {middle[1]:.0f}: {np.ptp(along):.0f} m long, {floor.max():.2f} m down'
        if np.ptp(along) < RAMP_LONG or slope.sum() < RAMP_LONG / 2:
            if len(at) > RAMP_LONG:
                print(f'  pit at {place}, no ramp: too short', file=sys.stderr)
            continue
        steep, start = np.polyfit(metres[slope] + 0.5, floor[slope], 1)
        off = np.median(abs(steep * (metres[slope] + 0.5) + start - floor[slope]))
        if not RAMP[0] < abs(steep) < RAMP[1] or off > RAMP_OFF:
            print(f'  pit at {place}, no ramp: {100 * abs(steep):.0f} %, {off:.2f} m off', file=sys.stderr)
            continue
        print(f'  ramp at {place}, {100 * abs(steep):.0f} %, {off:.2f} m off', file=sys.stderr)
        down_to = np.sort(floor)[-3]
        top, foot = -start / steep, (down_to - start) / steep
        last = along.max() + 0.5 if steep > 0 else along.min() - 0.5   # level from the foot on
        inner = across[down > 0.8 * np.clip(steep * along + start, OFF, down_to)]
        left, right = np.percentile(inner, [5, 95]) + (-0.5, 0.5)
        half = (left + right) / 2
        corners = middle + np.array([(top, left), (last, left), (last, right), (top, right), (top, half), (foot, half)]) @ [way, side]
        outline = max(shapely.get_parts(areas_only(shapely.intersection(shapely.Polygon(corners[:4]), area))), key=shapely.area)
        yield way_down(outline, *corners[4:], down_to)


def way_down(outline, top, foot, down):
    return {'outline': np.round(shapely.get_coordinates(shapely.get_exterior_ring(outline)), 2).tolist(), 'top': np.round(top, 2).tolist(), 'foot': np.round(foot, 2).tolist(),
            'down': round(float(down), 2)}


def steps(area, edges, ground):
    """How far the scan has the platform over the track along each of its edges, NaN where it tells nothing."""
    cells = cells_in(area)
    if not len(cells):
        return [np.full(len(edge), np.nan) for edge in edges]
    deep, tree = shapely.distance(shapely.boundary(area), shapely.points(cells)), cKDTree(cells)
    # a narrow platform's or a narrow end's deepest cells, where none is as deep as CORE
    heights = np.where(deep >= np.minimum(CORE, 0.8 * np.array([deep[k].max() for k in tree.query_ball_point(cells, ROUND)])), ground(cells), np.nan)
    middle = lambda v: np.median(v) if len(v) else np.nan
    return [np.array([middle(h[np.isfinite(h)]) for k in tree.query_ball_point(edge[:, :2], ROUND) for h in [heights[k]]]) - edge[:, 2] for edge in edges]


def raised(edges, over):
    """The platform's usual step, and its `edges` at its own height: the track's with the step beside it (steps()), or None
    where the scan tells too little of it, or has most of it at another height (but in a pit)."""
    every = np.concatenate(over) if over else np.zeros(0)
    likely = every[(every > STEP[0]) & (every < STEP[1])]
    if len(likely) < max(3, FEW * len(every)) or len(likely) < np.isfinite(every).sum() / 2 and np.nanmedian(every) > -OFF:
        return None
    usual, lines = np.median(likely), []
    for edge, step in zip(edges, over):
        along = np.r_[0, np.cumsum(np.hypot(*np.diff(edge[:, :2], axis=0).T))]
        good = np.abs(step - usual) < OFF
        at = np.arange(0, along[-1] + 0.5, 0.5)
        even = gaussian_filter1d(np.interp(at, along[good], step[good]), SMOOTH / 0.5, mode='nearest') if good.any() else np.full(len(at), usual)
        lines.append(straight(np.column_stack([edge[:, :2], edge[:, 2] + np.interp(along, at, even)]), FINE))
    return float(usual), lines


def line(area, side):
    """The white line along the tracks."""
    band = shapely.buffer(side, LINE_IN + LINE_WIDE, cap_style='flat') - shapely.buffer(side, LINE_IN, cap_style='flat')
    band = shapely.intersection(band, shapely.buffer(area, -LINE_IN + 0.05))
    return [p for p in shapely.get_parts(shapely.simplify(band, 0.02)) if p.geom_type == 'Polygon' and p.area > 1]


def stairwells(area, heights, stairs, nosings, tunnels, bridges, ground):
    """The stairs (areas) in a platform or beside it that go down from it to one of the `tunnels`, as rows of tiles/platforms.json: one for
    those in a line, with their landings. Not those beside it that the scan sees, which the ground has. The others on it go up to a bridge, and the
    platform goes on under them."""
    def hidden(stair):
        cells = cells_in(stair)
        return not len(cells) or np.isfinite(ground(cells)).mean() < 0.5
    mine = [stair for stair in stairs if stair.intersection(area).area > 0.5 * stair.area or stair.distance(area) < BESIDE and hidden(stair)]
    rows = []
    for group in shapely.get_parts(shapely.union_all([shapely.buffer(stair, LANDING / 2) for stair in mine])):
        flights = [stair for stair in mine if stair.intersects(group)]
        well = shapely.convex_hull(shapely.union_all(flights)) if len(flights) > 1 else flights[0]
        if well.area > IN_LINE * sum(flight.area for flight in flights):
            print(f'  stairs at {well.centroid.x:.0f} {well.centroid.y:.0f}: not in a line, left out', file=sys.stderr)
            continue
        corners = shapely.get_coordinates(shapely.minimum_rotated_rectangle(well))[:4]
        edges = [shapely.get_coordinates(line) for line in nosings if line.length > NOSING and shapely.buffer(well, 0.05).contains(line)]
        # its first side along the steps
        across = [sum(abs((edge[-1] - edge[0]) @ side) for edge in edges) / math.hypot(*side) for side in np.diff(corners[:3], axis=0)]
        if across[1] > across[0]:
            corners = np.roll(corners, -1, 0)
        sides = corners.reshape(2, 2, 2)
        ends, off = sides.mean(1), shapely.distance(shapely.linestrings(sides), tunnels)
        if not off.min() <= FOOT or well.distance(bridges) <= FOOT:   # NaN where there are none
            continue
        # how deep the scan has it at each end
        cells = cells_in(well)
        deep = heights(cells) - ground(cells) if len(cells) else np.zeros(0)
        cells, deep = cells[np.isfinite(deep)], deep[np.isfinite(deep)]
        measured = [float(np.percentile(here, 90)) if len(here) >= 3 else 0 for end in ends for here in [deep[np.hypot(*(cells - end).T) < AT_FOOT]]]
        foot = int(np.argmax(measured)) if max(measured) > DEEP[0] else int(np.argmin(off))
        measured, foot, top = measured[foot], ends[foot], ends[1 - foot]
        way = (foot - top) / math.dist(foot, top)
        along = np.sort([(edge.mean(0) - top) @ way for edge in edges])
        guess = (1 + (np.diff(along) > TREAD).sum()) * RISER if len(along) else 0
        down = measured if DEEP[0] < measured < DEEP[1] else guess
        print(f'  stairs at {top[0]:.0f} {top[1]:.0f}: {measured:.2f} m down by the scan, {guess:.2f} m by {len(along)} edges', file=sys.stderr)
        if down > DEEP[0]:
            rows.append(way_down(well, top, foot, down))
    return rows


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    corners = np.array(municipality(351)) * 1000
    box = (*corners.min(0).tolist(), *(corners.max(0) + 1000).tolist())
    city = shapely.union_all(shapely.box(*corners.T, *(corners + 1000).T))
    tracks = read_tracks()
    tree = shapely.STRtree(shapely.linestrings(tracks[0][:, :, :2]))

    outlines = [('survey', shapely.Polygon(rings[0], rings[1:])) for kind, rings in objects(box, 'SOSF') if kind == 'Bahnsteig']
    surveyed = shapely.union_all(shapely.make_valid([area for _, area in outlines]))
    for f in fetch(LAYER, box):
        g = f['geometry']
        for part in [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']:
            area = shapely.force_2d(shapely.make_valid(shapely.Polygon(part[0], part[1:])))
            if area.intersection(surveyed).area < SHARED * area.area:
                outlines.append(('swissTLM3D', area - surveyed))
    def nearby(areas):
        tree = shapely.STRtree(areas)
        return lambda area: [areas[k] for k in tree.query(shapely.buffer(area, 10), 'intersects')]
    kinds = {STAIRS: [], TUNNEL: [], BRIDGE: []}
    for kind, rings in objects(box, 'SOSF'):
        if kind in kinds and len(rings[0]) >= 4:
            kinds[kind].append(shapely.make_valid(shapely.Polygon(rings[0], rings[1:])))
    stairs, tunnels, bridges = map(nearby, kinds.values())
    nosings = nearby([shapely.LineString(part) for kind, parts in objects(box, 'SOLI') if kind == STAIRS for part in parts if len(part) > 1])

    def coordinates(area):
        return [[[round(x, 2), round(y, 2)] for x, y in ring.coords] for ring in (area.exterior, *area.interiors)]
    ground, decks, rows = Bare(), Decks(MADE / 'structures'), []
    for source, area in outlines:
        area = areas_only(shapely.make_valid(area))
        if not area.intersects(city):
            continue
        edges, hidden = beside(area, tracks, tree)
        area = open_part(area, edges, hidden)
        if area.is_empty:
            continue
        side = shapely.MultiLineString([edge[:, :2] for edge in edges])
        found = raised(edges, steps(area, edges, ground)) if side.length > SIDE else None
        e, n = area.centroid.coords[0]
        print(f'{source} {e:.0f} {n:.0f}: {area.area:.0f} m2, {side.length:.0f} m at a track, '
              f'{"left out" if found is None else f"{found[0]:.2f} m over it"}', file=sys.stderr)
        if not found:
            continue
        step, edges = found
        heights = Heights(edges)
        for part in shapely.get_parts(off_decks(area, heights, decks)):
            if part.area > 20:
                down = stairwells(part, heights, stairs(part), nosings(part), shapely.union_all(tunnels(part)), shapely.union_all(bridges(part)), ground)
                rows.append({'source': source, 'step': round(step, 2), 'outline': coordinates(part), 'edges': [np.round(edge, 2).tolist() for edge in edges],
                             'lines': [coordinates(paint) for paint in line(part, side)], 'stairs': down,
                             'ramps': list(ramps(shapely.difference(part, shapely.union_all([shapely.Polygon(way['outline']) for way in down])), heights, ground))})
    write_rows(FILE, rows)
    print(f'{len(rows)} platforms of {len(outlines)}', file=sys.stderr)
    write_index('platforms', {}, {'sources': SOURCES, 'file': FILE.name, 'about': 'railway platforms: source/swissplatforms.py says what a row has'}, replace=True)


if __name__ == '__main__':
    main()
