"""What the ground is made of where OpenStreetMap says so (its `surface` tags), for swissground.py: the areas of each
material (MATERIALS), worked out from whole streets and areas, so that two squares agree where they meet.

Sports pitches, running tracks, playgrounds, squares and pedestrian areas are mapped as areas. Their outline is
OpenStreetMap's: swissTLM3D's sports fields (compared over the city) have no surface, and lie some metres inside
the edge of it, along the outermost lines.

Streets and paths are mapped as lines, and the cadastral survey has the areas. Which part of these a line's tag
is about: every SAMPLE m along it the survey's area is measured to both sides, up to its edge, or halfway
to another line that runs alongside. Where the edge is much further than usual along this line, a street
opens there or a square: the usual width goes on, so that the material ends in line with the street's edge. Where the usual
width is over MOST, the line isn't on a street but on a square, and says nothing about how far it reaches: left out. Where
two streets meet, the more important one goes through (RANK), whatever it is made of. A road's line says nothing about
the sidewalks beside it, which have lines of their own; a path's counts for whichever of the survey's areas it runs on.

Only what differs from the survey's own look is given: a street or sidewalk of asphalt is what these look like already.
`paved` and `unpaved` name no material, and neither do lines with two (`asphalt:lanes`): as without a tag."""
import json, math, tempfile
from collections import defaultdict
from pathlib import Path

import numpy as np
import shapely

import osm
from survey import objects
from swissdata import to_lv95

# the materials, in the order of their numbers in the ground's files (0: none known). Only ever appended to
MATERIALS = ['', 'asphalt', 'paving_stones', 'sett', 'concrete', 'stone', 'gravel', 'fine_gravel', 'compacted', 'earth',
             'pebblestone', 'grass', 'grass_paver', 'woodchips', 'wood', 'tartan', 'artificial_turf', 'clay', 'sand']
# OpenStreetMap's other words for them
ALSO = {'concrete:plates': 'concrete', 'exposed_aggregate_concrete': 'concrete', 'cobblestone': 'sett', 'cobblestone:flattened': 'sett',
        'stone_blocks': 'sett', 'unhewn_cobblestone': 'pebblestone', 'stone:plates': 'stone', 'stone:plate': 'stone', 'stone_plates': 'stone',
        'stone_slabs': 'stone', 'flagstone': 'stone', 'rock': 'stone', 'loose_fine_gravel': 'fine_gravel', 'ground': 'earth', 'dirt': 'earth',
        'mud': 'earth', 'rubber': 'tartan', 'rubbercrumb': 'tartan'}
ROADS = ('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'busway', 'living_street', 'service')
PATHS = ('pedestrian', 'track', 'cycleway', 'bridleway', 'footway', 'path')
RANK = {kind: i for i, kind in enumerate(ROADS + PATHS)}
# the survey's areas that lines run on
GROUNDS = {'street': ('Strasse_Weg',), 'sidewalk': ('Trottoir',), 'paved': ('uebrige_befestigte',)}
# what no surface is painted on, whatever lies over it on the map
NEVER = ('Gebaeude', 'Bahn', 'Wasserbecken', 'Gewaesser_stehendes', 'Gewaesser_fliessendes', 'Schilfguertel')
SAMPLE = 2       # m along a line
MOST = {'road': 22, 'path': 10}   # m wide: more is a square. The old town's streets are up to some 20, their lines not in the middle
STREAM = 2       # m: a street goes on across a narrower one, as the old town's Stadtbach, but not to another line there
BAY = 50         # m²: what is left of the survey's area beside one material alone, up to this, is of it too
BESIDE = 1       # m of edge that such a bay shares with it at least, and that a line of another material runs in it at most
OPENS = 1.3, 0.5   # times the usual width to a side and m over it: beyond, a street opens there
OVER = 0.6       # m past the survey's edge, cut off by it again, for its bends between two samples
ALONG = 0.8      # cosine: lines within some 37° of each other run alongside
NEAR = 30        # m from a line of a material: the other lines that may claim the ground first
THIN = 0.3       # m: a piece narrower than twice this goes
SMALL = 3        # m²: and so does a smaller one
CLOSE = 2        # m: a gap narrower than twice this between lines of one material is of it too
ROUND = 500      # m round what is asked for: a street's usual width is taken along all of it
GRID = 0.001     # m, that the areas are worked out on


def material(tags):
    """The number of the material that an object's `surface` names, 0 if none."""
    value = tags.get('surface', '')
    value = ALSO.get(value, value)
    return MATERIALS.index(value) if value in MATERIALS else 0


def read(box):
    """OpenStreetMap's (tags, geometry in LV95) of what can have a surface and meets the box."""
    kept = osm.only('surfaces', 'w/highway', 'r/highway=' + ','.join(PATHS), 'a/leisure=pitch,track,playground', 'a/area:highway', 'a/place=square')
    with tempfile.TemporaryDirectory() as folder:
        config, out = Path(folder, 'config.json'), Path(folder, 'out.jsonl')
        config.write_text(json.dumps({'attributes': {'type': True, 'id': True}, 'linear_tags': ['highway'],
                                      'area_tags': ['leisure', 'area:highway', 'place']}))
        osm.osmium('export', '-O', kept, '-c', config, '-f', 'geojsonseq', '-x', 'print_record_separator=false',
                   '--geometry-types=linestring,polygon', '-o', out)
        rows = out.read_text().splitlines()
    shapes = shapely.transform(shapely.from_geojson(rows), lambda c: np.column_stack(to_lv95(c[:, 1], c[:, 0])))
    return [(json.loads(rows[i])['properties'], shapes[i]) for i in np.flatnonzero(shapely.intersects(shapely.envelope(shapes), box))]


def kind(tags):
    return tags.get('highway', '').removesuffix('_link')


def on_the_ground(tags):
    return (tags.get('tunnel', 'no') == 'no' and tags.get('bridge', 'no') == 'no' and tags.get('covered', 'no') == 'no'
            and tags.get('indoor', 'no') == 'no' and tags.get('layer', '0') == '0'
            and tags.get('location') not in ('roof', 'rooftop', 'underground', 'indoor'))


def joined(areas):
    """The areas (without lines and points left by a cut) as one."""
    parts = shapely.get_parts(shapely.get_parts(np.array(areas, object)))
    return shapely.union_all(parts[shapely.get_dimensions(parts) == 2], grid_size=GRID)


def cut(area, away):
    return joined([shapely.difference(area, away, grid_size=GRID)])


def within(area, other):
    return joined([shapely.intersection(area, other, grid_size=GRID)])


def clean(area):
    """An area without its slivers (THIN, SMALL)."""
    thick = shapely.buffer(shapely.buffer(area, -THIN, join_style='mitre'), THIN, join_style='mitre')
    parts = shapely.get_parts(thick)
    return shapely.union_all(parts[shapely.area(parts) >= SMALL])


class Parts:
    """Many areas, to find those near a place among them."""

    def __init__(self, parts):
        self.parts = np.array(parts, object)
        self.tree = shapely.STRtree(self.parts)

    def meeting(self, area, before=None):
        """The numbers of those that meet an area, or only of those `before` one."""
        found = np.sort(self.tree.query(area, 'intersects'))
        return found if before is None else found[found < before]

    def within(self, area):
        """What of the area they cover."""
        if area.is_empty:
            return area
        return within(joined(shapely.make_valid(shapely.clip_by_rect(self.parts[self.meeting(area)], *area.bounds))), area)


class Edges:
    """The edge of an area, for how far it is from a point in a direction."""

    def __init__(self, area):
        self.area = area
        shapely.prepare(area)
        self.segments = pieces(shapely.get_parts(shapely.boundary(shapely.get_parts(area))))
        self.tree = shapely.STRtree(shapely.linestrings(self.segments))

    def inside(self, points):
        return shapely.contains_xy(self.area, points)


def pieces(lines):
    """The segments of lines, as (n, 2 ends, 2)."""
    found = [np.stack([c[:-1], c[1:]], 1) for c in map(shapely.get_coordinates, shapely.get_parts(lines))]
    return np.concatenate(found) if found else np.zeros((0, 2, 2))


def reach(points, across, segments, tree, far, skip=None):
    """How far it is from each point in its direction `across` to the nearest of the segments, at most `far`.
    `skip(ray, segment)`: which don't count."""
    rays = shapely.linestrings(np.stack([points, points + far * across], 1))
    ray, hit = tree.query(rays, predicate='intersects')
    if skip is not None and len(ray):
        keep = ~skip(ray, hit)
        ray, hit = ray[keep], hit[keep]
    a, d = segments[hit, 0] - points[ray], segments[hit, 1] - segments[hit, 0]
    u = across[ray]
    cross = u[:, 0] * d[:, 1] - u[:, 1] * d[:, 0]
    ok = np.abs(cross) > 1e-9
    ray, t = ray[ok], (a[:, 0] * d[:, 1] - a[:, 1] * d[:, 0])[ok] / cross[ok]
    out = np.full(len(points), float(far))
    np.minimum.at(out, ray[t >= 0], t[t >= 0])
    return out


class Lines:
    """The streets and paths, and the part of the survey's areas that each is about."""

    def __init__(self, lines, areas, streams):
        self.lines = lines   # [(tags, line)]
        self.banks = {ground: Edges(area) for ground, area in areas.items()}
        self.areas = {ground: Edges(joined([area, *streams])) for ground, area in areas.items()}   # with what a street goes on across
        self.segments = pieces([line for _, line in lines])
        self.of = np.repeat(np.arange(len(lines)), [len(shapely.get_coordinates(line)) - 1 for _, line in lines])
        self.tree = shapely.STRtree(shapely.linestrings(self.segments))
        run = self.segments[:, 1] - self.segments[:, 0]
        self.aside = {ground: np.array([self.counts(k, ground) for k in range(len(lines))]) for ground in areas}
        self.run = run / np.maximum(np.linalg.norm(run, axis=1), 1e-9)[:, None]

    def counts(self, k, ground):
        """Whether line `k` can be about this ground (a key of the areas)."""
        tags = self.lines[k][0]
        if ground == 'sidewalk':
            return tags['highway'] in PATHS
        return tags.get('footway') != 'sidewalk'

    def strip(self, k, ground):
        """The part of an area of the survey (`ground`, a key of the areas) that line `k` is about, empty if it isn't on
        it, or on a square."""
        tags, line = self.lines[k]
        edges, most = self.areas[ground], MOST['path' if tags['highway'] in PATHS[1:] else 'road']
        n = max(1, math.ceil(line.length / SAMPLE))
        along = np.linspace(0, line.length, n + 1)
        at = shapely.get_coordinates(shapely.line_interpolate_point(line, along))
        ahead = shapely.get_coordinates(shapely.line_interpolate_point(line, np.minimum(along + 0.5, line.length)))
        back = shapely.get_coordinates(shapely.line_interpolate_point(line, np.maximum(along - 0.5, 0)))
        run = ahead - back
        run /= np.maximum(np.linalg.norm(run, axis=1), 1e-9)[:, None]
        inside = edges.inside(at)
        if not inside.any():
            return shapely.Polygon()
        aside = self.aside[ground]
        sides, whole, far = [], 0, 1.5 * most
        for turn in (1, -1):
            across = turn * np.column_stack([-run[:, 1], run[:, 0]])
            edge = reach(at, across, edges.segments, edges.tree, far)
            # halfway to another line alongside, on the same area
            beside = reach(at, across, self.segments, self.tree, far,
                           lambda ray, s: (self.of[s] == k) | ~aside[self.of[s]] | (np.abs((self.run[s] * run[ray]).sum(1)) < ALONG))
            bank = reach(at, across, self.banks[ground].segments, self.banks[ground].tree, far)
            edge = np.where((beside < edge) & (bank < beside), bank, edge)   # that line is beyond a stream
            shared = beside / 2 < edge
            width = np.where(shared, beside / 2, edge)
            usual = np.median(width[inside])
            opens = width > OPENS[0] * usual + OPENS[1]
            whole += usual
            sides.append(at + across * np.where(opens, usual, width + np.where(shared, 0, OVER))[:, None])
        if whole > most:
            return shapely.Polygon()
        left, right = sides
        on = (inside[:-1] | inside[1:]) & ~self.crossing(inside, along, whole)
        quads = shapely.polygons(np.stack([left[:-1], left[1:], right[1:], right[:-1]], 1)[on])
        strip = joined(shapely.make_valid(quads))
        return within(strip, edges.area)

    @staticmethod
    def crossing(inside, along, width):
        """Which pieces between the samples only lead over the area, as a path over the sidewalk to a street: where the
        line leaves the area again within less than its `width`."""
        out = np.zeros(len(inside) - 1, bool)
        ends = np.flatnonzero(np.diff(inside.astype(int))) + 1
        for a, b in zip([0, *ends], [*ends, len(inside)]):   # from a on, up to b
            if inside[a] and (a > 0 or b < len(inside)) and along[b - 1] - along[a] < width:
                out[max(a - 1, 0):b] = True
        return out

    def strips_of(self, wanted):
        """Of the lines `wanted`, {ground: [(line, its part)]} with the more important lines first, each part whole."""
        order = sorted(wanted, key=lambda k: (RANK[kind(self.lines[k][0])], -self.lines[k][1].length, self.lines[k][0]['@id']))
        found = {ground: [] for ground in self.areas}
        for ground, strips in found.items():
            for k in order:
                if not self.counts(k, ground):
                    continue
                strip = self.strip(k, ground)
                if not strip.is_empty:
                    strips.append((k, strip))
        return found


def surfaces(survey, features):
    """{number of the material: area} of the ground, from the survey's objects ((kind, rings) of its LCSF) and read()'s
    features."""
    by_kind = defaultdict(list)
    for cover, rings in survey:
        by_kind[cover].append(rings)
    of = lambda covers: Parts(shapely.make_valid([shapely.Polygon(r[0], r[1:]) for c in covers for r in by_kind[c] if len(r[0]) >= 4]))
    survey_parts, never = {ground: of(covers) for ground, covers in GROUNDS.items()}, of(NEVER)
    streets = Parts([*survey_parts['street'].parts, *survey_parts['sidewalk'].parts])
    lines, sports, squares = [], [], []
    for tags, shape in features:
        if not on_the_ground(tags):
            continue
        if shape.geom_type == 'LineString':
            if kind(tags) in RANK and tags.get('footway') != 'crossing' and tags.get('area') != 'yes':
                lines.append((tags, shape))
        elif tags.get('leisure') in ('pitch', 'track', 'playground'):
            # a closed track that isn't said to be an area is the line one runs along
            if tags['leisure'] != 'track' or tags.get('area') == 'yes' or tags['@type'] == 'relation' or 'athletics' in tags:
                sports.append((material(tags), shapely.make_valid(shape)))
        elif material(tags) and ('area:highway' in tags or tags.get('place') == 'square' or tags.get('highway') in PATHS):
            squares.append((material(tags), shapely.make_valid(shape)))
    plain = MATERIALS.index('asphalt')
    shapes = np.array([line for _, line in lines], object)
    kinds = np.array([material(tags) for tags, _ in lines], int)
    is_road = [kind(tags) in ROADS for tags, _ in lines]
    chosen = np.flatnonzero(kinds > plain)
    ways = shapely.STRtree(shapes)
    near = ways.query(np.array([*shapes[chosen], *(s for _, s in squares)], object), 'dwithin', NEAR)[1]
    # the narrow parts of the watercourses
    streams = [cut(p, shapely.buffer(shapely.buffer(p, -STREAM / 2), STREAM / 2 + GRID)) for p in of(('Gewaesser_fliessendes',)).parts]
    streets_and_paths = Lines(lines, {ground: joined(parts.parts) for ground, parts in survey_parts.items()}, streams)
    strips = streets_and_paths.strips_of(np.union1d(chosen, near))

    found = defaultdict(list)   # material -> areas
    for ground, given in strips.items():
        all_strips, own = Parts([strip for _, strip in given]), defaultdict(list)
        for i, (k, strip) in enumerate(given):
            own[max(int(kinds[k]), plain)].append(cut(strip, joined(all_strips.parts[all_strips.meeting(strip, i)])))
        # the gaps left between the lines of one material, as round a corner
        own = {m: joined(v) for m, v in own.items()}
        taken = joined(list(own.values()))
        for m, area in own.items():
            if m != plain:
                gaps = cut(shapely.buffer(shapely.buffer(area, CLOSE), -CLOSE), taken)
                found[m] += [area, *(survey_parts[ground].within(gap) for gap in shapely.get_parts(gaps))]
        # and the bays beside them
        beside = Parts([a for area in own.values() for a in shapely.get_parts(area)])
        of_material = np.repeat(list(own), [shapely.get_num_geometries(a) for a in own.values()])
        for part in survey_parts[ground].parts:
            near = beside.meeting(part)
            if not (of_material[near] > plain).any():
                continue
            for bay in shapely.get_parts(cut(part, joined(beside.parts[near]))):
                if bay.area > BAY:
                    continue
                next_to = beside.meeting(bay)
                m = int(of_material[next_to[0]]) if len(next_to) else plain
                edge = shapely.buffer(shapely.boundary(bay), 2 * GRID)
                through = [k for k in ways.query(bay, 'intersects') if kinds[k] not in (0, m) and streets_and_paths.counts(k, ground)]
                if (m != plain and (of_material[next_to] == m).all()
                        and shapely.length(shapely.intersection(shapely.boundary(beside.parts[next_to]), edge)).sum() > BESIDE
                        and shapely.length(shapely.intersection(shapes[through], bay)).sum() <= BESIDE):
                    found[m].append(bay)

    # the mapped areas, the smaller over the larger: one without a tag keeps the survey's look
    placed = []
    for m, area in squares:
        # not on a street that only passes by
        roads = [strip for k, strip in strips['street'] if is_road[k] and strip.intersects(area)
                 and shapes[k].intersection(area).length < shapes[k].length / 2]
        placed.append((m, cut(area, joined(roads))))
    for m, area in sports:
        on_paved = streets.within(area)
        placed.append((m, cut(area, on_paved) if on_paved.area < area.area / 2 else area))
    placed.sort(key=lambda p: p[1].area)
    mapped = Parts([area for _, area in placed])
    # and over the lines', if tagged; the streams stay
    over = joined([*(area for m, area in placed if m), *streams])
    found = {m: [cut(joined(areas), over)] for m, areas in found.items()}
    for i, (m, area) in enumerate(placed):
        if m:
            area = cut(area, joined([*mapped.parts[mapped.meeting(area, i)], never.within(area)]))
            if m == plain:   # as the streets look already
                area = cut(area, streets.within(area))
            found.setdefault(m, []).append(area)
    return {m: clean(joined(areas)) for m, areas in sorted(found.items())}


def read_surfaces(box):
    """surfaces() of what is in the box (LV95) or meets it."""
    west, south, east, north = box
    reach = west - ROUND, south - ROUND, east + ROUND, north + ROUND
    return surfaces(objects(reach, 'LCSF'), read(shapely.box(*reach)))
