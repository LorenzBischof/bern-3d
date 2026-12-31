"""Garden walls, retaining walls, fences and hedges in the cadastral survey and OpenStreetMap.

Generate the layer with source/make.py. Each footprint is resolved before it is assigned to a
square. The layer uses the building mesh format so it travels with the city tiles and is
simplified by the same build.
"""
import hashlib
import json
import math
import re
from collections import Counter, defaultdict

import numpy as np
import shapely

import bridges
import osm
import survey
from city_ground import Ground
from ground_tin import areas_only
from pack import pack, unpack
from streetfurniture import read_osm
from swissdata import MADE, TILES, write_index
from under_bridges import area

MIN_LENGTH = 0.5
ON_RAILING = 0.8, 1.0   # m in plan and height between a mapped fence and the bridge railing (bridges.py) that it is
# Width and fallback height in metres. Thin fences are drawn as posts and two rails.
SIZES = {'wall': (0.25, 1.0), 'retaining_wall': (0.25, 0.8), 'fence': (0.07, 1.1), 'hedge': (0.75, 1.6)}
COLOURS = {'wall': (148, 143, 131), 'retaining_wall': (140, 134, 122), 'fence': (91, 87, 77), 'hedge': (77, 98, 55)}
FILTER = 'w/barrier=' + ','.join(SIZES)
SOURCES = {
    'Cadastral survey (walls)': survey.SOURCE,
    'swissSURFACE3D (barrier heights)': {'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d', 'licence': '© swisstopo, open geodata'},
    'OpenStreetMap (barriers)': {'url': 'https://www.openstreetmap.org/copyright', 'licence': '© OpenStreetMap contributors, ODbL'},
}


def mapped(bounds, extract):
    nodes, ways = read_osm(extract)
    city = shapely.box(*bounds)
    for tags, ids in ways:
        kind = tags.get('barrier')
        if kind not in SIZES or len(ids) < 2 or any(i not in nodes for i in ids):
            continue
        line = shapely.LineString([nodes[i][:2] for i in ids])
        if line.length < MIN_LENGTH or not city.intersects(line):
            continue
        if kind != 'fence' and tags.get('area') == 'yes' and line.is_closed and len(line.coords) >= 4:
            yield from ((kind, poly, tags) for poly in shapely.get_parts(areas_only(area([list(line.coords)]))))
        else:
            yield kind, line, tags


class Railings:
    """The bridges' measured railings, which streetfurniture.py draws: a fence or wall mapped along one is the same thing."""

    def __init__(self, rows):
        self.lines = [bridges.Line(row['rail']) for row in rows if 'rail' in row]
        self.tree = shapely.STRtree([shapely.LineString(line.corners[:, :2]) for line in self.lines])

    def along(self, segment, base, top):
        """The areas along those at the height of a segment of a fence from `base` to `top`."""
        near, over = ON_RAILING
        middle = segment.interpolate(0.5, normalized=True)
        for i in self.tree.query(segment, 'dwithin', near):
            plan, line = self.tree.geometries[i], self.lines[i]
            if base - over < line(plan.project(middle))[2] < top + over:
                yield plan.buffer(near)


def surveyed(bounds):
    for kind, rings in survey.objects(bounds, 'SOSF'):
        if kind == 'Mauer' and len(rings[0]) >= 4:
            for shape in shapely.get_parts(areas_only(area(rings))):
                yield shape, True
    width, _ = SIZES['wall']
    for kind, rings in survey.objects(bounds, 'SOLI'):
        if kind == 'Mauer' and len(rings[0]) >= 2:
            yield footprint(shapely.LineString(rings[0]), width), False


def footprint(line, width):
    return line.buffer(width / 2, join_style='mitre', cap_style='flat')


def key(shape):
    return hashlib.sha256(shapely.normalize(shape).wkb).hexdigest()[:20]


def mapped_key(shape):
    # Preserve the measurement of the original OSM way when drawing its closed area.
    return key(shapely.LineString(shape.exterior.coords) if shape.geom_type == 'Polygon' else shape)


def metres(text, fallback):
    try:
        text = text.strip()
        imperial = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(?:ft|')(?:\s*(\d+(?:\.\d+)?)\s*(?:in|\"))?", text)
        if imperial:
            value = float(imperial[1]) * 0.3048 + float(imperial[2] or 0) * 0.0254
        else:
            value = float(text.removesuffix('m'))
    except (AttributeError, ValueError):
        return fallback
    return value if 0.05 <= value <= 12 else fallback


def box_of(ground):
    squares = np.array(list(ground.squares)) * 1000
    return (*squares.min(0), *(squares.max(0) + 1000))


class Surfaces:
    """Plan index of the drawn triangles. Elevations decide which overlapping shapes are relevant."""

    def __init__(self, triangles, walls_only=False):
        triangles = np.asarray(triangles).reshape(-1, 3, 3)
        normals = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
        norm = np.linalg.norm(normals, axis=1)
        steep = np.abs(normals[:, 2]) < 0.5 * norm
        keep = steep if walls_only else norm > 0
        self.triangles = triangles[keep]
        self.normals = normals[keep]
        self.flat = self.normals[:, 2] > 0.5 * norm[keep]
        self.steep = steep[keep]
        self.plan = shapely.convex_hull(shapely.multipoints(self.triangles[:, :, :2]))
        self.tree = shapely.STRtree(self.plan)

    def deck(self, pts, ground, marked):
        """Seat mapped bridge barriers on a deck, interpolating its actual surface up to its edge."""
        points = shapely.points(pts)
        samples, ids = self.tree.query(points, 'dwithin', 0.65)
        use = self.flat[ids]
        samples, ids = samples[use], ids[use]
        closest = shapely.get_coordinates(shapely.shortest_line(self.plan[ids], points[samples]))[::2]
        normal = self.normals[ids]
        origin = self.triangles[ids, 0]
        z = origin[:, 2] - np.sum((closest - origin[:, :2]) * normal[:, :2], axis=1) / normal[:, 2]
        # A barrier at street level under an overpass sees only decks meeting that level.
        same = (z >= ground[samples] - 0.15) & (marked | (z <= ground[samples] + 0.45))
        lowest = np.full(len(pts), np.inf)
        np.minimum.at(lowest, samples[same], z[same])
        return np.where(np.isfinite(lowest), np.maximum(lowest, ground), ground)

    def overlaps(self, geom, base, top, distance):
        near = self.tree.query(geom, 'dwithin', distance)
        z = self.triangles[near, :, 2]
        # A parapet overlaps the height above its deck. The deck itself and a wall below don't.
        hit = self.steep[near] & (z.max(1) > base + 0.25) & (z.min(1) < top - 0.08)
        return [shape.buffer(distance) for shape in self.plan[near[hit]]]


def ground_steps(ground, targets):
    """Use the TIN's existing sidewalk faces where a retaining wall follows their edge."""
    tree = shapely.STRtree(shapely.buffer(targets, 0.65))
    faces, masks = {}, []
    for (e, n), (corners, indices, _) in ground.squares.items():
        name = f'{e}-{n}'
        triangles = corners[indices]
        a = triangles[:, 1, :2] - triangles[:, 0, :2]
        b = triangles[:, 2, :2] - triangles[:, 0, :2]
        vertical = np.abs(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]) < 1e-8
        candidates = np.flatnonzero(vertical & (np.ptp(triangles[:, :, 2], axis=1) > 0.38))
        gs = triangles[candidates]
        plan = shapely.convex_hull(shapely.multipoints(gs[:, :, :2] + (e * 1000, n * 1000)))
        i, j = tree.query(plan, 'intersects')
        identified = set()
        for k, t in zip(i, j):
            edge = plan[k]
            if edge.length >= 0.08 and edge.intersection(tree.geometries[t]).length >= edge.length * 0.8:
                identified.add(k)
        if identified:
            ids = sorted(identified)
            faces[name] = candidates[ids].tolist()
            masks.extend(shapely.buffer(plan[ids], 0.65))
    return faces, shapely.STRtree(masks)


def meshes(folder):
    for path in sorted(folder.glob('*.bin')):
        for _, triangles, _ in unpack(path):
            yield triangles


def cut_lines(line, blockers):
    """Remove just the part covered by a higher-priority source, including tiny remainders."""
    for part in shapely.get_parts(line.difference(shapely.union_all(blockers))):
        if part.geom_type == 'LineString' and part.length >= MIN_LENGTH:
            yield part


def solid(poly, heights, *bands):
    """Extrude the footprint, sampling the surface at the edges as well as at the corners."""
    poly = shapely.orient_polygons(shapely.segmentize(poly, 2))
    rings = [np.asarray(r.coords)[:-1] for r in (poly.exterior, *poly.interiors)]
    xy = np.concatenate(rings)
    foot = heights(xy)
    faces = []
    ceiling = [list(tri.exterior.coords)[:3]
               for tri in shapely.get_parts(shapely.orient_polygons(shapely.constrained_delaunay_triangles(poly)))]
    for base, top in bands:
        low = dict(zip(map(tuple, xy), foot + base))
        high = dict(zip(map(tuple, xy), foot + top))
        for ring in rings:
            for a, b in zip(map(tuple, ring), map(tuple, np.roll(ring, -1, axis=0))):
                faces.append(('RoofSurface', [(*a, low[a]), (*b, low[b]), (*b, high[b]), (*a, high[a])]))
        faces.extend(('RoofSurface', [(*p, high[p]) for p in tri]) for tri in ceiling)
        if base > 0:
            faces.extend(('RoofSurface', [(*p, low[p]) for p in reversed(tri)]) for tri in ceiling)
    return faces


def fence(line, heights, width, top):
    faces = [face for poly in shapely.get_parts(footprint(line, width))
             for face in solid(poly, heights, (top - 0.07, top), (top * 0.48, top * 0.48 + 0.06))]
    for along in np.linspace(0, line.length, math.ceil(line.length / 2) + 1):
        ends = [line.interpolate(value).coords[0] for value in (max(0, along - 0.04), min(line.length, along + 0.04))]
        for poly in shapely.get_parts(footprint(shapely.LineString(ends), width * 1.25)):
            faces.extend(solid(poly, heights, (0, top)))
    return faces


def fence_runs(line, walls):
    """Cut at changes of support so every cross-section rests on one surface."""
    left = line
    for i in sorted(walls.query(line, 'dwithin', 0.10)):
        support = walls.geometries[i].buffer(0.10)
        spans = [p for p in shapely.get_parts(left.intersection(support))
                 if p.geom_type == 'LineString' and p.length >= MIN_LENGTH]
        for span in spans:
            yield span, i
        if spans:
            left = left.difference(shapely.union_all(spans))
    for p in shapely.get_parts(left):
        if p.geom_type == 'LineString' and p.length >= MIN_LENGTH:
            yield p, None


def main():
    ground = Ground(MADE / 'ground')
    if not ground.squares:
        raise SystemExit('make the ground before the barriers')
    bounds = box_of(ground)
    measured = dict(json.loads((TILES / 'barrier-heights.json').read_text()))
    barriers = list(mapped(bounds, osm.only('barriers', FILTER)))
    survey_walls = list(surveyed(bounds))
    print(f'barriers: {len(survey_walls)} survey footprints and {dict(Counter(kind for kind, _, _ in barriers))} mapped objects', flush=True)
    retaining = [line for kind, line, _ in barriers if kind == 'retaining_wall']
    steps, step_faces = ground_steps(ground, retaining)
    print(f'barriers: {sum(map(len, steps.values()))} ground triangles at mapped retaining walls', flush=True)
    built = list(meshes(MADE / 'buildings')) + list(meshes(TILES / 'shelters'))
    model_walls = Surfaces(np.concatenate(built) if built else [], walls_only=True)
    del built
    structures = list(meshes(MADE / 'structures'))
    decks = Surfaces(np.concatenate(structures) if structures else [])
    railings = Railings(bridges.found())
    coverage = shapely.union_all([shapely.box(e * 1000, n * 1000, (e + 1) * 1000, (n + 1) * 1000)
                                  for e, n in ground.squares])
    rows = defaultdict(list)
    counts = Counter()

    def heights(pts):
        # Sample just inside the coverage at its outer edge. Interior square boundaries use the same ground.
        z = ground.heights(pts)
        missing = ~np.isfinite(z)
        if missing.any():
            edge = shapely.get_coordinates(shapely.shortest_line(shapely.points(pts[missing]), coverage))[1::2]
            for offset in ((-0.002, 0), (0, -0.002), (0.002, 0), (0, 0.002),
                           (-0.002, -0.002), (-0.002, 0.002), (0.002, -0.002), (0.002, 0.002)):
                samples = ground.heights(edge + offset)
                pick = ~np.isfinite(z[missing])
                z[np.flatnonzero(missing)[pick]] = samples[pick]
            missing = ~np.isfinite(z)
        if missing.any():
            raise ValueError(f'no ground at {pts[missing][0]}')
        return z

    def blockers(shape, base, top):
        return model_walls.overlaps(shape, base, top, 0.18) + decks.overlaps(shape, base, top, 0.28)

    def add(kind, at, faces):
        square = math.floor(at.x / 1000), math.floor(at.y / 1000)
        if square in ground.squares and faces:
            rows[square].append((0, faces, COLOURS[kind]))
            counts[kind] += 1

    def step_overlap(shape):
        return [step_faces.geometries[i] for i in step_faces.query(shape, 'intersects')]

    retained, retained_tops = [], []
    surveyed_areas = shapely.STRtree([poly for poly, is_area in survey_walls if is_area])
    tagged = [(line, metres(tags.get('height'), 0)) for kind, line, tags in barriers
              if kind in ('wall', 'retaining_wall') and 'height' in tags]
    tags_tree = shapely.STRtree([line for line, _ in tagged])
    for poly, is_area in survey_walls:
        shape = poly.intersection(coverage)
        if not is_area:
            i = surveyed_areas.query(shape, 'intersects')
            shape = shape.difference(shapely.union_all(surveyed_areas.geometries[i]))
        for part in shapely.get_parts(areas_only(shape)):
            at = part.representative_point()
            z = heights(np.array([[at.x, at.y]]))[0]
            top = measured.get(key(poly), SIZES['wall'][1])
            aliases = tags_tree.query(part, 'dwithin', 0.65)
            if len(aliases):
                reach = part.buffer(0.65)
                spans = [(line.intersection(reach).length, height) for i in aliases for line, height in [tagged[i]]]
                length, height = max(spans)
                if height and length > max(MIN_LENGTH, part.length * 0.25):
                    top = height
            remaining = part.difference(shapely.union_all(blockers(part, z, z + top) + step_overlap(part)))
            for piece in shapely.get_parts(areas_only(remaining)):
                a, b, c, d = piece.bounds
                if piece.area >= 0.005 and math.hypot(c - a, d - b) >= MIN_LENGTH:
                    add('wall', piece.representative_point(), solid(piece, heights, (-0.08, top)))
                    retained.append(piece)
                    retained_tops.append(top)
    survey_index = shapely.STRtree(retained)
    walls = None
    for kind, line, tags in sorted(barriers, key=lambda barrier: barrier[0] == 'fence'):
        if kind == 'fence' and walls is None:
            walls = shapely.STRtree(retained)
            wall_heights = np.asarray(retained_tops)
        width, default = SIZES[kind]
        width, top = metres(tags.get('width'), width), metres(tags.get('height'), measured.get(mapped_key(line), default))
        mapped_bridge = tags.get('bridge', 'no') != 'no' or bool(re.fullmatch(r'\+?0*[1-9][0-9]*', tags.get('layer', '')))

        marked = mapped_bridge

        def seat(pts):
            z = heights(pts)
            if kind in ('fence', 'wall') and tags.get('tunnel', 'no') == 'no':
                z = decks.deck(pts, z, marked)
            return z

        overlap = step_overlap(line) if kind == 'retaining_wall' else []
        if line.geom_type == 'Polygon':
            for part in shapely.get_parts(areas_only(line.intersection(coverage))):
                at = part.representative_point()
                xy = np.array([[at.x, at.y]])
                base = seat(xy)[0]
                masks = overlap + blockers(part, base, base + top)
                if kind in ('wall', 'retaining_wall'):
                    grade = heights(xy)[0]
                    masks.extend(retained[i].buffer(0.65) for i in survey_index.query(part, 'dwithin', 0.65)
                                 if grade + retained_tops[i] > base + 0.05)
                for poly in shapely.get_parts(areas_only(part.difference(shapely.union_all(masks)))):
                    add(kind, poly.representative_point(), solid(poly, seat, (-0.08, top)))
                    if kind in ('wall', 'retaining_wall') and not marked:
                        retained.append(poly)
                        retained_tops.append(top)
            continue
        # Check model overlap locally so a bridge approach and the land below get their own elevations.
        pieces = [p for p in shapely.get_parts(line.intersection(coverage)) if p.geom_type == 'LineString' and p.length >= MIN_LENGTH]
        for piece in pieces:
            marked = mapped_bridge
            xy = shapely.get_coordinates(shapely.segmentize(piece, 2))
            if kind in ('fence', 'wall') and not marked and 'layer' not in tags and tags.get('tunnel', 'no') == 'no':
                terrain = heights(xy)
                rise = decks.deck(xy, terrain, True) - terrain
                # A railing can lack bridge tags. Require approach heights at both ends,
                # and a continuous ascent away from ground rather than a jump to a crossing deck.
                marked = (rise.max() > 0.55 and max(rise[0], rise[-1]) < 0.5
                          and np.max(np.abs(np.diff(rise))) < 0.9)
            middle = (xy[:-1] + xy[1:]) / 2
            bases = seat(middle)
            terrain = heights(middle) if kind in ('wall', 'retaining_wall') else bases
            cuts = list(overlap)
            for a, b, base, grade in zip(xy, xy[1:], bases, terrain):
                segment = shapely.LineString([a, b])
                limit = footprint(segment, 1.5)
                cuts.extend(mask.intersection(limit) for mask in blockers(segment, base, base + top))
                if kind in ('fence', 'wall'):
                    cuts.extend(mask.intersection(limit) for mask in railings.along(segment, base, base + top))
                if kind in ('wall', 'retaining_wall'):
                    for i in survey_index.query(segment, 'dwithin', 0.65):
                        if grade < base + top and grade + retained_tops[i] > base + 0.05:
                            # Limit a blocker to the stretch evaluated at this elevation.
                            cuts.append(retained[i].buffer(0.65).intersection(limit))
            for run in cut_lines(piece, cuts):
                if kind == 'fence':
                    for span, support in fence_runs(run, walls):
                        def foot(pts):
                            along = shapely.line_locate_point(span, shapely.points(pts))
                            center = shapely.get_coordinates(shapely.line_interpolate_point(span, along))
                            if support is None:
                                return seat(center)
                            wall = walls.geometries[support]
                            nearest = shapely.get_coordinates(shapely.shortest_line(shapely.points(center), wall))[1::2]
                            return np.maximum(seat(center), heights(nearest) + wall_heights[support])
                        add(kind, span.interpolate(0.5, normalized=True), fence(span, foot, width, top))
                    continue
                for poly in shapely.get_parts(areas_only(footprint(run, width).intersection(coverage))):
                    add(kind, poly.representative_point(), solid(poly, seat, (-0.08, top)))
                    if kind in ('wall', 'retaining_wall') and not marked:
                        retained.append(poly)
                        retained_tops.append(top)

    folder = MADE / 'barriers'
    folder.mkdir(exist_ok=True)
    index = {}
    for (e, n), objects in sorted(rows.items()):
        data = pack(objects, (e * 1000, n * 1000))
        name = f'{e}-{n}'
        path = folder / f'{name}.bin'
        temp = path.with_suffix('.tmp')
        temp.write_bytes(data)
        temp.replace(path)
        index[name] = {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'count': len(objects)}
    for name, faces in steps.items():
        if name not in index:
            data = pack([], (0, 0))
            (folder / f'{name}.bin').write_bytes(data)
            index[name] = {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'count': 0}
        index[name]['steps'] = faces
    for old in folder.glob('*.bin'):
        if old.stem not in index:
            old.unlink()
    write_index('barriers', index, {'sources': SOURCES}, replace=True, folder=MADE)
    print(f'barriers: {dict(counts)} in {len(index)} squares', flush=True)


if __name__ == '__main__':
    main()
