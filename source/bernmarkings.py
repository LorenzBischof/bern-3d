"""The paint on the city's streets other than the zebra crossings, into tiles/markings/: one file for
each square of 1 km with the lines of the parking spaces, the lane lines and the bus stops' zigzags
whose middle is in it
(written by `write_square`), and its line in tiles/index.json. swissground.py paints them onto the
ground as covers of their own, as the crossings, so build them first.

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
2. Lanes: OpenStreetMap's lane count (`lanes`) and bike lanes (`cycleway*=lane`; on a one-way
   road a plain `cycleway=lane` is on the right), not in tunnels. Where: the survey's street edges,
   as an OpenStreetMap axis can be metres off: every metre along the road, the street across it
   from kerb to kerb (only the stretch the axis is on), 1.6 m for each bike lane and the rest
   shared by the motor lanes. A run of cross-sections ends where the width per lane is implausible
   or an edge turns away (a junction). The lines between the lanes are white, the centre line too;
   a bike lane's is yellow. Dashes of 3 m with 6 m between them, 3 m for a bike lane (Bern's
   normalie 2.10.2), counted from the start of the road's way, so that two squares agree; 12 cm
   wide (an estimate). Only whole dashes clear of sidewalks, islands and the crossings' stripes
   (tiles/crossings, so build those first). No stop lines, arrows, solid lines or red bus lanes.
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

OpenStreetMap is read from osm.py's extract, as for swisscrossings.py; the streets and sidewalks are the cadastral survey's, as for the ground.
Downloads are kept in ~/.cache/bern-3d/downloads."""
import argparse, hashlib, itertools, json, math, os, sys, zipfile
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np
import shapely
from scipy import ndimage
from shapely.ops import substring

from street_paint import PAVED, read_crossings
from survey import SOURCE as SURVEY, objects as survey_objects
from swissdata import TILES, fetch, read_index, squares_asked, to_lv95, union, write_index, write_rows
from transit_gtfs import SOURCE as TIMETABLE, download, table
from swisscrossings import MARGIN, ROADS, PX, Photo, read_highways

PARKING_LINE = 0.10   # m, the usual width
KERB = 0.5            # m: a parking space's side this close to a sidewalk's edge runs along the kerb
STRAIGHT = 0.3        # m: a corner of a parking space this close to a straight line isn't painted
LANE_LINE = 0.12      # m, an estimate
BIKE_WIDTH = 1.6      # m, assumed
DASH = 3              # m of paint, then GAP m clear (BIKE_GAP for a bike lane)
GAP, BIKE_GAP = 6, 3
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


# ---- lanes (rule 2) ------------------------------------------------------------------------------

def layout(tags):
    """(motor lanes, bus lanes included, a bike lane on the left, on the right in the way's order),
    or None for a road without lane lines."""
    if tags.get('tunnel', 'no') != 'no' or tags.get('lane_markings') == 'no':
        return None
    count = tags.get('lanes', '')
    if not count.isdigit():
        return None
    # A plain cycleway=lane on a one-way street runs on the right. Shared lanes and busways
    # have no separate bike lane; nor has a cyclestreet alone.
    def bike(side):
        default = tags.get('cycleway') if side == 'right' or tags.get('oneway') != 'yes' else None
        return tags.get('cycleway:' + side, tags.get('cycleway:both', default)) == 'lane'

    n, left, right = int(count), bike('left'), bike('right')
    if n > 1 or (n == 1 and (left or right)):
        return n, left, right


def sections(road, street, n, left, right, within):
    """Runs of plausible cross-sections a metre apart, as (distances along the road, [[right edge,
    left edge], ...]), where the road is `within` a box. Only the stretch of street containing the
    road's axis counts, even where there is another street beyond an island."""
    distances = np.arange(0, road.length + 1e-9, 1.0)
    points = lambda d: shapely.get_coordinates(shapely.line_interpolate_point(road, d))
    centres = points(distances)
    tangent = points(distances + 2) - points(np.maximum(0, distances - 2))
    normal = tangent[:, ::-1] * [-1, 1] / np.linalg.norm(tangent, axis=1)[:, None]
    inside = shapely.contains_xy(within, centres[:, 0], centres[:, 1])
    cuts = shapely.linestrings(np.stack([centres - 25 * normal, centres + 25 * normal], axis=1))
    cuts[~inside] = None
    run, at = [], []
    for d, p, u, cut in zip(distances, centres, normal, shapely.intersection(cuts, street)):
        part = None if cut is None else next((g for g in shapely.get_parts(cut) if g.distance(shapely.Point(p)) < .001), None)
        if part is not None:
            offsets = (shapely.get_coordinates(part) - p) @ u
            lo, hi = offsets.min() + right * BIKE_WIDTH, offsets.max() - left * BIKE_WIDTH
            # where the road opens out or a kerb turns away (a junction), the run ends
            if 2.3 <= (hi - lo) / n <= (6.5 if n == 1 else 5.3):
                edges = p + np.array([lo, hi])[:, None] * u
                if not run or np.linalg.norm(edges - run[-1], axis=1).max() < 1.25:
                    run.append(edges)
                    at.append(d)
                    continue
        if len(run) >= 4:
            yield np.array(at), np.array(run)
        run, at = [], []
    if len(run) >= 4:
        yield np.array(at), np.array(run)


def lane_dashes(roads, room, clear, within):
    """The dashes between the lanes of the roads [(line, layout)], as [(paint, polygon)]."""
    out = []
    for line, (n, left, right) in roads:
        for at, edges in sections(line, room, n, left, right, within):
            for i in range(0 if right else 1, n + 1 if left else n):
                bike = i in (0, n)
                path = shapely.LineString(edges[:, 0] + (edges[:, 1] - edges[:, 0]) * (i / n)).simplify(.08)
                # the dashes counted from the start of the way, so that they are where they are
                # whichever square the run is cut to
                period = DASH + (BIKE_GAP if bike else GAP)
                # from the distance along the road to the distance along the line, by the
                # cross-sections themselves, so that a dash is the same from either square
                corners = edges[:, 0] + (edges[:, 1] - edges[:, 0]) * (i / n)
                along = np.r_[0, np.cumsum(np.linalg.norm(np.diff(corners, axis=0), axis=1))]
                along *= path.length / along[-1]
                for start in np.arange(math.ceil(at[0] / period) * period, at[-1] - DASH + 1e-9, period):
                    dash = substring(path, *np.interp([start, start + DASH], at, along))
                    if clear.covers(dash):
                        out.append(('yellow' if bike else 'white', shapely.buffer(dash, LANE_LINE / 2, cap_style='flat')))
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
    photo = Photo(points)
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

def build_square(square, roads, platforms):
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
    marks = [('parking', *m) for m in parking_lines(areas, kerbs, paved)]
    marks += [('lane', *m) for m in lane_dashes(roads, room, clear, within)
              if box.contains(m[1].representative_point())]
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


def write_square(square, roads, platforms):
    items, zigzags = build_square(square, roads, platforms)
    name = '{}-{}'.format(*square)
    data = write_rows(TILES / 'markings' / f'{name}.json', items)
    count = lambda kind: sum(i['kind'] == kind for i in items)
    return name, {'parking lines': count('parking'), 'lane dashes': count('lane'), 'bus stops': len(zigzags),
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
    nodes, _, ways = read_highways()
    roads = []
    for _, tags, ids in ways:
        if tags.get('highway') in ROADS and (lanes := layout(tags)):
            if len(line := [nodes[i] for i in ids if i in nodes]) >= 2:
                roads.append((shapely.LineString(line), lanes))
    tree = shapely.STRtree([line for line, _ in roads])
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
            near = tree.query(shapely.box(*reach))
            # the platforms whose zigzag's middle can be in the square (STOP_ALONG of it, within MARGIN)
            around = [(i, p) for i, p in stops if reach[0] <= p[0] <= reach[2] and reach[1] <= p[1] <= reach[3]]
            pending.append(pool.submit(write_square, (e, n), [roads[i] for i in near], around))
        for job in as_completed(pending):
            name, entry, fronts = job.result()
            done[name] = entry
            past += fronts
            print(f'{name}: {entry["parking lines"]} parking lines, {entry["lane dashes"]} lane dashes, '
                  f'{entry["bus stops"]} bus stops', file=sys.stderr)
    write_index('markings', done, {'sources': SOURCES, 'timetable': version}, replace=whole)
    print(f'{sum(d["parking lines"] for d in done.values())} parking lines (round an area, or pieces of one), '
          f'{sum(d["lane dashes"] for d in done.values())} lane dashes, {len(past)} bus stops\' zigzags', file=sys.stderr)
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
