"""The paint on the city's streets other than the zebra crossings, into tiles/markings/: one file for
each square of 1 km with the lines of the parking spaces, the lane lines (car, bike and bus), red
bike and bus surfaces, yield triangles (Wartelinien / Haifischzähne), stop lines, bike boxes
(Velosäcke) and bus stops' zigzags whose middle is in it (written by `write_square`), and its line
in tiles/index.json. swissground.py paints them onto the ground as covers of their own, as the
crossings, so build them first.

    nix develop -c python3 source/bernmarkings.py --bfs 351
    nix develop -c python3 source/bernmarkings.py 2600-1200 2601-1201

The same rules for every street in the city:

1. Parking spaces: the city of Bern's register of public parking spaces (Parkplätze öffentlich,
   map.bern.ch) has the outline of each marked area, approximate (most are `Lage: ungenau`). A 10 cm
   line round it (the usual, not measured): white, blue in the blue zone, yellow for spaces kept
   for some vehicles or people (signal ordinance SSV, art. 79). The register has no lines between
   the spaces of a row, and they are often not painted, so there are none. The outlines have small
   kinks where they were traced along the kerb; painted lines are straight, so every corner within
   30 cm of a straight line goes. No line runs along the kerb: a side within 50 cm of a sidewalk's
   or island's edge over most of its length is left out. Painted on the street and on other paved
   ground (car parks, squares: the survey's `uebrige_befestigte`).
2. Lanes: OpenStreetMap's lane count (`lanes`), bike lanes (`cycleway*=lane`; on a one-way road a
   plain `cycleway=lane` is on the right), bus lanes (`bus:lanes*`, `psv:lanes*`, `highway=busway`)
   and lane-change restrictions (`change:lanes*`), not in tunnels. Where: the survey's street edges,
   as an OpenStreetMap axis can be metres off: every metre along the road, the street across it
   from kerb to kerb (only the stretch the axis is on), 1.6 m for each bike lane and the rest
   shared by the motor lanes. A run of cross-sections ends where the width per lane is implausible
   or an edge turns away (a junction). Dividers between car lanes are white (solid where
   `change:lanes*` forbids crossing, else 3 m dashes with 6 m gaps, Bern normalie 2.10.2); dividers
   bordering a designated bus lane are yellow (solid unless `change:lanes*` allows crossing, SSV
   art. 74a para. 4 / normalie 2.10.5); a bike lane's border is yellow (3 m dashes with 3 m gaps).
   12 cm wide (an estimate). Where the aerial photo (SWISSIMAGE, 50 cm/px square sheets) shows red
   asphalt paint (RAL 3020, normalie 2.10.10) along a bike lane over at least 6 m, that stretch is
   painted red inside the lane, clear of the lines and crossings.
3. Never on a sidewalk or island: what reaches onto one is cut off.
4. Bus stops on the carriageway: a yellow zigzag along the kerb (signal ordinance SSV art. 79a para.
   3, marking 6.21), drawn as the city of Bern's normalie 2.10.21 (revised March 2019) has it: a 15
   cm line, its high corners 2.50 m out from the kerb, its low ones at the kerb, a bar from the kerb
   up to the high corner at either end, the field 2.50 m by its length, and one of five fields, 12 m
   long with diagonals of 3 m, 16 with 4, 20 with 5 (4 diagonals), 24 with 4 or 30 with 5 (6
   diagonals). There is no "BUS" written at a stop: Bern writes it in bus lanes only (normalie
   2.10.5), and the canton doesn't paint zigzags at carriageway stops on its roads at all (Handbuch
   Markierung, 2022), nor does the city at new stops of concrete slabs. So only where the aerial
   photo shows one: at each platform of the timetable (GTFS stops.txt, which has no mode; tram stops
   have no zigzag to find), along each edge of the street within 12 m (a sidewalk's or island's
   kerb, or where other ground meets the street), the field and place along it whose line the
   photo's yellow covers best, its middle within 25 m of the platform. Kept where the photo shows
   80% of the line or more (not deep shadow nor green leaves: a zigzag in a building's shadow or
   under a tree is left out), 60% or more of that is yellow and 30% of each diagonal (a field longer
   than the paint has bare ones), the same line moved along by one diagonal, its high corners where
   the low ones were, is not (a yellow surface fits both), the field between is mostly bare, 90% of
   the line or more is on the street and none of it on a crossing's stripes; of the fields that fit
   there, the longest. Placed by the survey's street edge, not the photo's, which can be some
   decimetres off. Not in a bay (the edge 8 m before and after the field over 1 m further out into
   the street).
5. Yield triangles (Wartelinien / "Haifischzähne", SSV art. 75 para. 3, signal 6.13, SN 640 850,
   Bern normalie 2.10.11): at OpenStreetMap's `highway=give_way` nodes and every entering arm of a
   roundabout (`junction=roundabout`, deduplicated against `give_way`). A row of filled white
   triangles (50 cm base, 60 cm height, 25 cm gap, pointing toward approaching traffic) across the
   approaching side of the carriageway (full width on a one-way approach, right share on a two-way
   road), aligned to the cross street or roundabout tangent when within 35° of square to the
   approach; on cycleways half-size yellow triangles (25 cm × 30 cm, 12.5 cm gap). On two-way
   carriageways 4 m or wider, paired with a 5 m solid white dividing line leading up to it.
6. Stop lines (Haltelinien, SSV art. 75 para. 1, signal 6.10, normalie 2.10.11): a 30 cm solid
   white bar across the approaching side of the carriageway at OpenStreetMap's `highway=stop` nodes
   and single-approach `highway=traffic_signals` nodes (not mid-block pedestrian crossings and not
   duplicated at bike boxes), paired with the same 5 m solid white divider on two-way roads ≥ 4 m.
7. Bike boxes (Velosäcke, OpenStreetMap `cycleway=asl`, normalie 2.10.10): a 4 m deep advance stop
   zone across the approaching lanes, bounded by a 20 cm yellow front bar, a 30 cm white car stop
   bar behind it, a 15 cm yellow inner border on two-way roads, and a red fill where the aerial
   photo shows red paint inside the box.

OpenStreetMap is read from osm.py's extract, as for swisscrossings.py; the streets and sidewalks are
the cadastral survey's, as for the ground. Downloads are kept in ~/.cache/bern-3d/downloads."""
import argparse, collections, hashlib, itertools, json, math, os, subprocess, sys, tempfile, zipfile
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import shapely
from scipy import ndimage
from shapely.ops import substring

from street_paint import PAVED, read_crossings
from survey import SOURCE as SURVEY, objects as survey_objects
from swissbuildings import PHOTO as SQUARE_PHOTO, PHOTO_SIZE as SQUARE_PHOTO_SIZE
from swissdata import TILES, fetch, read_index, read_png, squares_asked, to_lv95, union, write_index, write_rows
from transit_gtfs import SOURCE as TIMETABLE, download, table
from swisscrossings import LEVELS, MARGIN, PHOTO, ROADS, PX, read_highways

PARKING_LINE = 0.10   # m, the usual width
KERB = 0.5            # m: a parking space's side this close to a sidewalk's edge runs along the kerb
STRAIGHT = 0.3        # m: a corner of a parking space this close to a straight line isn't painted
LANE_LINE = 0.12      # m, an estimate
BIKE_WIDTH = 1.6      # m, assumed
DASH = 3              # m of paint, then GAP m clear (BIKE_GAP for a bike lane)
GAP, BIKE_GAP = 6, 3
RED_MIN_RUN = 6       # m: shortest red bike/bus lane stretch kept (longer than a parked red car)
RED_CLOSE = 2         # m: shadow/car gaps up to this bridged along a red lane strip
YIELD_BASE = 0.50     # m: SN 640 850 / SSV 6.13 carriageway yield triangle base
YIELD_HEIGHT = 0.60   # m: carriageway yield triangle height
YIELD_GAP = 0.25      # m: gap between carriageway yield triangles
BIKE_YIELD_BASE = 0.25
BIKE_YIELD_HEIGHT = 0.30
BIKE_YIELD_GAP = 0.125
STOP_LINE = 0.30      # m: SN 640 850 / SSV 6.10 stop bar width
APPROACH_DIVIDER = 5.0  # m: solid white divider before Wartelinie / Haltelinie (normalie 2.10.11)
APPROACH_MIN_W = 4.0  # m: minimum carriageway width for the 5 m approach divider (normalie 2.10.11)
ASL_DEPTH = 4.0       # m: bike box depth behind front bar (normalie 2.10.10)
ASL_FRONT = 0.20      # m: yellow front bar width of a bike box
ASL_SIDE = 0.15       # m: yellow inner side border of a bike box
ZIGZAG_LINE = 0.15    # m, normalie 2.10.21
ZIGZAG_HIGH = 2.5     # m from the kerb to the outside of the high corners, normalie 2.10.21
ZIGZAG_FIELDS = ((12, 3), (16, 4), (20, 5), (24, 4), (30, 5))   # (length, diagonal) m, normalie 2.10.21
STOP_REACH = 12       # m: a kerb this close to a platform can be its stop's (KERB_REACH in transit.py)
STOP_ALONG = 25       # m: how far along the kerb from the platform the middle of its zigzag may be
BUS_AHEAD = 4         # m: a bus's front past its stop's place (`ahead` in viewer/transit.js)
PHOTO_OFF = 0.6       # m the photo's kerb may be off the survey's, either way
FIT, FIT_FLIP, FIT_FILL = 0.6, 0.2, 0.15  # of the line yellow; moved one diagonal; of the field between
FIT_DIAGONAL = 0.3    # of each diagonal yellow: a field longer than the paint has bare ones
FIT_ASIDE = 0.35      # m: beside the line, where the photo should show no paint
FIT_CONTRAST = 0.45   # the line's yellow share less that beside it (leaves are yellow all over)
FIT_SEEN = 0.8        # of the line the photo has to show (not in deep shadow or under leaves)
ON_STREET = 0.9       # of the line on the street, not the sidewalk
DARK = 60             # of 255, mean of the channels: shadow too dark to tell paint from asphalt
BAY = 1.0             # m: the kerb before and after a field this much further out: a bus bay
SOURCES = {
    'Swiss timetable (GTFS), stops': TIMETABLE,
    'SWISSIMAGE 10 cm (WMS of geo.admin.ch)': {
        'url': 'https://www.swisstopo.admin.ch/en/orthoimage-swissimage-10',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'Parkplätze (öffentlich), Stadt Bern': {
        'url': 'https://opendata.swiss/en/dataset/parkplatze-offentlich',
        'licence': 'open use, commercial use too, with the source named ("Stadt Bern")'},
    'OpenStreetMap': {'url': 'https://www.openstreetmap.org/copyright',
                      'licence': '© OpenStreetMap contributors, ODbL'},
    'Cadastral survey, land cover (amtliche Vermessung)': SURVEY,
}


# the parking register's layers of areas (map.bern.ch, Parkplaetze_oeffentlich) -> the colour of
# their lines (Swiss signalling ordinance, art. 79: white; blue for the blue zone; yellow for
# spaces kept for some vehicles or people)
PARKING = {11: 'white',    # paid
           12: 'blue',     # blue zone
           13: 'white',    # white, with a parking card
           14: 'white',    # white, short stay
           15: 'yellow',   # bicycles and mopeds
           16: 'yellow',   # motorbikes
           18: 'yellow',   # special: for the disabled, deliveries
           19: 'white'}    # other


def _read_rgb(path):
    """(height, width, 3) uint8 array of an RGB or RGBA PNG; uses GDAL when available (100x faster
    on 2048x2048 sheets than pure-Python PNG unfiltering), falling back to swissdata.read_png."""
    try:
        with tempfile.NamedTemporaryFile(suffix='.ppm') as tmp:
            subprocess.run(['gdal_translate', '-q', '-b', '1', '-b', '2', '-b', '3', '-of', 'PNM',
                            str(path), tmp.name], check=True)
            data = Path(tmp.name).read_bytes()
        # P6\nW H\n255\n<raw RGB>
        i = data.index(b'\n') + 1
        while data[i:i + 1] == b'#':
            i = data.index(b'\n', i) + 1
        j = data.index(b'\n', i)
        w, h = map(int, data[i:j].split())
        start = data.index(b'\n', j + 1) + 1
        return np.frombuffer(data[start:], np.uint8).reshape(h, w, 3)
    except (FileNotFoundError, subprocess.CalledProcessError):
        w, h, rows = read_png(path)
        return np.frombuffer(b''.join(bytes(r[:3 * w]) for r in rows), np.uint8).reshape(h, w, 3)


class SquarePhoto:
    """SWISSIMAGE square sheets (50 cm/px, 2048x2048, shared with swissbuildings.py's cache),
    loaded lazily per 1 km square for red-paint detection on bike/bus lanes and bike boxes."""

    def __init__(self):
        self._sheets = {}

    def _sheet(self, se, sn):
        key = (se, sn)
        if key not in self._sheets:
            e0, n0 = se * 1000, sn * 1000
            path = fetch(SQUARE_PHOTO.format(e0, n0, e0 + 1000, n0 + 1000, size=SQUARE_PHOTO_SIZE),
                         f'photo-{se}-{sn}-{SQUARE_PHOTO_SIZE}.png')
            img = _read_rgb(path).astype(np.int16)
            h, w, _ = img.shape
            r, g, b = img[..., 0], img[..., 1], img[..., 2]
            # Weathered RAL 3020 traffic red on asphalt: R clearly above G and B, G ~= B, and
            # muted saturation (rejects bright fire-engine red buses/cars where G/R < 0.55 and
            # warm terracotta roofs where G >> B).
            dmax = r - np.maximum(g, b)
            red = ((r > 105) & (r < 205) & (dmax > 20) & (dmax < 78)
                   & (g * 100 >= r * 55) & (b * 100 >= r * 55) & (np.abs(g - b) < 22))
            lit = ((r + g + b) >= 210) & ~(r < 0.85 * g)
            self._sheets[key] = (w, h, red, lit)
        return self._sheets[key]

    def sample_red(self, points):
        """For LV95 points (N x 2), returns boolean arrays (is_red, is_lit)."""
        pts = np.asarray(points, float)
        n = len(pts)
        out_red = np.zeros(n, bool)
        out_lit = np.zeros(n, bool)
        if not n:
            return out_red, out_lit
        se = np.floor(pts[:, 0] / 1000).astype(int)
        sn = np.floor(pts[:, 1] / 1000).astype(int)
        for key in set(zip(se.tolist(), sn.tolist())):
            w, h, red, lit = self._sheet(*key)
            mask = (se == key[0]) & (sn == key[1])
            p = pts[mask]
            x = np.clip(((p[:, 0] - key[0] * 1000) * (w / 1000)).astype(int), 0, w - 1)
            y = np.clip((((key[1] + 1) * 1000 - p[:, 1]) * (h / 1000)).astype(int), 0, h - 1)
            out_red[mask] = red[y, x]
            out_lit[mask] = lit[y, x]
        return out_red, out_lit


def city_parking(box):
    """The city of Bern's public parking spaces in an LV95 box, as (colour, [ring of (east, north),
    ...]): the outlines of the marked areas."""
    for layer, colour in PARKING.items():
        url = ('https://map.bern.ch/arcgis/rest/services/Geoportal/Parkplaetze_oeffentlich/MapServer/'
               f'{layer}/query?geometry={box[0]},{box[1]},{box[2]},{box[3]}&geometryType=esriGeometryEnvelope'
               '&inSR=2056&outSR=2056&spatialRel=esriSpatialRelIntersects&outFields=Anzahl_parkfelder&f=json')
        kept = fetch(url, f'parking{layer}-{"-".join(map(str, box))}.json')
        answer = json.loads(kept.read_text())
        if answer.get('exceededTransferLimit') or 'features' not in answer:
            kept.unlink()
            sys.exit(f'the parking register did not give all its areas in {box} (layer {layer}): '
                     'city_parking would have to ask for the box in parts')
        for f in answer['features']:
            yield colour, [[tuple(p[:2]) for p in ring] for ring in f['geometry']['rings']]


def straight(ring, tolerance):
    """The ring (closed or not) with every corner left out that lies within `tolerance` m of the
    straight line between the corners kept (Douglas-Peucker), from its farthest two corners; open."""
    ring = [tuple(p) for p in ring]
    ring = ring[:-1] if ring[0] == ring[-1] else ring
    if len(ring) < 3:
        return ring
    i = max(range(len(ring)), key=lambda k: math.dist(ring[0], ring[k]))
    j = max(range(len(ring)), key=lambda k: math.dist(ring[i], ring[k]))
    ring = ring[j:] + ring[:j]
    k = (i - j) % len(ring)
    half = lambda points: list(shapely.LineString(points).simplify(tolerance).coords)
    return half(ring[:k + 1])[:-1] + half(ring[k:] + ring[:1])[:-1]


# ---- parking spaces (rule 1) ---------------------------------------------------------------------

def parking_lines(areas, kerbs, room):
    """The lines round the parking areas (colour, ring), as [(paint, polygon)]: each side a band,
    but the sides along the kerb (`kerbs`, the sidewalks' and islands' edges), cut to the paved
    ground (`room`)."""
    out = []
    for colour, ring in areas:
        ring = straight(ring, STRAIGHT)
        if len(ring) < 3:
            continue
        sides = []
        for a, b in zip(ring, ring[1:] + ring[:1]):
            side = shapely.LineString((a, b))
            samples = shapely.line_interpolate_point(side, (np.arange(10) + 0.5) / 10, normalized=True)
            if np.count_nonzero(shapely.dwithin(samples, kerbs, KERB)) >= 8:
                continue
            sides.append(side)
        if sides:
            band = shapely.buffer(shapely.union_all(sides), PARKING_LINE / 2, cap_style='square', join_style='mitre')
            if not (painted := shapely.intersection(band, room)).is_empty:
                out.append((colour, painted))
    return out


# ---- lanes and red surfaces (rule 2) -------------------------------------------------------------

def lane_split(tags, n):
    """Number of (forward_lanes, backward_lanes) for a road with `n` motor lanes, or (n, 0) / (0, n)
    for one-way roads."""
    oneway = tags.get('oneway')
    if oneway == 'yes':
        return n, 0
    if oneway == '-1':
        return 0, n
    lf = tags.get('lanes:forward', '')
    lb = tags.get('lanes:backward', '')
    nf = int(lf) if lf.isdigit() else None
    nb = int(lb) if lb.isdigit() else None
    if nf is not None and nb is not None and nf + nb == n:
        return nf, nb
    if nf is not None and 0 <= nf <= n:
        return nf, n - nf
    if nb is not None and 0 <= nb <= n:
        return n - nb, nb
    return (n + 1) // 2, n // 2


def lane_values(tags, prefix, n):
    """Per-lane OSM tag values for `prefix` (e.g. 'bus:lanes', 'change:lanes'), ordered from the
    right edge (k=0) to the left edge (k=n-1) in the way's direction (matching sections()).
    Returns a list of `n` strings (empty string where unknown)."""
    out = [''] * n
    oneway = tags.get('oneway')
    plain = tags.get(prefix)
    fwd = tags.get(f'{prefix}:forward')
    bwd = tags.get(f'{prefix}:backward')

    if oneway == 'yes':
        raw = plain if plain is not None else fwd
        if raw is not None:
            parts = [v.strip() for v in raw.split('|')]
            if len(parts) == n:
                return list(reversed(parts))
        return out
    if oneway == '-1':
        raw = plain if plain is not None else bwd
        if raw is not None:
            parts = [v.strip() for v in raw.split('|')]
            if len(parts) == n:
                return parts
        return out

    # Two-way road
    if plain is not None and fwd is None and bwd is None:
        parts = [v.strip() for v in plain.split('|')]
        if len(parts) == n:
            return list(reversed(parts))
        return out

    nf, nb = lane_split(tags, n)
    if fwd is not None:
        parts = [v.strip() for v in fwd.split('|')]
        if len(parts) == nf:
            out[:nf] = list(reversed(parts))
    if bwd is not None:
        parts = [v.strip() for v in bwd.split('|')]
        if len(parts) == nb:
            out[nf:] = parts
    return out


def layout(tags):
    """Lane layout of a road way, or None if it has no lane lines or candidate red lanes:
    dict(n, left, right, bus_lanes, dividers) where `bus_lanes` has length `n` (right->left) and
    `dividers` has length `n - 1` of (colour, solid) for internal lane boundaries i=1..n-1."""
    if tags.get('tunnel', 'no') != 'no' or tags.get('lane_markings') == 'no':
        return None
    count = tags.get('lanes', '')
    if not count.isdigit():
        if tags.get('highway') == 'busway':
            count = '1'
        else:
            return None
    # A plain cycleway=lane on a one-way street runs on the right. Shared lanes and busways
    # have no separate bike lane; nor has a cyclestreet alone.
    def bike(side):
        default = tags.get('cycleway') if side == 'right' or tags.get('oneway') != 'yes' else None
        return tags.get('cycleway:' + side, tags.get('cycleway:both', default)) == 'lane'

    n, left, right = int(count), bike('left'), bike('right')
    if n < 1:
        return None
    bus_vals = lane_values(tags, 'bus:lanes', n)
    psv_vals = lane_values(tags, 'psv:lanes', n)
    chg_vals = lane_values(tags, 'change:lanes', n)
    is_busway = tags.get('highway') == 'busway'
    bus_lanes = tuple(is_busway or bus_vals[k] == 'designated' or psv_vals[k] == 'designated' for k in range(n))
    if n == 1 and not (left or right or bus_lanes[0]):
        return None

    nf, _ = lane_split(tags, n)
    dividers = []
    for i in range(1, n):
        # Divider i lies between lane (i - 1) on its right and lane i on its left.
        r_bus, l_bus = bus_lanes[i - 1], bus_lanes[i]
        colour = 'yellow' if (r_bus or l_bus) else 'white'
        # Check change:lanes restrictions on either adjacent lane crossing divider i.
        # Forward lanes (k < nf): left of travel is +k (divider i is left of lane i-1, right of lane i).
        # Backward lanes (k >= nf): left of travel is -k (divider i is right of lane i-1, left of lane i).
        r_chg, l_chg = chg_vals[i - 1], chg_vals[i]
        r_forbid = r_chg in (('no', 'not_left') if (i - 1) < nf else ('no', 'not_right'))
        l_forbid = l_chg in (('no', 'not_right') if i < nf else ('no', 'not_left'))
        r_allow = r_chg in (('yes', 'only_left') if (i - 1) < nf else ('yes', 'only_right'))
        l_allow = l_chg in (('yes', 'only_right') if i < nf else ('yes', 'only_left'))
        if r_forbid or l_forbid:
            solid = True
        elif (r_bus != l_bus) and not (r_allow and l_allow):
            # Dedicated bus lane separated from regular traffic: solid yellow (normalie 2.10.5)
            solid = True
        else:
            solid = False
        dividers.append((colour, solid))
    return {'n': n, 'left': left, 'right': right, 'bus_lanes': bus_lanes, 'dividers': tuple(dividers)}


def sections(road, street, n, left, right, within):
    """Runs of plausible cross-sections a metre apart, as (distances along the road, [[right motor
    edge, left motor edge], ...], [[right kerb, left kerb], ...]), where the road is `within` a box.
    Only the stretch of street containing the road's axis counts, even where there is another street
    beyond an island."""
    distances = np.arange(0, road.length + 1e-9, 1.0)
    points = lambda d: shapely.get_coordinates(shapely.line_interpolate_point(road, d))
    centres = points(distances)
    tangent = points(distances + 2) - points(np.maximum(0, distances - 2))
    norms = np.linalg.norm(tangent, axis=1)
    valid_t = norms > 1e-6
    normal = np.zeros_like(tangent)
    normal[valid_t] = tangent[valid_t, ::-1] * [-1, 1] / norms[valid_t, None]
    inside = shapely.contains_xy(within, centres[:, 0], centres[:, 1]) & valid_t
    cuts = shapely.linestrings(np.stack([centres - 25 * normal, centres + 25 * normal], axis=1))
    cuts[~inside] = None
    run, kerbs_run, at = [], [], []
    for d, p, u, cut in zip(distances, centres, normal, shapely.intersection(cuts, street)):
        part = None if cut is None else next((g for g in shapely.get_parts(cut) if g.distance(shapely.Point(p)) < .001), None)
        if part is not None:
            offsets = (shapely.get_coordinates(part) - p) @ u
            k_lo, k_hi = offsets.min(), offsets.max()
            lo, hi = k_lo + right * BIKE_WIDTH, k_hi - left * BIKE_WIDTH
            # where the road opens out or a kerb turns away (a junction), the run ends
            if 2.3 <= (hi - lo) / n <= (6.5 if n == 1 else 5.3):
                edges = p + np.array([lo, hi])[:, None] * u
                k_edges = p + np.array([k_lo, k_hi])[:, None] * u
                if not run or np.linalg.norm(edges - run[-1], axis=1).max() < 1.25:
                    run.append(edges)
                    kerbs_run.append(k_edges)
                    at.append(d)
                    continue
        if len(run) >= 4:
            yield np.array(at), np.array(run), np.array(kerbs_run)
        run, kerbs_run, at = [], [], []
    if len(run) >= 4:
        yield np.array(at), np.array(run), np.array(kerbs_run)


def red_strips(at, edge_a, edge_b, photo, clear, box):
    """Detect stretches of red asphalt paint (RAL 3020) along a lane strip bounded by `edge_a` and
    `edge_b` (each M x 2 at 1 m intervals `at`), returning clean red polygons clipped to `clear` and
    `box`."""
    if len(at) < RED_MIN_RUN or photo is None:
        return []
    # Sample 3 lateral fractions across the middle 60% of the lane strip to stay off kerbs & lines
    fracs = np.array([0.25, 0.5, 0.75])
    pts = (edge_a[:, None, :] * (1 - fracs[None, :, None]) + edge_b[:, None, :] * fracs[None, :, None]).reshape(-1, 2)
    is_red, is_lit = photo.sample_red(pts)
    is_red = is_red.reshape(len(at), len(fracs))
    is_lit = is_lit.reshape(len(at), len(fracs))
    lit_count = is_lit.sum(1)
    red_count = is_red.sum(1)
    # Require >= 2 red pixels (or 100% of lit when 2+ lit) per metre slice
    hit = (red_count >= 2) & (lit_count >= 2)
    if not hit.any():
        return []
    # Bridge brief car/tree shadow gaps (<= RED_CLOSE m), then require >= RED_MIN_RUN m contiguous
    # (filters out single red cars, which are ~4 m long).
    hit = ndimage.binary_closing(hit, structure=np.ones(2 * RED_CLOSE + 1, bool))
    labels, count = ndimage.label(hit)
    out = []
    for k in range(1, count + 1):
        idx = np.flatnonzero(labels == k)
        if len(idx) < RED_MIN_RUN:
            continue
        i0, i1 = int(idx[0]), int(idx[-1])
        # Inset slightly from the lane border lines so red paint doesn't overlap white/yellow lines
        a_pts = edge_a[i0:i1 + 1]
        b_pts = edge_b[i0:i1 + 1]
        span = b_pts - a_pts
        w = np.linalg.norm(span, axis=1, keepdims=True)
        u = span / np.maximum(w, 1e-6)
        inset = LANE_LINE / 2 + 0.02
        if np.median(w) <= 2 * inset + 0.4:
            continue
        left_line = shapely.LineString(a_pts + u * inset).simplify(0.08)
        right_line = shapely.LineString(b_pts - u * inset).simplify(0.08)
        poly = shapely.Polygon(list(left_line.coords) + list(reversed(right_line.coords))).buffer(0)
        if poly.is_empty:
            continue
        clipped = shapely.intersection(shapely.intersection(poly, clear), box)
        if not clipped.is_empty and clipped.area > 1.5:
            out.append(clipped)
    return out


def lane_lines(roads, room, clear, within, box, photo=None, avoid=()):
    """The lane lines (dashed and solid, white and yellow) and confirmed red bike/bus lane surfaces
    of `roads` [(line, layout)], as [(kind, paint, polygon)]. `avoid`, if given, is a sequence of
    approach markings (dividers, stop/yield lines, bike boxes) that lane lines keep clear of."""
    out = []
    avoid_list = list(avoid)
    avoid_tree = shapely.STRtree(avoid_list) if avoid_list else None

    def cut_avoid(poly):
        if avoid_tree is None:
            return poly
        hits = avoid_tree.query(poly, predicate='dwithin', distance=0.25)
        if not len(hits):
            return poly
        block = shapely.buffer(shapely.union_all([avoid_list[i] for i in hits]), 0.25, quad_segs=2)
        return shapely.difference(poly, block)

    for line, lay in roads:
        n, left, right = lay['n'], lay['left'], lay['right']
        bus_lanes, dividers = lay['bus_lanes'], lay['dividers']
        for at, edges, kerbs in sections(line, room, n, left, right, within):
            # 1. Lane divider lines (bike borders i=0,n and internal dividers i=1..n-1)
            for i in range(0 if right else 1, n + 1 if left else n):
                bike = i in (0, n)
                if bike:
                    colour, solid = 'yellow', False
                else:
                    colour, solid = dividers[i - 1]
                corners = edges[:, 0] + (edges[:, 1] - edges[:, 0]) * (i / n)
                path = shapely.LineString(corners).simplify(.08)
                if path.length < 1.0:
                    continue
                if solid:
                    # Solid line: clip cleanly to box so both sides of a square border match
                    band = shapely.buffer(path, LANE_LINE / 2, cap_style='flat')
                    painted = cut_avoid(shapely.intersection(shapely.intersection(band, clear), box))
                    if not painted.is_empty and painted.area > 0.05:
                        out.append(('lane', colour, painted))
                else:
                    # Dashes counted from the start of the way, so that they are where they are
                    # whichever square the run is cut to
                    period = DASH + (BIKE_GAP if bike else GAP)
                    along = np.r_[0, np.cumsum(np.linalg.norm(np.diff(corners, axis=0), axis=1))]
                    if along[-1] <= 0:
                        continue
                    along *= path.length / along[-1]
                    for start in np.arange(math.ceil(at[0] / period) * period, at[-1] - DASH + 1e-9, period):
                        dash = substring(path, *np.interp([start, start + DASH], at, along))
                        if clear.covers(dash) and (avoid_tree is None or not len(avoid_tree.query(dash, predicate='dwithin', distance=0.25))):
                            poly = shapely.buffer(dash, LANE_LINE / 2, cap_style='flat')
                            if box.contains(poly.representative_point()):
                                out.append(('lane', colour, poly))
            # 2. Red-painted bike lanes confirmed in the square's aerial photo
            if photo is not None:
                if right:
                    for poly in red_strips(at, kerbs[:, 0], edges[:, 0], photo, clear, box):
                        poly = cut_avoid(poly)
                        if not poly.is_empty and poly.area > 1.5:
                            out.append(('red lane', 'red', poly))
                if left:
                    for poly in red_strips(at, edges[:, 1], kerbs[:, 1], photo, clear, box):
                        poly = cut_avoid(poly)
                        if not poly.is_empty and poly.area > 1.5:
                            out.append(('red lane', 'red', poly))
    return out


# ---- approach markings: yield triangles, stop lines, bike boxes (rules 5, 6, 7) ------------------

def _unit(vec):
    n = math.hypot(vec[0], vec[1])
    return np.array([vec[0] / n, vec[1] / n]) if n > 1e-9 else None


def _way_tangent(coords, idx):
    """Unit tangent of a way's coordinates at vertex index `idx`."""
    a = coords[max(0, idx - 1)]
    b = coords[min(len(coords) - 1, idx + 1)]
    return _unit((b[0] - a[0], b[1] - a[1]))


def _walk_to_junction(nds, idx, step, nodes, node_ways, rb_nodes, limit=45.0):
    """Walk from `idx` along `nds` in `step` (+1/-1) until hitting a junction node (shared by >=2
    road ways or on a roundabout) within `limit` m. Returns (distance, junction_nid) or None."""
    d, k = 0.0, idx
    while 0 <= k + step < len(nds):
        a, b = nodes.get(nds[k]), nodes.get(nds[k + step])
        if a is None or b is None:
            return None
        d += math.hypot(b[0] - a[0], b[1] - a[1])
        k += step
        nid = nds[k]
        if len(node_ways.get(nid, ())) >= 2 or nid in rb_nodes:
            return d, nid
        if d > limit:
            break
    return None


def _cross_tangent(wid, jnid, nodes, node_ways, road_ways):
    """Unit tangent of a cross road (other than `wid`) meeting `jnid`, preferring roundabouts."""
    cands = []
    for owid, oidx in node_ways.get(jnid, ()):
        if owid == wid:
            continue
        ot, onds = road_ways[owid]
        pts = [nodes[i] for i in onds if i in nodes]
        if len(pts) < 2:
            continue
        # Map oidx to pts index cleanly (all nodes usually present)
        if onds[oidx] not in nodes:
            continue
        pidx = sum(1 for i in onds[:oidx] if i in nodes)
        t = _way_tangent(pts, pidx)
        if t is not None:
            cands.append((ot.get('junction') == 'roundabout', t))
    if not cands:
        return None
    cands.sort(key=lambda x: -int(x[0]))
    return cands[0][1]


def extract_approaches(nodes, tagged, ways):
    """Extract deterministic junction-approach candidates from OSM:
    yield triangles (`give_way`, `roundabout_yield`), stop lines (`stop`, `traffic_signals`) and
    bike boxes (`asl`). Each item is a dict with `kind`, `point`, `line`, `s`, `sign`, `tags`,
    `cross_dir`, `is_cycle`."""
    road_ways = {}
    cycle_ways = {}
    node_ways = collections.defaultdict(list)
    node_cycles = collections.defaultdict(list)
    rb_nodes = set()

    for wid, tags, nds in ways:
        if tags.get('tunnel', 'no') != 'no':
            continue
        hw = tags.get('highway')
        if hw in ROADS:
            if sum(1 for i in nds if i in nodes) < 2:
                continue
            road_ways[wid] = (tags, nds)
            is_rb = tags.get('junction') == 'roundabout'
            for idx, nid in enumerate(nds):
                node_ways[nid].append((wid, idx))
                if is_rb:
                    rb_nodes.add(nid)
        elif hw in ('cycleway', 'path'):
            if sum(1 for i in nds if i in nodes) < 2:
                continue
            cycle_ways[wid] = (tags, nds)
            for idx, nid in enumerate(nds):
                node_cycles[nid].append((wid, idx))

    def way_line_and_s(nds, idx):
        pts = [nodes[i] for i in nds if i in nodes]
        if len(pts) < 2 or nds[idx] not in nodes:
            return None, 0.0
        line = shapely.LineString(pts)
        # Cumulative distance to idx so self-intersecting loops project accurately
        s = 0.0
        prev = None
        for k, nid in enumerate(nds):
            if nid not in nodes:
                continue
            cur = nodes[nid]
            if prev is not None:
                s += math.hypot(cur[0] - prev[0], cur[1] - prev[1])
            if k == idx:
                break
            prev = cur
        return line, s

    def resolve_direction(wid, idx, tags, ntags, is_cycle=False):
        """Return (sign +1/-1, cross_dir or None) or (None, None)."""
        _, nds = (cycle_ways if is_cycle else road_ways)[wid]
        d = ntags.get('direction')
        oneway = tags.get('oneway')
        jf = _walk_to_junction(nds, idx, 1, nodes, node_ways, rb_nodes)
        jb = _walk_to_junction(nds, idx, -1, nodes, node_ways, rb_nodes)
        sign = None
        junc = None
        if d == 'forward':
            sign, junc = 1, jf
        elif d == 'backward':
            sign, junc = -1, jb
        elif oneway == 'yes':
            sign, junc = 1, jf
        elif oneway == '-1':
            sign, junc = -1, jb
        else:
            cands = [(dist, 1, jn) for dist, jn in ([jf] if jf else [])] + \
                    [(dist, -1, jn) for dist, jn in ([jb] if jb else [])]
            if cands:
                dist, sign, jn = min(cands)
                junc = (dist, jn)
        if sign is None:
            return None, None
        cross = None
        if junc is not None and junc[0] <= 20.0:
            cross = _cross_tangent(wid, junc[1], nodes, node_ways, road_ways)
        return sign, cross

    approaches = []
    # Track placed nodes per way to deduplicate roundabout / signal overlaps cleanly
    by_way = collections.defaultdict(list)   # wid -> [(kind, s)]

    # 1. Explicit give_way, stop, and bike boxes (asl)
    for nid, ntags in sorted(tagged.items()):
        if nid not in nodes:
            continue
        hw = ntags.get('highway')
        is_asl = ntags.get('cycleway') == 'asl'
        if hw not in ('give_way', 'stop') and not is_asl:
            continue
        ws = node_ways.get(nid, ())
        if len(ws) == 1:
            wid, idx = ws[0]
            tags, nds = road_ways[wid]
            if tags.get('junction') == 'roundabout':
                continue
            line, s = way_line_and_s(nds, idx)
            if line is None:
                continue
            sign, cross = resolve_direction(wid, idx, tags, ntags)
            if sign is None:
                continue
            kind = 'asl' if is_asl else hw
            approaches.append({'kind': kind, 'point': nodes[nid], 'line': line, 's': s, 'sign': sign,
                               'tags': tags, 'cross_dir': cross, 'is_cycle': False, 'wid': wid})
            by_way[wid].append((kind, s))
        elif not ws and hw == 'give_way':
            cs = node_cycles.get(nid, ())
            if len(cs) == 1:
                wid, idx = cs[0]
                tags, nds = cycle_ways[wid]
                line, s = way_line_and_s(nds, idx)
                if line is None:
                    continue
                sign, cross = resolve_direction(wid, idx, tags, ntags, is_cycle=True)
                if sign is None:
                    continue
                approaches.append({'kind': 'give_way', 'point': nodes[nid], 'line': line, 's': s, 'sign': sign,
                                   'tags': tags, 'cross_dir': cross, 'is_cycle': True, 'wid': wid})

    # 2. Roundabout entry arms (every non-roundabout road entering a roundabout node)
    seen_rb = set()
    for nid in sorted(rb_nodes):
        if nid not in nodes:
            continue
        for wid, idx in node_ways.get(nid, ()):
            tags, nds = road_ways[wid]
            if tags.get('junction') == 'roundabout':
                continue
            oneway = tags.get('oneway')
            dirs = []
            if idx > 0 and oneway != '-1':
                dirs.append(1)
            if idx < len(nds) - 1 and oneway != 'yes':
                dirs.append(-1)
            line, s = way_line_and_s(nds, idx)
            if line is None:
                continue
            cross = _cross_tangent(wid, nid, nodes, node_ways, road_ways)
            for sign in dirs:
                if (wid, idx, sign) in seen_rb:
                    continue
                seen_rb.add((wid, idx, sign))
                # Deduplicate against explicit give_way already on this approach arm
                if any(k == 'give_way' and abs(os_ - s) < 18.0 for k, os_ in by_way[wid]):
                    continue
                approaches.append({'kind': 'roundabout_yield', 'point': nodes[nid], 'line': line, 's': s, 'sign': sign,
                                   'tags': tags, 'cross_dir': cross, 'is_cycle': False, 'wid': wid})
                by_way[wid].append(('roundabout_yield', s))

    # 3. Single-approach traffic_signals stop lines (skipping crossings and already-marked spots)
    for nid, ntags in sorted(tagged.items()):
        if nid not in nodes or ntags.get('highway') != 'traffic_signals':
            continue
        if ntags.get('crossing') or ntags.get('cycleway') == 'asl':
            continue
        ws = node_ways.get(nid, ())
        if len(ws) != 1:
            continue
        wid, idx = ws[0]
        tags, nds = road_ways[wid]
        if tags.get('junction') == 'roundabout':
            continue
        line, s = way_line_and_s(nds, idx)
        if line is None:
            continue
        # Must approach a real junction within 40 m (not an isolated mid-block pedestrian light)
        sign, cross = resolve_direction(wid, idx, tags, ntags)
        if sign is None:
            continue
        junc = _walk_to_junction(nds, idx, sign, nodes, node_ways, rb_nodes, limit=40.0)
        if junc is None:
            continue
        if any(abs(os_ - s) < 8.0 for _, os_ in by_way[wid]):
            continue
        approaches.append({'kind': 'signal_stop', 'point': nodes[nid], 'line': line, 's': s, 'sign': sign,
                           'tags': tags, 'cross_dir': cross, 'is_cycle': False, 'wid': wid})
        by_way[wid].append(('signal_stop', s))

    return approaches


def _approach_frame(line, s, sign, tags, room, cross_dir=None, is_cycle=False):
    """Cross-section of an approaching carriageway at distance `s` along `line` (moving in `sign`).
    Returns dict(p, fwd, left, row_dir, row_back, right_off, left_off, width, span_lo, span_hi,
    two_way, split_off) or None if the street width is implausible."""
    s = min(max(s, 0.0), line.length)
    p = np.array(line.interpolate(s).coords[0], float)
    sa = max(0.0, s - 1.5)
    sb = min(line.length, s + 1.5)
    if sb - sa < 0.2:
        return None
    fwd = _unit((np.array(line.interpolate(sb).coords[0]) - np.array(line.interpolate(sa).coords[0])) * sign)
    if fwd is None:
        return None
    left = np.array([-fwd[1], fwd[0]])

    # Row direction: aligned to cross street when within 35 deg of perpendicular, else perpendicular
    row_dir = left
    if cross_dir is not None:
        cd = _unit(cross_dir)
        if cd is not None:
            if cd @ left < 0:
                cd = -cd
            if cd @ left >= 0.82:   # cos(35 deg)
                row_dir = cd
    # Unit vector perpendicular to row_dir, pointing backward against approaching traffic
    row_back = np.array([row_dir[1], -row_dir[0]])
    if row_back @ (-fwd) < 0:
        row_back = -row_back

    cut = shapely.LineString([p - 15 * row_dir, p + 15 * row_dir])
    inter = shapely.intersection(cut, room)
    if inter.is_empty:
        return None
    pt = shapely.Point(p)
    parts = [g for g in shapely.get_parts(inter) if g.geom_type == 'LineString' and g.length > 0.5]
    if not parts:
        return None
    part = min(parts, key=lambda g: g.distance(pt))
    if part.distance(pt) > 2.0:
        return None
    offsets = (shapely.get_coordinates(part) - p) @ row_dir
    r_off, l_off = float(offsets.min()), float(offsets.max())
    # Perpendicular width (for plausibility checks)
    perp_scale = float(abs(row_dir @ left))
    width = (l_off - r_off) * perp_scale
    min_w = 1.2 if is_cycle else 2.4
    max_w = 5.0 if is_cycle else 14.0
    if not (min_w <= width <= max_w):
        return None

    oneway = tags.get('oneway')
    is_oneway = (oneway == 'yes' and sign > 0) or (oneway == '-1' and sign < 0) or is_cycle
    margin = 0.12 if is_cycle else 0.15
    if is_oneway:
        # On a dual carriageway without a surveyed island, `room` covers both directions while
        # OSM's one-way axis runs down the middle of its own side: cap by plausible lane width.
        if not is_cycle:
            cnt = int(tags['lanes']) if tags.get('lanes', '').isdigit() else 1
            has_bike = any(k.startswith('cycleway') and v == 'lane' for k, v in tags.items())
            max_own = cnt * 4.2 + (BIKE_WIDTH if has_bike else 0.0)
            if width > max_own + 1.5:
                half = (cnt * 3.4 + (BIKE_WIDTH if has_bike else 0.0)) / (2 * max(perp_scale, 0.5))
                r_off = max(r_off, -half)
                l_off = min(l_off, half)
        span_lo, span_hi = r_off + margin, l_off - margin
        two_way, split_off = False, None
    else:
        # Approaching half is the right side (lower offset along `left`)
        share = 0.5
        lf, lb = tags.get('lanes:forward', ''), tags.get('lanes:backward', '')
        if lf.isdigit() and lb.isdigit() and int(lf) + int(lb) > 0:
            nf, nb = int(lf), int(lb)
            share = min(0.7, max(0.3, (nf if sign > 0 else nb) / (nf + nb)))
        split_off = r_off + (l_off - r_off) * share
        span_lo, span_hi = r_off + margin, split_off - 0.08
        two_way = True
    if span_hi - span_lo < (0.5 if is_cycle else 1.2):
        return None
    return {'p': p, 'fwd': fwd, 'left': left, 'row_dir': row_dir, 'row_back': row_back,
            'r_off': r_off, 'l_off': l_off, 'width': width, 'span_lo': span_lo, 'span_hi': span_hi,
            'two_way': two_way, 'split_off': split_off, 's': s}


def _divider_polygon(line, s_start, sign, split_off, room, clear, length=APPROACH_DIVIDER):
    """Solid white dividing line extending `length` m back from `s_start` along the carriageway's
    center split, clipped to `clear`."""
    pts = []
    for d in np.arange(0.0, length + 1e-6, 0.5):
        sd = s_start - d * sign
        if not (0.0 <= sd <= line.length):
            break
        sa, sb = max(0.0, sd - 1.5), min(line.length, sd + 1.5)
        if sb - sa < 0.2:
            break
        fwd = _unit((np.array(line.interpolate(sb).coords[0]) - np.array(line.interpolate(sa).coords[0])) * sign)
        if fwd is None:
            break
        left = np.array([-fwd[1], fwd[0]])
        p = np.array(line.interpolate(sd).coords[0], float)
        cut = shapely.intersection(shapely.LineString([p - 12 * left, p + 12 * left]), room)
        parts = [g for g in shapely.get_parts(cut) if g.geom_type == 'LineString' and g.length > 1.0]
        if not parts:
            break
        part = min(parts, key=lambda g: g.distance(shapely.Point(p)))
        if part.distance(shapely.Point(p)) > 2.0:
            break
        offs = (shapely.get_coordinates(part) - p) @ left
        w = float(offs.max() - offs.min())
        if w < 3.0 or w > 14.0:
            break
        # Keep the same proportional split along the approach
        pts.append(p + float(offs.min() + split_off * w) * left)
    if len(pts) < 3:
        return None
    bar = shapely.buffer(shapely.LineString(pts).simplify(0.05), LANE_LINE / 2, cap_style='flat')
    clipped = shapely.intersection(bar, clear)
    if clipped.is_empty or clipped.area < 0.15:
        return None
    return clipped


def _bar_polygon(frame, thickness, back_offset=0.0):
    """A rectangular painted bar across `[span_lo, span_hi]` of `frame`, `thickness` m deep,
    shifted `back_offset` m backward from `frame['p']` along `row_back`."""
    p = frame['p'] + back_offset * frame['row_back']
    u, v = frame['row_dir'], frame['row_back']
    a, b = p + frame['span_lo'] * u, p + frame['span_hi'] * u
    return shapely.Polygon([a, b, b + thickness * v, a + thickness * v])


def _yield_triangles(frame, clear, is_cycle=False):
    """Row of SSV 6.13 yield triangles across `[span_lo, span_hi]` of `frame`, kept inside `clear`."""
    base = BIKE_YIELD_BASE if is_cycle else YIELD_BASE
    height = BIKE_YIELD_HEIGHT if is_cycle else YIELD_HEIGHT
    gap = BIKE_YIELD_GAP if is_cycle else YIELD_GAP
    pitch = base + gap
    span = frame['span_hi'] - frame['span_lo']
    count = int((span + gap + 1e-6) // pitch)
    if count < (1 if is_cycle else 2):
        return []
    total = count * base + (count - 1) * gap
    start = frame['span_lo'] + (span - total) / 2
    p, u, v = frame['p'], frame['row_dir'], frame['row_back']
    tris = []
    for k in range(count):
        t0 = start + k * pitch
        a = p + t0 * u
        b = p + (t0 + base) * u
        tip = p + (t0 + base / 2) * u + height * v
        tri = shapely.Polygon([a, b, tip])
        if clear.covers(tri):
            tris.append(tri)
    if len(tris) < (1 if is_cycle else 2):
        return []
    return tris


def approach_markings(approaches, room, clear, box, photo=None):
    """Build yield triangles, stop lines, approach dividers and bike boxes for `approaches`,
    returning [(kind, paint, polygon)] for markings whose middle lies in `box`."""
    out = []
    for ap in approaches:
        kind, line, s0, sign = ap['kind'], ap['line'], ap['s'], ap['sign']
        tags, cross_dir, is_cycle = ap['tags'], ap['cross_dir'], ap['is_cycle']

        # Find the cleanest carriageway cross-section near the OSM node (or roundabout entry throat)
        frame = None
        if kind == 'roundabout_yield':
            # Step back from roundabout centerline node until entering a bounded approach throat
            for d in np.arange(1.0, 14.5, 0.5):
                sd = s0 - d * sign
                if not (0.0 <= sd <= line.length):
                    break
                cand = _approach_frame(line, sd, sign, tags, room, cross_dir, is_cycle=False)
                if cand is not None and cand['width'] <= 11.0:
                    tris = _yield_triangles(cand, clear, is_cycle=False)
                    if tris:
                        frame = cand
                        break
        else:
            # Try exact OSM position first, then step slightly back/forward if inside a crossing or flare
            offsets = (0.0, -0.5, -1.0, -1.5, -2.0, -2.5, -3.0, 0.5, 1.0, 1.5)
            for off in offsets:
                sd = s0 + off * sign
                if not (0.0 <= sd <= line.length):
                    continue
                cand = _approach_frame(line, sd, sign, tags, room, cross_dir, is_cycle=is_cycle)
                if cand is None:
                    continue
                if kind == 'give_way':
                    if _yield_triangles(cand, clear, is_cycle=is_cycle):
                        frame = cand
                        break
                elif kind in ('stop', 'signal_stop'):
                    bar = _bar_polygon(cand, STOP_LINE)
                    if clear.covers(bar):
                        frame = cand
                        break
                elif kind == 'asl':
                    front = _bar_polygon(cand, ASL_FRONT)
                    back = _bar_polygon(cand, STOP_LINE, back_offset=ASL_DEPTH)
                    if clear.covers(front) and clear.covers(back):
                        frame = cand
                        break
        if frame is None:
            continue
        if not box.contains(shapely.Point(frame['p'])):
            continue

        split_ratio = ((frame['split_off'] - frame['r_off']) / (frame['l_off'] - frame['r_off'])
                       if frame['two_way'] else None)

        if kind in ('give_way', 'roundabout_yield'):
            colour = 'yellow' if is_cycle else 'white'
            for tri in _yield_triangles(frame, clear, is_cycle=is_cycle):
                out.append(('yield', colour, tri))
            if not is_cycle and frame['two_way'] and frame['width'] >= APPROACH_MIN_W:
                div = _divider_polygon(line, frame['s'], sign, split_ratio, room, clear)
                if div is not None:
                    out.append(('lane', 'white', div))

        elif kind in ('stop', 'signal_stop'):
            bar = _bar_polygon(frame, STOP_LINE)
            if clear.covers(bar):
                out.append(('stop', 'white', bar))
                if frame['two_way'] and frame['width'] >= APPROACH_MIN_W:
                    div = _divider_polygon(line, frame['s'], sign, split_ratio, room, clear)
                    if div is not None:
                        out.append(('lane', 'white', div))

        elif kind == 'asl':
            front = _bar_polygon(frame, ASL_FRONT)
            back = _bar_polygon(frame, STOP_LINE, back_offset=ASL_DEPTH)
            if clear.covers(front) and clear.covers(back):
                out.append(('bike box', 'yellow', front))
                out.append(('stop', 'white', back))
                # Inner side line closing the bike box on two-way roads
                if frame['two_way']:
                    p, u, v = frame['p'], frame['row_dir'], frame['row_back']
                    x = frame['span_hi']
                    side = shapely.Polygon([
                        p + (x - ASL_SIDE) * u + ASL_FRONT * v,
                        p + x * u + ASL_FRONT * v,
                        p + x * u + ASL_DEPTH * v,
                        p + (x - ASL_SIDE) * u + ASL_DEPTH * v,
                    ])
                    if clear.covers(side):
                        out.append(('bike box', 'yellow', side))
                # Optional red fill inside the bike box when confirmed in SWISSIMAGE
                if photo is not None:
                    p, u, v = frame['p'], frame['row_dir'], frame['row_back']
                    x0 = frame['span_lo']
                    x1 = frame['span_hi'] - (ASL_SIDE if frame['two_way'] else 0.0)
                    if x1 - x0 > 0.8:
                        xs = np.linspace(x0 + 0.2, x1 - 0.2, 5)
                        ys = np.linspace(ASL_FRONT + 0.4, ASL_DEPTH - 0.4, 5)
                        grid = (p[None, None, :] + xs[:, None, None] * u + ys[None, :, None] * v).reshape(-1, 2)
                        is_red, is_lit = photo.sample_red(grid)
                        if is_lit.sum() >= 10 and is_red.sum() >= 0.35 * is_lit.sum():
                            fill = shapely.Polygon([
                                p + x0 * u + (ASL_FRONT + 0.02) * v,
                                p + x1 * u + (ASL_FRONT + 0.02) * v,
                                p + x1 * u + (ASL_DEPTH - 0.02) * v,
                                p + x0 * u + (ASL_DEPTH - 0.02) * v,
                            ])
                            clipped = shapely.intersection(fill, clear)
                            if not clipped.is_empty and clipped.area > 2.0:
                                out.append(('red lane', 'red', clipped))
    return out


# ---- bus stops (rule 4) --------------------------------------------------------------------------

def zigzag(length, pitch):
    """The centre line of a field's zigzag as [(along the kerb from the field's start, out from the
    kerb)]: up the first bar, the diagonals between the high corners and the kerb, down the last,
    the bars' outer edges at the field's ends."""
    end, high = ZIGZAG_LINE / 2, ZIGZAG_HIGH - ZIGZAG_LINE / 2
    k = round(length / pitch)
    corners = [(min(max(i * pitch, end), length - end), ZIGZAG_LINE / 2 if i % 2 else high) for i in range(k + 1)]
    return np.array([(end, 0)] + corners + [(length - end, 0)])


def samples(line, aside=0):
    """Points about every PX along a line [(s, t)], or `aside` m to either side of it."""
    out = []
    for a, b in itertools.pairwise(line):
        points = np.linspace(a, b, max(2, int(np.linalg.norm(b - a) / PX)), endpoint=False)
        normal = (b - a)[::-1] * [-1, 1] / np.linalg.norm(b - a)
        out += [points + normal * aside, points - normal * aside] if aside else [points]
    return np.vstack(out if aside else out + [line[-1:]])


def kerb_frame(kerb, s, side):
    """Points of a kerb at the distances s along it, and the unit vectors from them into the street
    (on the `side`, 1 left or -1 right of the kerb's own direction)."""
    def at(x):
        x = np.mod(x, kerb.length) if kerb.is_ring else np.clip(x, 0, kerb.length)
        return shapely.get_coordinates(shapely.line_interpolate_point(kerb, x))
    tangent = at(s + 1) - at(s - 1)
    tangent /= np.linalg.norm(tangent, axis=1)[:, None] + 1e-12
    return at(s), tangent[:, ::-1] * [-1, 1] * side


def stop_kerbs(p, kerbs, tree, room):
    """The kerbs (the street's edges) within STOP_REACH of a platform with the street beside them,
    as (kerb, the distance along it nearest the platform, side)."""
    for i in tree.query(shapely.Point(p), predicate='dwithin', distance=STOP_REACH):
        kerb = kerbs[i]
        s = kerb.project(shapely.Point(p))
        for side in (1, -1):
            q, v = kerb_frame(kerb, np.array([s]), side)
            if all(room.contains(shapely.Point(*(q[0] + v[0] * t))) for t in (1.0, ZIGZAG_HIGH - .1)):
                yield kerb, s, side


class _ZigzagPhoto:
    """Same SWISSIMAGE 10 cm yellow/shade mask as swisscrossings.Photo, using fast _read_rgb."""

    def __init__(self, line):
        lo, hi = np.min(line, 0) - 8, np.max(line, 0) + 8
        self.e0, self.n0 = math.floor(lo[0]), math.floor(lo[1])
        w, h = round((math.ceil(hi[0]) - self.e0) / PX), round((math.ceil(hi[1]) - self.n0) / PX)
        path = fetch(PHOTO.format(self.e0, self.n0, self.e0 + w * PX, self.n0 + h * PX, w=w, h=h),
                     f'swissimage-{self.e0}-{self.n0}-{w}x{h}.png')
        img = _read_rgb(path).astype(float)
        self.rgb = img
        r, g, b = img[..., 0], img[..., 1], img[..., 2]
        top, bright, yellow = img.max(-1) + 1, img.mean(-1), (r + g) / 2 - b
        hue = (r - g < 0.25 * top) & (g > 0.6 * r) & (top > 40)
        # 2x-strided 11x11 median (~2.1 m background) is ~60x faster than full-res 21x21
        def around(v):
            m = ndimage.median_filter(v[::2, ::2], 11)
            return np.repeat(np.repeat(m, 2, axis=0), 2, axis=1)[:v.shape[0], :v.shape[1]]
        shade = (around(bright) < 70) & (yellow - around(yellow) > 7) & (bright - around(bright) > 5) & (r - g < 15)
        self.paint = (hue & (yellow / top > LEVELS[0])) | shade
        self.top = self.n0 + img.shape[0] * PX

    def pixels(self, points):
        x = ((points[:, 0] - self.e0) / PX).astype(int)
        y = ((self.top - points[:, 1]) / PX).astype(int)
        ok = (x >= 0) & (y >= 0) & (x < self.paint.shape[1]) & (y < self.paint.shape[0])
        return y[ok], x[ok]


def find_zigzag(kerb, s, side):
    """The field of a zigzag the photo shows along the kerb near the distance s along it, as (start,
    length, pitch) with the start a distance along the kerb, or None."""
    # the longest field at its farthest, and a diagonal more for the corners swapped
    reach = STOP_ALONG + max(length / 2 + pitch for length, pitch in ZIGZAG_FIELDS) + 1
    S = s + np.arange(-reach, reach, PX)
    # room for the photo's play and for what is looked at beside the line
    shift = round((PHOTO_OFF + FIT_ASIDE) / PX)
    T = (np.arange(-shift, round(ZIGZAG_HIGH / PX) + shift + 1)) * PX
    base, v = kerb_frame(kerb, S, side)
    points = (base[:, None, :] + T[None, :, None] * v[:, None, :]).reshape(-1, 2)
    photo = _ZigzagPhoto(points)
    at = photo.pixels(points)
    rgb = photo.rgb[at]
    # leaves pass the photo's test for yellow, so green counts neither way
    leaves = (rgb[:, 0] < 0.85 * rgb[:, 1]).reshape(len(S), len(T))
    paint = photo.paint[at].reshape(len(S), len(T)) & ~leaves
    seen = (paint | (rgb.mean(1) >= DARK).reshape(len(S), len(T))) & ~leaves
    near = ndimage.binary_dilation(paint, np.ones((3, 3), bool))   # a pixel's play either way

    def score(line, start, off, aside=0):
        """the share of the line's pixels the photo can tell that are yellow, for each start; with
        `aside`, of the pixels that far to either side, without a pixel's play"""
        at = np.round(samples(line, aside) / PX).astype(int)
        cols = start[:, None] + at[None, :, 0], at[None, :, 1] + shift + off
        known = seen[cols].sum(1)
        found = (paint if aside else near)[cols] & seen[cols]
        # where the photo can't tell: no fit, and on either side, paint
        return np.where(known >= FIT_SEEN * len(at), found.sum(1) / np.maximum(known, 1), 1 if aside else 0)

    def holds(share, length, pitch, start, off):
        """whether a fit is a zigzag: every diagonal yellow (a longer field than the paint has
        bare ones), a yellow surface fits as well with the high and low corners swapped, the
        field between is bare, and so is the asphalt just beside the line"""
        line, at = zigzag(length, pitch), np.array([start])
        diagonals = [score(line[i:i + 2], at, off)[0] for i in range(1, len(line) - 2)]
        inside = paint[start:start + round(length / PX), shift + off + 3:shift + off + round(ZIGZAG_HIGH / PX) - 3]
        return (share >= FIT and min(diagonals) >= FIT_DIAGONAL and score(line + [pitch, 0], at, off)[0] < FIT_FLIP
                and inside.mean() < FIT_FILL and share - score(line, at, off, FIT_ASIDE)[0] >= FIT_CONTRAST)

    fits = []
    for length, pitch in ZIGZAG_FIELDS:
        line = zigzag(length, pitch)
        start = np.arange(1, len(S) - round(length / PX) - 1)
        start = start[np.abs(S[start] + length / 2 - s) <= STOP_ALONG]
        for off in range(-round(PHOTO_OFF / PX), round(PHOTO_OFF / PX) + 1):
            got = score(line, start, off)
            k = int(np.argmax(got))
            fits.append((got[k], length, pitch, start[k], off))
    fits = [f for f in fits if holds(*f)]
    if not fits:
        return None
    # of the fields that fit where the best does, the longest
    _, length, _, start, _ = max(fits)
    overlap = lambda f: min(f[3] + f[1] / PX, start + length / PX) - max(f[3], start)
    _, length, pitch, start, _ = max((f for f in fits if overlap(f) > 0.5 * length / PX), key=lambda f: (f[1], f[0]))
    return S[start], length, pitch


def bus_stops(platforms, kerbs, room, crossings):
    """The zigzags at the platforms [(id, (e, n))] as [(polygon, platform id, from a standing bus's
    front to the field's end ahead, m)], none across a crossing's stripes."""
    tree = shapely.STRtree(kerbs)
    found = []
    for _, at in platforms:
        for kerb, s, side in stop_kerbs(at, kerbs, tree, room):
            if (field := find_zigzag(kerb, s, side)) is None:
                continue
            start, length, pitch = field
            ends, v = kerb_frame(kerb, np.array([start - 8, start, start + length, start + length + 8]), side)
            # in a bay the kerb before and after it is further out into the street than the field's
            chord = (ends[2] - ends[1])[::-1] * [-1, 1]
            out = chord / np.linalg.norm(chord) * np.sign(chord @ v[1])
            if all((q - ends[1]) @ out > BAY for q in ends[::3]):
                continue
            # each corner on the kerb, which may bend: between them a chord; cut to the field, 2.50 m
            # out and as long as it is (the line's mitres and caps reach past)
            line = zigzag(length, pitch)
            base, normal = kerb_frame(kerb, start + line[:, 0], side)
            centre = shapely.LineString(base + line[:, 1:] * normal)
            edge, normal = kerb_frame(kerb, start + np.linspace(0, length, math.ceil(length) + 1), side)
            field = shapely.Polygon(np.vstack([edge, (edge + normal * ZIGZAG_HIGH)[::-1]])).buffer(0)
            band = shapely.intersection(shapely.buffer(centre, ZIGZAG_LINE / 2, cap_style='flat', join_style='mitre'), field)
            painted = shapely.intersection(band, room)
            if (painted.area < ON_STREET * band.area or band.intersects(crossings)
                    or any(shapely.intersection(band, f[0]).area > 0.3 * band.area for f in found)):
                continue
            # its platform is the nearest (the other way's may be as near the one it was found from);
            # there a bus stands with its front BUS_AHEAD past the stop's place, the kerb on its
            # right, so going the way of the kerb's own direction where the street is on its left
            stop, p = min(platforms, key=lambda x: centre.distance(shapely.Point(x[1])))
            front = kerb.project(shapely.Point(p)) + side * BUS_AHEAD
            past = side * ((start + length if side > 0 else start) - front)
            if kerb.is_ring:   # the field and the platform either side of where the ring starts
                past = (past + kerb.length / 2) % kerb.length - kerb.length / 2
            found.append((painted, stop, round(past, 1)))
    return found


# ---- the squares ---------------------------------------------------------------------------------

def build_square(square, roads, platforms, approaches=()):
    """The square's markings: [{kind, paint, polygon: [outline, holes...] in LV95 m}], each in the
    square its middle is in."""
    e, n = square
    box = shapely.box(e * 1000, n * 1000, e * 1000 + 1000, n * 1000 + 1000)
    reach = (e * 1000 - MARGIN, n * 1000 - MARGIN, e * 1000 + 1000 + MARGIN, n * 1000 + 1000 + MARGIN)
    survey = list(survey_objects(reach, 'LCSF'))
    walk = union([r for k, r in survey if k in ('Trottoir', 'Verkehrsinsel')])
    room = shapely.difference(union([r for k, r in survey if k == 'Strasse_Weg']), walk)
    paved = shapely.difference(union([r for k, r in survey if k in PAVED]), walk)
    kerbs = shapely.boundary(walk)
    for g in (room, paved, kerbs):
        shapely.prepare(g)
    areas = [(colour, ring) for colour, rings in city_parking(reach) for ring in rings
             if box.contains(shapely.Polygon(ring).representative_point())]
    stripes = shapely.union_all([s for de in (-1, 0, 1) for dn in (-1, 0, 1) for s in read_crossings(f'{e + de}-{n + dn}')])
    # room for the line's half width and the cm the ground rounds to
    clear = shapely.difference(shapely.buffer(room, -.10), shapely.buffer(stripes, .5))
    shapely.prepare(clear)
    within = shapely.box(*reach)
    photo = SquarePhoto() if (roads or approaches) else None

    marks = [('parking', *m) for m in parking_lines(areas, kerbs, paved)]
    ap_marks = approach_markings(approaches, room, clear, box, photo=photo)
    marks += ap_marks
    avoid = [m[2] for m in ap_marks if m[0] != 'red lane']
    marks += lane_lines(roads, room, clear, within, box, photo=photo, avoid=avoid)

    ring = lambda r: [[round(x, 3), round(y, 3)] for x, y in r.coords[:-1]]
    polygons = lambda shape: [[ring(p.exterior)] + [ring(h) for h in p.interiors]
                              for p in shapely.get_parts(shape) if p.area > 1e-4]
    items = [{'kind': kind, 'paint': paint, 'polygon': polygon} for kind, paint, shape in marks for polygon in polygons(shape)]
    # along the street's edge: mostly a sidewalk's, but some streets have a strip of other ground
    # between; each with its platform and how far the field reaches past a standing bus's front
    zigzags = [z for z in bus_stops(platforms, shapely.get_parts(shapely.boundary(room)), room, stripes)
               if box.contains(z[0].centroid)]
    items += [{'kind': 'bus stop', 'paint': 'yellow', 'polygon': polygon, 'stop': stop, 'past front': past}
              for shape, stop, past in zigzags for polygon in polygons(shape)]
    return items, [(stop, past) for _, stop, past in zigzags]


def write_square(square, roads, platforms, approaches=()):
    items, zigzags = build_square(square, roads, platforms, approaches)
    name = '{}-{}'.format(*square)
    data = write_rows(TILES / 'markings' / f'{name}.json', items)
    count = lambda kind: sum(i['kind'] == kind for i in items)
    return name, {'parking lines': count('parking'), 'lane dashes': count('lane'), 'yield triangles': count('yield'),
                  'stop lines': count('stop'), 'bike boxes': count('bike box'), 'red lanes': count('red lane'),
                  'bus stops': len(zigzags), 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}, zigzags


def platforms(gtfs):
    """The timetable's platforms (stops.txt's stops, not their stations), as [(id, (e, n))], and the
    feed's version."""
    with zipfile.ZipFile(gtfs) as z:
        version = next(table(z, 'feed_info.txt'))['feed_version']
        return [(r['stop_id'], to_lv95(float(r['stop_lat']), float(r['stop_lon'])))
                for r in table(z, 'stops.txt') if r.get('location_type', '') in ('', '0')], version


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--gtfs', type=Path, help="the timetable's GTFS zip (default: the newest, downloaded as source/transit.py does)")
    parser.add_argument('--jobs', type=int, default=os.cpu_count())
    args, chosen, whole = squares_asked(parser)
    have = {p.stem for p in (TILES / 'crossings').glob('*.json')}
    if lacking := [f'{e}-{n}' for e, n in chosen if f'{e}-{n}' not in have]:
        print(f'warning: no crossings for {len(lacking)} of the squares ({", ".join(lacking[:5])}): the lane '
              'lines are painted through their stripes; make them first with source/swisscrossings.py', file=sys.stderr)
    gtfs = args.gtfs or download()
    if not gtfs.exists():
        sys.exit(f'no timetable at {gtfs}')
    stops, version = platforms(gtfs)
    if (used := read_index().get('transit', {}).get('squares', {}).get('all', {}).get('feed')) not in (None, version):
        print(f'warning: the bus stops are of the timetable {version} ({gtfs.name}), tiles/made/transit.bin of {used}: '
              'where a stop moved, the buses stand elsewhere than its zigzag', file=sys.stderr)
    nodes, tagged, ways = read_highways()
    roads = []
    for _, tags, ids in ways:
        if tags.get('highway') in ROADS and (lanes := layout(tags)):
            if len(line := [nodes[i] for i in ids if i in nodes]) >= 2:
                roads.append((shapely.LineString(line), lanes))
    tree = shapely.STRtree([line for line, _ in roads])
    approaches = extract_approaches(nodes, tagged, ways)
    ap_tree = shapely.STRtree([shapely.Point(a['point']) for a in approaches]) if approaches else None
    (TILES / 'markings').mkdir(parents=True, exist_ok=True)
    if whole:
        for old in (TILES / 'markings').glob('*.json'):
            if tuple(map(int, old.stem.split('-'))) not in chosen:
                old.unlink()
    done, past = {}, []
    with ProcessPoolExecutor(args.jobs) as pool:
        pending = []
        for e, n in sorted(chosen):
            reach = (e * 1000 - MARGIN, n * 1000 - MARGIN, e * 1000 + 1000 + MARGIN, n * 1000 + 1000 + MARGIN)
            reach_box = shapely.box(*reach)
            near = tree.query(reach_box)
            near_ap = [approaches[i] for i in ap_tree.query(reach_box)] if ap_tree is not None else []
            # the platforms whose zigzag's middle can be in the square (STOP_ALONG of it, within MARGIN)
            around = [(i, p) for i, p in stops if reach[0] <= p[0] <= reach[2] and reach[1] <= p[1] <= reach[3]]
            pending.append(pool.submit(write_square, (e, n), [roads[i] for i in near], around, near_ap))
        for job in as_completed(pending):
            name, entry, fronts = job.result()
            done[name] = entry
            past += fronts
            print(f'{name}: {entry["parking lines"]} parking, {entry["lane dashes"]} lane, '
                  f'{entry["yield triangles"]} yield, {entry["stop lines"]} stop, '
                  f'{entry["bike boxes"]} bike box, {entry["red lanes"]} red, {entry["bus stops"]} bus',
                  file=sys.stderr)
    write_index('markings', done, {'sources': SOURCES, 'timetable': version}, replace=whole)
    print(f'{sum(d["parking lines"] for d in done.values())} parking lines, '
          f'{sum(d["lane dashes"] for d in done.values())} lane lines, '
          f'{sum(d["yield triangles"] for d in done.values())} yield triangles, '
          f'{sum(d["stop lines"] for d in done.values())} stop lines, '
          f'{sum(d["bike boxes"] for d in done.values())} bike boxes, '
          f'{sum(d["red lanes"] for d in done.values())} red lane strips, '
          f'{len(past)} bus stops\' zigzags', file=sys.stderr)
    if past:
        # where the buses stand (source/transit.py): the zigzag should reach just past the front
        p = np.array([d for _, d in past])
        print(f'the field ends {np.median(p):+.1f} m past a standing bus\'s front (median; 10% {np.percentile(p, 10):+.1f}, '
              f'90% {np.percentile(p, 90):+.1f}), from where the timetable places the stop', file=sys.stderr)
    # the ground paints them into its triangles, its own square's and those reaching in
    print('now make the ground of these squares again (source/swissground.py) and of those round them '
          'that the changed markings reach into', file=sys.stderr)


if __name__ == '__main__':
    main()
