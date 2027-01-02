"""The paint on the city's streets other than the zebra crossings, into tiles/markings/: one file for
each square of 1 km with the lines of the parking spaces, the lane lines (car, bike and bus), red
bike lane surfaces, yield triangles (Wartelinien / Haifischzähne), stop lines, bike boxes
(Velosäcke) and bus stops' zigzags whose middle is in it (written by `write_square`), and its line
in tiles/index.json. swissground.py paints them onto the ground as covers of their own, as the
crossings, so build them first.

    nix develop -c python3 source/bernmarkings.py --bfs 351
    nix develop -c python3 source/bernmarkings.py 2600-1200 2601-1201

The same rules for every street in the city:

1. Parking spaces: the city of Bern's register of public parking spaces (Parkplätze öffentlich,
   map.bern.ch) has the outline of each marked area, approximate (most are `Lage: ungenau`). A 10 cm
   line round it (the usual, not measured): white, blue in the blue zone, yellow for spaces kept
   for some vehicles or people (signal ordinance SSV, art. 79). The register has only the
   number of spaces in a row, no lines between them. In rows along the street the photo mostly
   shows none; between cars side by side it does, so there they are spread evenly between the
   row's ends (space_lines). The outlines have small
   kinks where they were traced along the kerb; painted lines are straight, so every corner within
   30 cm of a straight line goes. No line runs along the kerb or a wall: a side within 50 cm of a
   sidewalk's or island's edge, or of where the paved ground ends, over most of its length is left out. Painted on the street and on other paved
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
   art. 74a para. 4 / normalie 2.10.9); a bike lane's border is yellow (3 m dashes with 3 m gaps).
   15 cm for bike lanes, 20 cm for bus lanes (Normalien 2.10.10 and 2.10.9), else 12 cm (estimated).
   Where the aerial photo (SWISSIMAGE, 50 cm/px square sheets) shows red
   asphalt paint (RAL 3020, normalie 2.10.10) at nine or more metre samples along a bike lane,
   paint that stretch inside the lane. Bridge gaps of up to six metres between red samples.
   In streets with trams the lines go by the tracks (on_tracks): with one lane
   each way the divider is midway between the two tracks, and a line that would lie on a track goes beside its
   nearer rail, or is left out where that is over 60 cm away. No lane line is painted across a rail.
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
5. Yield triangles (Wartelinien, SSV 6.13, Bern normalie 2.10.11): look near OpenStreetMap's
   give_way nodes and roundabout entries for four or more compact patches in a row in SWISSIMAGE
   (10 cm/px). Check the spacing and which way they taper. Place regular teeth along the fitted
   line, pointing back down the approach (50 cm base, 60 cm height, 25 cm gap, half size and
   yellow on cycleways). Allow one missing tooth. Leave out unconfirmed rows. Align nearly
   parallel rows with the stripe ends of a nearby zebra within 15 cm of the measured fit.
6. Stop lines (Haltelinien, SSV 6.10): a 50 cm white bar (Normalien 2.10.11, 2.10.15) along a broad
   transverse stripe in the
   photo near a stop or single-approach traffic signal. Thin lane lines are removed before fitting.
7. Bike boxes (Velosäcke, cycleway=asl, normalie 2.10.16): require a yellow front stripe and a
   parallel white stop line 2–6 m behind it. Use the measured spans, a 50 cm yellow line and
   the same white bar as above. Keep a lone confirmed rear stop bar. Fill only where the photo
   shows red. Keep lane lines outside the entire box. Resolve overlapping approaches across ways before assigning them to squares.
8. The motorway, expressways and their ramps: motorway.py's lane and edge lines, hatching and arrows, where the laser
   scan shows the lines; edge lines stop at the streets the ramps come from and go into.
9. On bridges, whose streets the survey doesn't have: rule 2's lane lines from kerb to kerb as the scan shows
   them (bridge_lanes.py). A marking on a bridge's deck has the `height` in m it lies at; the ground leaves it out and the
   build paints it on the deck. Red bike lanes, stop lines and crossings aren't painted on decks.

OpenStreetMap is read from osm.py's extract, as for swisscrossings.py; the streets and sidewalks are
the cadastral survey's, as for the ground. Downloads are kept in ~/.cache/bern-3d/downloads."""
import argparse, collections, hashlib, itertools, json, math, os, subprocess, sys, tempfile, zipfile
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import shapely
from scipy import ndimage
from shapely.ops import split, substring

import bridge_lanes
import motorway
import road_scan
from street_paint import PAVED, read_crossings
from ground_walls import surveyed
from survey import SOURCE as SURVEY, objects as survey_objects
from swissbuildings import PHOTO as SQUARE_PHOTO, PHOTO_SIZE as SQUARE_PHOTO_SIZE
from rail_heights import in_street
from swissdata import TILES, fetch, read_index, read_png, squares_asked, to_lv95, union, write_index, write_rows
from tram_tracks import network
from transit_network import FILE as TRACKS
from transit_gtfs import SOURCE as TIMETABLE, download, table
from swisscrossings import LEVELS, MARGIN, PHOTO, ROADS, PX, read_highways

PARKING_LINE = 0.10   # m, the usual width
KERB = 0.5            # m: a parking space's side this close to a sidewalk's or the paved ground's edge runs along it
STRAIGHT = 0.3        # m: a corner of a parking space this close to a straight line isn't painted
SPACE_WIDTH = 2.1, 3.7   # m, of a space beside others, square to its lines (nearly all 2.3 to 2.6; for the disabled 3.5)
SPACE_LENGTH = 3.8, 7.0  # m, of the line between two spaces
SPACE_USUAL = 5.0     # m, that length in most of the register's rows
SPACE_CLEAR = 0.25    # m: lengths this alike don't tell which way round two spaces are
DOUBLE_ROW, DOUBLE_DEEP = 7.4, 11.0   # m: an area this deep is two rows back to back
END_DEPTH = 0.5       # of a row's depth, what a side of its outline goes over at least to be one of its ends
LANE_LINE = 0.12      # m, an estimate
BIKE_LINE = .15       # m, normalie 2.10.10
BUS_LINE = .20        # m, normalie 2.10.9
BIKE_WIDTH = 1.6      # m, assumed
DASH = 3              # m of paint, then GAP m clear (BIKE_GAP for a bike lane)
GAP, BIKE_GAP = 6, 3
RED_MIN_RUN = 9       # confirmed metre samples: discard cars and isolated short patches
RED_CLOSE = 6         # m: bridge a car or its shadow between confirmed red patches
GAUGE = 1.0           # m between the rails of a tram's track
RAIL_CLEAR = 0.15     # m from a rail to a line beside it, an estimate
TRACK_OFF = 0.6       # m: a line further than this from its place beside a track is left out
TRACK_MIDDLE = 2.0    # m: how far the middle of two tracks may be from the street's (1.75 at most in Bern)
TRACKS_APART = 2.0, 5.5   # m between the middles of two tracks side by side (just over 4.5 in places)
ACROSS_TRACK = math.sin(math.radians(20))   # a track that turns no more than this from the road goes along it
TRACK_BLEND = 11      # m over which the divider comes to the middle of two tracks
KINK = 0.35           # m aside from one metre to the next: more is not one line
YIELD_BASE = 0.50     # m: SN 640 850 / SSV 6.13 carriageway yield triangle base
YIELD_HEIGHT = 0.60   # m: carriageway yield triangle height
YIELD_GAP = 0.25      # m: gap between carriageway yield triangles
BIKE_YIELD_BASE = 0.25
BIKE_YIELD_HEIGHT = 0.30
BIKE_YIELD_GAP = 0.125
STOP_LINE = 0.50      # m: SN 640 850 / SSV 6.10 stop bar width
ASL_FRONT = 0.50      # m: yellow front bar width of a bike box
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
    'swissSURFACE3D (the motorway\'s paint, the kerbs on bridges)': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d', 'licence': '© swisstopo, open geodata'},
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
    ...], number of spaces): the outlines of the marked areas."""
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
            yield colour, [[tuple(p[:2]) for p in ring] for ring in f['geometry']['rings']], f['attributes']['Anzahl_parkfelder'] or 0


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

def _between(ring, spaces):
    """space_lines() for one row, lying along x."""
    if spaces < 2 or len(ring) < 4 or not (row := shapely.Polygon(ring)).is_valid:
        return []
    at = shapely.get_coordinates(row)
    depth, middle = row.area / np.ptp(at[:, 0]), (at[:, 1].min() + at[:, 1].max()) / 2
    # the row's two ends, as (where at mid-depth, slant)
    ends = []
    for a, (u, v) in zip(at, np.diff(at, axis=0)):
        if abs(v) >= END_DEPTH * depth:
            ends.append((a[0] + u / v * (middle - a[1]), u / v))
    if len(ends) != 2:
        return []
    (start, slant), (stop, other) = sorted(ends)
    width = (stop - start) / spaces * math.cos(math.atan((slant + other) / 2))
    if not SPACE_WIDTH[0] <= width <= SPACE_WIDTH[1]:
        return []
    lines = []
    for k in range(1, spaces):
        foot, s = start + (stop - start) * k / spaces, slant + (other - slant) * k / spaces
        reach = [(foot + s * v, middle + v) for v in (-2 * depth, 2 * depth)]
        lines.append(shapely.intersection(shapely.LineString(reach), row))
    # the middle one of their lengths, as a row can taper
    usual = SPACE_LENGTH[0] <= np.median(shapely.length(lines)) <= SPACE_LENGTH[1]
    return lines if usual and all(l.geom_type == 'LineString' for l in lines) else []


def _back_to_back(row, spaces):
    """space_lines() for two rows along x with a line between them, along the middle of the area (y = 0)."""
    middle = shapely.LineString([(-1000, 0), (1000, 0)])
    # the two largest parts: where one row reaches further than the other, the middle can leave slivers
    *rest, one, two = sorted(split(row, middle).geoms, key=shapely.area)
    if any(r.area >= SPACE_WIDTH[0] * SPACE_LENGTH[0] for r in rest):   # room for a space: more than two rows
        return []
    rows = one, two
    first = round(spaces * rows[0].area / (rows[0].area + rows[1].area))
    found = [_between(straight(r.exterior.coords, STRAIGHT), n) for r, n in zip(rows, (first, spaces - first))]
    # in pieces where it runs along the outline or meets a step in it; a bit past the shorter row's end isn't between two
    pieces = [g for g in shapely.get_parts(shapely.intersection(middle, row)) if g.length > SPACE_WIDTH[0]]
    return found[0] + found[1] + pieces if all(found) else []


def space_lines(ring, spaces, edges):
    """The lines between the cars of an area (its outline, straight()'s) whose `spaces` are side by side, square to
    the row or slanted: evenly spaced from one end of the row to the other and turning from the one's direction to the
    other's; with two rows back to back, also the line between them. None where the outline and the number don't
    give usual spaces, as in a row along the street. `edges`: of the paved ground."""
    if not (area := shapely.Polygon(ring)).is_valid:
        return []
    corners = shapely.get_coordinates(shapely.minimum_rotated_rectangle(area))
    centre = corners[:4].mean(0)
    size = np.linalg.norm(np.diff(corners[:3], axis=0), axis=1)
    ways = []   # with the row along either side of the area, as a few spaces can be deeper than they are wide together
    for k, depth in enumerate(size[::-1]):
        x, y = (corners[k + 1] - corners[k]) / size[k]
        axes = np.array([(x, y), (-y, x)])
        turned = (np.asarray(ring) - centre) @ axes.T
        lines = (_between(turned, spaces) if depth < DOUBLE_ROW
                 else _back_to_back(shapely.Polygon(turned), spaces) if depth < DOUBLE_DEEP else [])
        if lines:
            back = shapely.distance(shapely.points([(0, -depth / 2), (0, depth / 2)] @ axes + centre), edges).min()
            ways.append((abs(lines[0].length - SPACE_USUAL), back,
                         [shapely.transform(l, lambda p: p @ axes + centre) for l in lines]))
    if not ways:
        return []
    # where both give usual spaces, the one with their length nearer the usual, or where that hardly tells, with its
    # back nearer the edge of the paved ground
    alike = abs(ways[0][0] - ways[-1][0]) < SPACE_CLEAR
    return min(ways, key=lambda w: w[1 if alike else 0])[2]


def parking_lines(areas, kerbs, room):
    """The lines round the parking areas (colour, ring, number of spaces) and between their spaces, as
    [(paint, polygon)]: each a band, but for the sides along the kerb or a wall (`kerbs`, the edges of the
    sidewalks, the islands and all paved ground), cut to the paved ground (`room`)."""
    out, edges = [], shapely.boundary(room)
    shapely.prepare(edges)
    for colour, ring, spaces in areas:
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
        # not the stubs left where the survey has most of a line off the paved ground
        sides += [l for l in space_lines(ring, spaces, edges) if shapely.intersection(l, room).length > l.length / 2]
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
    dict(n, left, right, bus_lanes, dividers, each way) where `bus_lanes` has length `n` (right->left) and
    `dividers` has length `n - 1` of (colour, solid) for internal lane boundaries i=1..n-1;
    `each way`: whether it is one lane each way."""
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
        r_forbid = r_chg in (('no', 'not_left', 'only_right') if (i - 1) < nf else ('no', 'not_right', 'only_left'))
        l_forbid = l_chg in (('no', 'not_right', 'only_left') if i < nf else ('no', 'not_left', 'only_right'))
        r_allow = r_chg in (('yes', 'only_left', 'not_right') if (i - 1) < nf else ('yes', 'only_right', 'not_left'))
        l_allow = l_chg in (('yes', 'only_right', 'not_left') if i < nf else ('yes', 'only_left', 'not_right'))
        if r_forbid or l_forbid:
            solid = True
        elif (r_bus != l_bus) and not (r_allow and l_allow):
            # Dedicated bus lane separated from regular traffic: solid yellow (normalie 2.10.5)
            solid = True
        else:
            solid = False
        dividers.append((colour, solid))
    return {'n': n, 'left': left, 'right': right, 'bus_lanes': bus_lanes, 'dividers': tuple(dividers),
            'each way': n == 2 and nf == 1}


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
                # A kerb turning out into a junction can still be close to the last
                # sample. Stop before the resulting lateral kink in the divider.
                if not run or (np.linalg.norm(edges - run[-1], axis=1).max() < 1.25
                               and np.max(abs((edges - run[-1]) @ u)) < KINK):
                    run.append(edges)
                    kerbs_run.append(k_edges)
                    at.append(d)
                    continue
        if len(run) >= 4:
            yield np.array(at), np.array(run), np.array(kerbs_run)
        run, kerbs_run, at = [], [], []
    if len(run) >= 4:
        yield np.array(at), np.array(run), np.array(kerbs_run)


def street_tracks():
    """The middles of the trams' tracks in the street, as lines, where the rails are drawn (swissrails.py)."""
    nodes, ways, *_ = network()
    lines = [[nodes[i] for i in ids if i in nodes] for tags, ids in ways.values()
             if tags.get('railway') == 'tram' and in_street(tags) and tags.get('tunnel') != 'yes']
    return [shapely.LineString(line) for line in lines if len(line) >= 2]


def tracks_across(edges, tracks):
    """The tracks along a road at each of its cross-sections (sections()), as [[m from the right motor edge, ...],
    ...] from right to left."""
    found = [[] for _ in edges]
    span = edges[:, 1] - edges[:, 0]
    across = span / np.linalg.norm(span, axis=1)[:, None]
    # a little past the edges: a track beside them reaches in
    cuts = shapely.linestrings(np.stack([edges[:, 0] - across, edges[:, 1] + across], axis=1))
    for t, k in shapely.STRtree(cuts).query(tracks, predicate='intersects').T:
        for p in shapely.get_coordinates(shapely.intersection(cuts[k], tracks[t])):
            s = tracks[t].project(shapely.Point(p))
            a, b = shapely.get_coordinates(shapely.line_interpolate_point(tracks[t], [max(s - 1, 0), s + 1]))
            if abs((b - a) @ across[k]) <= ACROSS_TRACK * np.linalg.norm(b - a):
                found[k].append((p - edges[k, 0]) @ across[k])
    return [sorted(f) for f in found]


def on_tracks(place, beside, span, width, middle):
    """The places of a line (m from the right motor edge, one for each cross-section, `span` m wide) by the tracks
    there (tracks_across()), NaN where it can't be: with `middle`, midway between two tracks, and never on a track.
    Each from what is within some metres of it, so that two squares have a line the same."""
    if middle:
        off = np.zeros(len(place))
        for k, tracks in enumerate(beside):
            tracks = [at for at in tracks if 0 <= at <= span[k]]
            # at a crossover others lie between the two
            if tracks and TRACKS_APART[0] <= tracks[-1] - tracks[0] <= TRACKS_APART[1]:
                between = (tracks[0] + tracks[-1]) / 2 - place[k]
                off[k] = between if abs(between) <= TRACK_MIDDLE else 0
        place = place + ndimage.uniform_filter1d(off, TRACK_BLEND, mode='nearest')
    out = place.copy()
    reach = GAUGE / 2 + RAIL_CLEAR + width / 2
    for k, tracks in enumerate(beside):
        taken = [(at - reach, at + reach) for at in tracks]
        if any(lo < place[k] < hi for lo, hi in taken):
            free = [x for ends in taken for x in ends if not any(lo < x < hi for lo, hi in taken)]
            best = min(free, key=lambda x: abs(x - place[k]))
            out[k] = best if abs(best - place[k]) <= TRACK_OFF else np.nan
    return out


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
    if hit.sum() < RED_MIN_RUN:
        return []
    # Closing with a zero border eats the ends of every way (even a completely red one).
    # Split only at long gaps and count the observed samples, not the holes filled in.
    hits = np.flatnonzero(hit)
    out = []
    for idx in np.split(hits, np.flatnonzero(np.diff(hits) > RED_CLOSE + 1) + 1):
        if len(idx) < RED_MIN_RUN:
            continue
        i0, i1 = int(idx[0]), int(idx[-1])
        # Inset slightly from the lane border lines so red paint doesn't overlap white/yellow lines
        a_pts = edge_a[i0:i1 + 1]
        b_pts = edge_b[i0:i1 + 1]
        span = b_pts - a_pts
        w = np.linalg.norm(span, axis=1, keepdims=True)
        u = span / np.maximum(w, 1e-6)
        inset = BIKE_LINE / 2 + 0.02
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


def rhythm(length, gap, goes_on):
    """(where a road's first dash starts, how far apart they start): from its start on, or with half a `gap` left at its start and its end
    where another road `goes_on` from there, whose own dashes do the same. The `length` is with the JOINT at these ends."""
    period = DASH + gap
    if all(goes_on):
        period = (length - 2 * bridge_lanes.JOINT) / max(1, round((length - 2 * bridge_lanes.JOINT) / period))
    half = bridge_lanes.JOINT + (period - DASH) / 2
    return (half if goes_on[0] else (length - half - DASH) % period if goes_on[1] else 0), period


def painted_line(at, corners, width, solid, dashes, clear, cut, box):
    """The paint of a lane line through `corners`, `at` m along its road: solid, or `dashes`: (where the first starts, how far apart they start)."""
    path = shapely.LineString(corners).simplify(.08)
    if path.length < 1.0:
        return []
    if solid:
        # Solid line: clip cleanly to box so both sides of a square border match
        band = shapely.buffer(path, width / 2, cap_style='flat')
        painted = cut(shapely.intersection(shapely.intersection(band, clear), box))
        return [painted] if not painted.is_empty and painted.area > 0.05 else []
    # Dashes counted along the whole way, so that they are where they are
    # whichever square the run is cut to
    out = []
    first, period = dashes
    along = np.r_[0, np.cumsum(np.linalg.norm(np.diff(corners, axis=0), axis=1))]
    along *= path.length / along[-1]
    for start in np.arange(first + math.ceil((at[0] - first) / period) * period, at[-1] - DASH + 1e-9, period):
        dash = substring(path, *np.interp([start, start + DASH], at, along))
        if clear.covers(dash):
            band = shapely.buffer(dash, width / 2, cap_style='flat')
            out += [poly for poly in shapely.get_parts(cut(band))
                    if poly.area >= width and box.contains(poly.representative_point())]
    return out


def lane_lines(roads, room, clear, within, box, photo=None, avoid=(), tracks=()):
    """The lane lines (dashed and solid, white and yellow) and confirmed red bike lane surfaces
    of `roads` [(line, layout)], as [(kind, paint, polygon)]. `avoid`, if given, is a sequence of
    approach footprints (stop/yield lines, bike boxes) that lane lines keep clear of. `tracks`: street_tracks().
    A layout's `deck`: where the road is on a bridge, over the ground that is painted; `goes on`: whether another one does at its
    start, and at its end."""
    out = []
    tracks = np.array(tracks, object)
    rails = shapely.union_all([track.offset_curve(side * GAUGE / 2) for track in tracks for side in (1, -1)])
    bare = shapely.difference(clear, shapely.buffer(rails, RAIL_CLEAR / 2, cap_style='flat'))
    shapely.prepare(bare)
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
        dividers = lay['dividers']
        for at, edges, kerbs in sections(line, room, n, left, right, within):
            # 1. Lane divider lines (bike borders i=0,n and internal dividers i=1..n-1)
            span = np.linalg.norm(edges[:, 1] - edges[:, 0], axis=1)
            beside = tracks_across(edges, tracks)
            for i in range(0 if right else 1, n + 1 if left else n):
                bike = i in (0, n)
                if bike:
                    colour, solid = 'yellow', False
                else:
                    colour, solid = dividers[i - 1]
                width = BIKE_LINE if bike else BUS_LINE if colour == 'yellow' else LANE_LINE
                dashes = rhythm(line.length, BIKE_GAP if bike else GAP, lay.get('goes on', (False, False)))
                even = span * i / n
                place = on_tracks(even, beside, span, width, lay['each way'] and not bike)
                line_at = edges[:, 0] + (edges[:, 1] - edges[:, 0]) * (place / span)[:, None]
                # in pieces, where the tracks leave it no place or it would jump from one side of a track to the other
                moved = np.abs(np.diff(place - even))
                breaks = np.flatnonzero(~(moved < KINK)) + 1
                for piece in np.split(np.arange(len(at)), breaks):
                    if len(piece) > 1:
                        for poly in painted_line(at[piece], line_at[piece], width, solid, dashes, bare, cut_avoid, box):
                            beside_deck = shapely.difference(poly, lay['deck']) if 'deck' in lay else poly
                            if whole_dash(poly, beside_deck.area):
                                out.append(('lane', colour, beside_deck))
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


def _walk_to_junction(nds, idx, step, nodes, node_ways, rb_nodes, limit=45.0):
    """Walk from `idx` along `nds` in `step` (+1/-1) until hitting a junction node (shared by >=2
    road ways or on a roundabout) within `limit` m. Returns (distance, junction_nid) or None."""
    d, k = 0.0, idx
    while 0 <= k + step < len(nds):
        a, b = nodes.get(nds[k]), nodes.get(nds[k + step])
        if a is None or b is None:
            return None
        d += math.hypot(b[0] - a[0], b[1] - a[1])
        if d > limit:
            break
        k += step
        nid = nds[k]
        if len(node_ways.get(nid, ())) >= 2 or nid in rb_nodes:
            return d, nid
    return None


def extract_approaches(nodes, tagged, ways):
    """Extract deterministic junction-approach candidates from OSM:
    yield triangles (`give_way`, `roundabout_yield`), stop lines (`stop`, `traffic_signals`) and
    bike boxes (`asl`). Each item is a dict with `kind`, `point`, `line`, `s`, `sign`, `tags`,
    `is_cycle`."""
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
        _, nds = (cycle_ways if is_cycle else road_ways)[wid]
        d = ntags.get('direction')
        oneway = tags.get('oneway')
        if d in ('forward', 'backward'):
            return 1 if d == 'forward' else -1
        if oneway in ('yes', '-1'):
            return 1 if oneway == 'yes' else -1
        nearby = [(junction[0], step) for step in (-1, 1)
                  if (junction := _walk_to_junction(nds, idx, step, nodes, node_ways, rb_nodes))]
        return min(nearby)[1] if nearby else None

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
            sign = resolve_direction(wid, idx, tags, ntags)
            if sign is None:
                continue
            kind = 'asl' if is_asl else hw
            approaches.append({'kind': kind, 'point': nodes[nid], 'line': line, 's': s, 'sign': sign,
                               'tags': tags, 'is_cycle': False, 'wid': wid})
            by_way[wid].append((kind, s))
        elif not ws and hw == 'give_way':
            cs = node_cycles.get(nid, ())
            if len(cs) == 1:
                wid, idx = cs[0]
                tags, nds = cycle_ways[wid]
                line, s = way_line_and_s(nds, idx)
                if line is None:
                    continue
                sign = resolve_direction(wid, idx, tags, ntags, is_cycle=True)
                if sign is None:
                    continue
                approaches.append({'kind': 'give_way', 'point': nodes[nid], 'line': line, 's': s, 'sign': sign,
                                   'tags': tags, 'is_cycle': True, 'wid': wid})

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
            for sign in dirs:
                if (wid, idx, sign) in seen_rb:
                    continue
                seen_rb.add((wid, idx, sign))
                # Deduplicate against explicit give_way already on this approach arm
                if any(k == 'give_way' and abs(os_ - s) < 18.0 for k, os_ in by_way[wid]):
                    continue
                approaches.append({'kind': 'roundabout_yield', 'point': nodes[nid], 'line': line, 's': s, 'sign': sign,
                                   'tags': tags, 'is_cycle': False, 'wid': wid})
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
        sign = resolve_direction(wid, idx, tags, ntags)
        if sign is None:
            continue
        junc = _walk_to_junction(nds, idx, sign, nodes, node_ways, rb_nodes, limit=40.0)
        if junc is None:
            continue
        if any(abs(os_ - s) < 8.0 for _, os_ in by_way[wid]):
            continue
        approaches.append({'kind': 'signal_stop', 'point': nodes[nid], 'line': line, 's': s, 'sign': sign,
                           'tags': tags, 'is_cycle': False, 'wid': wid})
        by_way[wid].append(('signal_stop', s))

    return approaches


def _patches(mask, origin, minimum, maximum):
    """Connected paint pixels, relative to the OSM node, in metres east and north."""
    labels, _ = ndimage.label(mask, np.ones((3, 3)))
    sizes = np.bincount(labels.ravel())
    for k, sl in enumerate(ndimage.find_objects(labels), 1):
        if minimum <= sizes[k] <= maximum:
            y, x = np.nonzero(labels[sl] == k)
            yield origin + PX * np.column_stack((x + sl[1].start + .5, -y - sl[0].start - .5))


def _axis(points, left):
    """Principal axis of a patch or row, oriented from right to left."""
    u = np.linalg.eigh(np.cov(points.T))[1][:, -1]
    return u if u @ left > 0 else -u


def _rows(mask, origin, fwd, left, cycle):
    """Fit rows through compact patches. Check the pitch and taper so dashed lines do
    not turn into teeth. The row may be oblique, but the tips face the incoming lane."""
    base, height, gap = ((BIKE_YIELD_BASE, BIKE_YIELD_HEIGHT, BIKE_YIELD_GAP) if cycle else
                         (YIELD_BASE, YIELD_HEIGHT, YIELD_GAP))
    pitch = base + gap
    patches = [p for p in _patches(mask, origin, 3 if cycle else 8, 9 if cycle else 32)
               if np.linalg.norm(np.ptp(p, axis=0)) < 1.6 * height]
    if len(patches) < 4:
        return
    centres = np.array([p.mean(0) for p in patches])
    # Hypothesise a row from each pair of outer teeth. Allow one missing tooth.
    seen = set()
    for a in centres:
        delta = centres - a
        dist = np.linalg.norm(delta, axis=1)
        for j in np.flatnonzero((dist > 2.5 * pitch) & (dist < 14) & (delta @ left > .75 * dist)):
            u = delta[j] / dist[j]
            along = delta @ u
            off = delta @ np.array([u[1], -u[0]])
            ids = np.flatnonzero((abs(off) < .19 * pitch) & (along >= 0) & (along <= dist[j] + .01))
            if len(ids) < 4 or tuple(ids) in seen:
                continue
            seen.add(tuple(ids))
            steps = np.diff(np.sort(along[ids])) / pitch
            if np.count_nonzero(steps > 1.3) > 1 or np.any(abs(steps - np.clip(np.round(steps), 1, 2)) > .28):
                continue
            points = centres[ids]
            u = _axis(points, left)
            # A triangle is broader ahead of its centroid than behind it.
            taper = []
            for k in ids:
                d = patches[k] - centres[k]
                front = d @ np.array([u[1], -u[0]]) > 0
                side = d @ left
                taper.append(np.ptp(side[front]) - np.ptp(side[~front]) if front.any() and not front.all() else 0)
            if np.median(taper) < .12 * base:
                continue
            count = len(ids) + int(steps.max() > 1.3)
            centre = points.mean(0)
            centre += (np.min((points - centre) @ u) + np.max((points - centre) @ u)) / 2 * u
            marks = []
            for t in (np.arange(count) - (count - 1) / 2) * pitch:
                mid = centre + t * u + height / 3 * fwd
                tri = shapely.Polygon([mid - base / 2 * u, mid + base / 2 * u, mid - height * fwd])
                marks.append(('yield', 'yellow' if cycle else 'white', tri))
            yield len(ids), centre, marks


def _bars(mask, origin, left):
    """The core of a broad transverse stripe survives erosion, unlike lane borders
    and the thin lines joining a stop bar to other markings."""
    kernel = np.ones((3, 3), bool)
    core = ndimage.binary_erosion(ndimage.binary_closing(mask, kernel), kernel)
    for patch in _patches(core, origin, 22, 600):
        u = _axis(patch, left)
        if u @ left < .85:
            continue
        along = patch @ u
        v = np.array([u[1], -u[0]])
        depth = patch @ v
        length = np.ptp(along) + 3 * PX
        if not 2.1 <= length <= 12 or np.ptp(depth) > .6 or len(patch) * PX ** 2 < .11 * length:
            continue
        centre = (along.min() + along.max()) / 2 * u + np.median(depth) * v
        yield centre, u, length


def _stop_marks(white, yellow, origin, left, asl):
    def band(p, u, length, width):
        return shapely.LineString([p - length / 2 * u, p + length / 2 * u]).buffer(width / 2, cap_style='flat')

    fronts = list(_bars(yellow, origin, left)) if asl else []
    for p, u, length in _bars(white, origin, left):
        stop = ('stop', 'white', band(p, u, length, STOP_LINE))
        if not asl:
            yield length, p, [stop]
            continue
        # If the cycle stripe is hidden we can still place a measured car
        # stop behind the ASL node. Prefer the paired bars whenever available.
        if 2 <= -p @ np.array([u[1], -u[0]]) <= 6:
            yield 0, p, [stop]
        for q, axis, width in fronts:
            depth = (q - p) @ np.array([u[1], -u[0]])
            if (axis @ u > .98 and 2 <= depth <= 6 and
                    abs((q - p) @ u) < abs(width - length) / 2 + 1.0):
                yield min(width, length), q, [stop, ('bike box', 'yellow', band(q, u, width, ASL_FRONT))]


def _fit(ap, image, clear):
    line, s, sign = ap['line'], ap['s'], ap['sign']
    p = np.array(ap['point'])
    start = line.interpolate(np.clip(s - 4 * sign, 0, line.length))
    end = line.interpolate(np.clip(s + sign, 0, line.length))
    fwd = _unit(np.array(end.coords[0]) - start.coords[0])
    if fwd is None:
        return
    left = np.array([-fwd[1], fwd[0]])
    origin = np.array([image.e0, image.top]) - p
    rgb = image.rgb
    bright = rgb.mean(-1)
    white = ((bright > 110) & (bright > ndimage.uniform_filter(bright, 17) + 32)
             & (np.ptp(rgb, axis=-1) < 45) & ~image.paint)
    cycle = ap['is_cycle']
    if ap['kind'] in ('give_way', 'roundabout_yield'):
        candidates = _rows(image.paint if cycle else white, origin, fwd, left, cycle)
    else:
        candidates = _stop_marks(white, image.paint, origin, left, ap['kind'] == 'asl')
    oneway = cycle or ap['tags'].get('oneway') in ('yes', '-1')
    for score, centre, marks in candidates:
        across, ahead = centre @ left, centre @ fwd
        if abs(across + (0 if oneway else 2)) > 3 or not -8 < ahead < 4:
            continue
        shapes = [(k, c, shapely.transform(g, lambda xy: xy + p)) for k, c, g in marks]
        area = shapely.union_all([g for _, _, g in shapes]).convex_hull
        if clear.covers(area):
            yield score - .3 * np.linalg.norm(centre), shapes, area


def _align_row(marks, crossing_tree, clear):
    """Where the fitted bases already follow a zebra edge within the photo's
    resolution, share its exact angle. Bern 2.10.16 also shows a skew entry:
    the priority road sets the yield line there, not the pedestrian crossing."""
    bases = np.array([np.asarray(g.exterior.coords)[:2].mean(0) for _, _, g in marks])
    centre = bases.mean(0)
    span = bases[-1] - bases[0]
    u = _unit(span)
    # The short edges at the stripe ends follow the crossing even when its
    # long edges are oblique. Require agreement from at least two stripes.
    nearby = crossing_tree.query(shapely.Point(centre), predicate='dwithin', distance=7)
    edges = []
    for i in nearby:
        stripe = crossing_tree.geometries[i]
        if stripe.area < 1:
            continue
        for step in np.diff(np.asarray(stripe.exterior.coords), axis=0):
            length = np.linalg.norm(step)
            if .48 <= length <= .85 and abs(step @ u) > length * math.cos(math.radians(5)):
                edges.append(step / (step @ u))
                break
    if len(edges) < 2:
        return marks
    axis = _unit(np.median(edges, axis=0))
    # Keep the measured centre, pitch and approach vector. Never move the
    # outermost teeth by more than one and a half 10 cm pixels.
    shift = ((bases - centre) @ u)[:, None] * (axis - u)
    if np.linalg.norm(shift, axis=1).max() > 1.5 * PX:
        return marks
    aligned = []
    for (kind, colour, tri), p, d in zip(marks, bases, shift):
        a, b, tip = np.asarray(tri.exterior.coords)[:3]
        half = np.linalg.norm(b - a) / 2 * axis
        aligned.append((kind, colour, shapely.Polygon([p + d - half, p + d + half, tip + d])))
    return aligned if all(clear.covers(g) for _, _, g in aligned) else marks


def approach_markings(approaches, clear, box, photo, crossings=()):
    """Resolve competing ways before assigning ownership to a square. Keep the full
    footprints (including neighbours' and the space between bars) for lane clipping."""
    crossing_tree = shapely.STRtree(crossings)
    choices = []
    for ap in approaches:
        p = np.array(ap['point'])
        image = _MarkingPhoto([p - 2, p + 2])
        best = max(_fit(ap, image, clear), key=lambda fit: fit[0], default=None)
        if best:
            score, marks, area = best
            if marks[0][0] == 'yield' and len(crossing_tree):
                marks = _align_row(marks, crossing_tree, clear)
                area = shapely.union_all([g for _, _, g in marks]).convex_hull
            if clear.covers(area):
                choices.append((score, marks, area))
    out, avoid = [], []
    for _, marks, area in sorted(choices, key=lambda fit: (len(fit[1]) == 2, fit[0], fit[2].bounds), reverse=True):
        if any(area.distance(other) < 1.0 for other in avoid):
            continue
        avoid.append(area)
        e0, n0, e1, n1 = box.bounds
        cx, cy = area.centroid.x, area.centroid.y
        if not (e0 <= cx < e1 and n0 <= cy < n1):
            continue
        out.extend(marks)
        if marks[0][0] == 'stop' and len(marks) == 2:
            interior = area.buffer(-.52, join_style='mitre')
            x, y = np.mgrid[interior.bounds[0]:interior.bounds[2]:.5, interior.bounds[1]:interior.bounds[3]:.5]
            points = np.column_stack((x.ravel(), y.ravel()))
            red, lit = photo.sample_red(points[shapely.contains_xy(interior, *points.T)])
            if lit.sum() >= 10 and red.sum() >= .35 * lit.sum():
                out.append(('red lane', 'red', interior))
    return out, avoid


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


class _MarkingPhoto:
    """Same SWISSIMAGE 10 cm yellow/shade mask as swisscrossings.Photo, using fast _read_rgb."""

    def __init__(self, line):
        lo, hi = np.min(line, 0) - 8, np.max(line, 0) + 8
        self.e0, self.n0 = math.floor(lo[0]), math.floor(lo[1])
        w, h = round((math.ceil(hi[0]) - self.e0) / PX), round((math.ceil(hi[1]) - self.n0) / PX)
        path = fetch(PHOTO.format(self.e0, self.n0, self.e0 + w * PX, self.n0 + h * PX, w=w, h=h),
                     f'swissimage-{self.e0}-{self.n0}-{w}x{h}.png')
        # For small crops decoding in Python costs less than starting GDAL.
        if w * h <= 50000:
            _, _, rows = read_png(path)
            img = np.asarray(rows, float).reshape(h, w, 3)
        else:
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
    photo = _MarkingPhoto(points)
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

def axis_of(ids, nodes):
    """A way's axis, or None where less than two of its nodes are known."""
    corners = [nodes[i] for i in ids if i in nodes]
    return shapely.LineString(corners) if len(corners) > 1 else None


def on_bridge(tags):
    return tags.get('bridge', 'no') != 'no' and tags.get('highway') in ROADS and not motorway.its(tags)


def scanned_roads(nodes, ways, mapped):
    """The motorway's ways, the other streets on bridges, [(way, axis, level, layout)], and the Scan of both in the `mapped` squares."""
    motorways = motorway.read(nodes, ways)
    streets = [(way, axis, motorway.level(tags), lay) for way, tags, ids in ways
               if on_bridge(tags) and (lay := layout(tags)) and (axis := axis_of(ids, nodes))]
    # the extracts of the scan are kept by these lines, so always all of them
    return motorways, streets, road_scan.Scan(mapped, [shapely.LineString(w.corners) for w in motorways if not w.tunnel] + [axis for _, axis, _, _ in streets])


def scanned(nodes, ways, chosen, mapped, tracks):
    """The paint placed with the laser scan (rules 8 and 9), for the `chosen` squares and round them: [(kind, paint, polygon, its
    height on a deck or None for the ground)], and {way: the area of the bridge that an ordinary road is on}. The scan is read in
    all the `mapped` squares that these roads go through, so that it says the same whichever are chosen."""
    # a road just outside a square can have paint in it
    wanted = shapely.union_all([shapely.box(e * 1000, n * 1000, e * 1000 + 1000, n * 1000 + 1000) for e, n in chosen]).buffer(MARGIN)
    shapely.prepare(wanted)
    motorways, streets, scan = scanned_roads(nodes, ways, mapped)
    bridges = [(axis, motorway.level(tags)) for _, tags, ids in ways
               if tags.get('bridge', 'no') != 'no' and tags.get('highway') in ROADS and (axis := axis_of(ids, nodes))]
    tree = shapely.STRtree([axis for axis, _ in bridges])
    above = lambda axis, layer: [bridges[i][0] for i in tree.query(axis, 'intersects') if bridges[i][1] > layer]
    marks, on_deck, lanes = bridge_marks([s for s in bridge_lanes.joined(streets) if wanted.intersects(s[1])], above, scan, wanted, tracks)
    return motorway_marks(motorways, nodes, ways, above, scan, wanted, lanes) + marks, on_deck


def motorway_marks(motorways, nodes, ways, above, scan, wanted, lanes):
    """scanned()'s paint of the motorway; `above(axis, level)`: the axes of the bridges over a road; `lanes`: {way of a street on a
    bridge: its area from kerb to kerb}."""
    city = [w for w in motorways if wanted.intersects(shapely.LineString(w.p))]
    # all of them, as the dashes go on from way to way
    motorway.measure(motorways, scan)
    motorway.join(motorways)
    motorway.chain(motorways)
    # the other streets that the ramps come from and go into
    ends = {i for w in city for i in (w.ids[0], w.ids[-1])}
    streets = [(shapely.union(axis.buffer(max(2, int(tags['lanes']) if tags.get('lanes', '').isdigit() else 2) * 1.6, cap_style='flat'),
                              lanes.get(way, shapely.Polygon())), motorway.level(tags), ids)
               for way, tags, ids in ways if tags.get('highway') in ROADS and not motorway.its(tags) and not ends.isdisjoint(ids)
               and (axis := axis_of(ids, nodes))]
    deck_of, out = {}, []
    for w, kind, polygon in motorway.paint(city, scan, streets):
        if w not in deck_of:
            # a road often is on a deck that OpenStreetMap has no bridge for, or a shorter one
            axis = shapely.LineString(w.p)
            deck_of[w] = bridge_lanes.Deck(axis, scan.squares, above(axis, w.layer), None if w.bridge else shapely.LineString(w.with_neighbours()))
        ground, over = deck_of[w].split(polygon)
        out += [(kind, 'white', shape, z) for shape, z in [(ground, None), *over] if not shape.is_empty]
    return out


def bridge_marks(streets, above, scan, wanted, tracks):
    """scanned()'s paint of the other `streets` on bridges, [(ways, axis, level, layout)], and for each way the area of its bridge and that
    from kerb to kerb."""
    out, on_deck, lanes = [], {}, {}
    tracks = np.array(tracks, object)
    track_tree = shapely.STRtree(tracks)
    everywhere = shapely.box(*wanted.buffer(2000).bounds)
    for its_ways, axis, layer, lay in streets:
        over, kerbs = above(axis, layer), bridge_lanes.kerbs(lay, scan.road(axis))
        # the deck's model can go on past OpenStreetMap's bridge
        axis = bridge_lanes.longer(axis, lay['goes on'])
        deck = bridge_lanes.Deck(axis, scan.squares, over)
        if deck.heights is None:
            continue
        area = bridge_lanes.lanes_area(axis, *kerbs)
        for way in its_ways:
            on_deck[way], lanes[way] = deck.area, area
        for kind, colour, shape in lane_lines([(axis, lay)], area, area.buffer(-0.1), everywhere, everywhere, tracks=tracks[track_tree.query(area)]):
            painted = deck.split(shape)[1]
            if whole_dash(shape, sum(piece.area for piece, _ in painted)):
                out += [(kind, colour, piece, height) for piece, height in painted]
    return out, on_deck, lanes


def whole_dash(shape, left):
    """Whether a marking can be painted if this area is `left` of it: nearly all of it, unless it is longer than any dash, so an unbroken line."""
    return left > motorway.WHOLE * shape.area or shape.length / 2 > 1.1 * (DASH + BUS_LINE)


def build_square(square, roads, platforms, approaches, tracks, more):
    """The square's markings: [{kind, paint, polygon: [outline, holes...] in LV95 m}], each in the
    square its middle is in, those on a bridge's deck with its `height`. `more`: scanned()'s."""
    e, n = square
    box = shapely.box(e * 1000, n * 1000, e * 1000 + 1000, n * 1000 + 1000)
    reach = (e * 1000 - MARGIN, n * 1000 - MARGIN, e * 1000 + 1000 + MARGIN, n * 1000 + 1000 + MARGIN)
    survey = list(survey_objects(reach, 'LCSF'))
    walk = union([r for k, r in survey if k in ('Trottoir', 'Verkehrsinsel')])
    room = shapely.difference(union([r for k, r in survey if k == 'Strasse_Weg']), walk)
    # the survey's paved ground goes on under a wall
    walls = shapely.union_all([wall for wall, _ in surveyed(survey_objects(reach, 'SOSF'), survey_objects(reach, 'SOLI'))])
    paved = shapely.difference(union([r for k, r in survey if k in PAVED]), shapely.union(walk, walls))
    kerbs = shapely.union(shapely.boundary(walk), shapely.boundary(paved))
    for g in (room, paved, kerbs):
        shapely.prepare(g)
    areas = [(colour, ring, spaces) for colour, rings, spaces in city_parking(reach) for ring in rings
             if box.contains(shapely.Polygon(ring).representative_point())]
    crossings = [s for de in (-1, 0, 1) for dn in (-1, 0, 1) for s in read_crossings(f'{e + de}-{n + dn}')]
    stripes = shapely.union_all(crossings)
    # room for the line's half width and the cm the ground rounds to
    clear = shapely.difference(shapely.buffer(room, -.10), shapely.buffer(stripes, .5))
    shapely.prepare(clear)
    within = shapely.box(*reach)
    photo = SquarePhoto() if (roads or approaches) else None

    marks = [('parking', *m) for m in parking_lines(areas, kerbs, paved)]
    ap_marks, avoid = approach_markings(approaches, clear, box, photo, crossings)
    marks += ap_marks
    # along the street's edge: mostly a sidewalk's, but some streets have a strip of other ground
    # between; each with its platform and how far the field reaches past a standing bus's front
    fields = bus_stops(platforms, shapely.get_parts(shapely.boundary(room)), room, stripes)
    # A bike-lane dash across the open space between diagonals reads as
    # part of the zigzag. Reserve the whole field, including across tile edges.
    avoid.extend(shape.convex_hull for shape, _, _ in fields)
    zigzags = [z for z in fields if box.contains(z[0].centroid)]
    marks += lane_lines(roads, room, clear, within, box, photo=photo, avoid=avoid, tracks=tracks)
    items = pieces(marks)
    items += [{'kind': 'bus stop', 'paint': 'yellow', 'polygon': polygon, 'stop': stop, 'past front': past}
              for shape, stop, past in zigzags for polygon in polygons(shape)]
    items += placed(more, clear, avoid, box)
    return items, [(stop, past) for _, stop, past in zigzags]


def polygons(shape):
    ring = lambda r: [[round(x, 3), round(y, 3)] for x, y in r.coords[:-1]]
    return [[ring(p.exterior)] + [ring(h) for h in p.interiors] for p in shapely.get_parts(shape) if p.geom_type == 'Polygon' and p.area > 1e-4]


def pieces(marks):
    """The file's items for [(kind, paint, shape)]."""
    return [{'kind': kind, 'paint': paint, 'polygon': polygon} for kind, paint, shape in marks for polygon in polygons(shape)]


def placed(more, clear, avoid, box):
    """The file's items for scanned()'s paint whose middle is in a square, what is on the ground cut to the street that is `clear`
    and kept off `avoid`."""
    block = shapely.buffer(shapely.union_all(list(avoid)), 0.25, quad_segs=2)
    items = []
    for kind, paint, shape, height in more:
        if not box.contains(shape.centroid):
            continue
        if height is None:
            shape = shapely.difference(shapely.intersection(shape, clear), block)
        # the ground needs no corner every STEP m of a straight line
        parts = [(kind, paint, shapely.simplify(part, 0.01)) for part in shapely.get_parts(shape) if part.area > 0.02]
        items += [item | ({} if height is None else {'height': round(height, 1)}) for item in pieces(parts)]
    return items


def write_square(square, roads, platforms, approaches, tracks, more):
    items, zigzags = build_square(square, roads, platforms, approaches, tracks, more)
    name = '{}-{}'.format(*square)
    data = write_rows(TILES / 'markings' / f'{name}.json', items)
    count = lambda *kinds: sum(i['kind'] in kinds for i in items)
    return name, {'parking lines': count('parking'), 'lane dashes': count('lane', 'edge', 'arrow', 'hatching'), 'yield triangles': count('yield'),
                  'stop lines': count('stop'), 'bike boxes': count('bike box'), 'red lanes': count('red lane'), 'bus stops': len(zigzags),
                  'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}, zigzags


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
    if not TRACKS.exists():
        sys.exit(f'no {TRACKS}: make it first with source/transit_network.py')
    tracks = street_tracks()
    nodes, tagged, ways = read_highways()
    more, on_deck = scanned(nodes, ways, chosen, {tuple(map(int, s.split('-'))) for s in have} | set(chosen), tracks)
    roads = []
    for way, tags, ids in ways:
        if tags.get('highway') in ROADS and not motorway.its(tags) and (lanes := layout(tags)):
            if line := axis_of(ids, nodes):
                roads.append((line, lanes | ({'deck': on_deck[way]} if way in on_deck else {})))
    tree = shapely.STRtree([line for line, _ in roads])
    track_tree = shapely.STRtree(tracks)
    approaches = extract_approaches(nodes, tagged, ways)
    ap_tree = shapely.STRtree([shapely.Point(a['point']) for a in approaches]) if approaches else None
    more_tree = shapely.STRtree([shape for _, _, shape, _ in more])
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
            pending.append(pool.submit(write_square, (e, n), [roads[i] for i in near], around, near_ap,
                                       [tracks[i] for i in track_tree.query(reach_box)], [more[i] for i in more_tree.query(reach_box)]))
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
