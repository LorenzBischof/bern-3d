"""The fountains OpenStreetMap has and the cadastral survey (swissfountains.py) hasn't, as shapes to draw.

Bern's mappers traced most fountains from the city's aerial photos, part by part: a relation or a way with
`amenity=fountain` and the rims, basins, posts and figures as closed ways, tagged by hand in many ways. Where the
survey has the same fountain, they agree to 0.2 or 0.3 m. sort_parts() makes of them

- basins, an outline with the outlines of its water where they are mapped: what is tagged as water or a basin
  (WET), and what lies round one or is the hole in a rim;
- solids, a post, a figure, a block: what is tagged so (SOLID), what stands in the water, and what is no wider than SMALL
  and not tagged as wet.

The paving round a fountain is left out, and so is a part that lies on one of the survey's outlines (the survey has it to
the cm), and a fountain inside a building of the survey (under a barn's ramp, in a hall).

Drinking fountains and taps are mostly mapped as a point: posts() has those that are clearly one, away from walls, for a
post of a usual size. A point with only `amenity=fountain` says nothing about its shape and is left out."""
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field

import shapely

from survey import objects as survey_objects
from swissdata import to_lv95

SMALL = 1.0         # m: an outline no wider than this is a post or a figure, unless it is tagged as water
PLATFORM = 2.0      # m from an outline to its water, at most: beyond it is the paving round it
PAVING = 2.0        # m²: an outline without a tag beside a basin is paving from this size on, else a slab or a post
KERB = 1.0          # m, the same for a kerb
ON_SURVEY = 0.3     # the share of a part that lies on the survey's outlines from which on it is theirs
APART = 0.3         # m the two are apart where both have a fountain
SAME = 1.5          # m from a point to an outline or another point that is the same fountain's
WALL = 1.0          # m from a building: a tap nearer than this may be on its wall
THIN = 0.25         # m: a nozzle, a pipe or a gutter, not a post
THIN_HEIGHT = 0.7   # m, a guess where the laser didn't see it: a usual rim's
POST = 0.3          # m across, a drinking fountain (usual size)
TAP = 0.1           # m across, a tap's pipe (usual size)
POST_HEIGHT = 1.0   # m, usual
POST_HIGHEST = 1.5  # m: what the laser saw above that is something else
SOLID = {('man_made', v) for v in ('yes', 'pillar', 'column', 'obelisk', 'stone')} | {
    ('barrier', 'wall'), ('tourism', 'artwork'), ('fountain:part', 'stock')}
WET = {('natural', 'water'), ('landuse', 'basin'), ('landuse', 'reservoir'), ('man_made', 'basin'), ('man_made', 'trough'),
       ('content', 'water'), ('fountain:part', 'trough')}
OTHER = {'building', 'highway', 'playground', 'leisure'}   # a member with one of these is no part of a fountain (a sandpit)
FOUNTAIN = {'fountain', 'watering_place'}
FILTER = ['nwr/amenity=fountain,watering_place,drinking_water', 'n/man_made=water_tap,drinking_fountain']
MATERIALS = {'wood': 'wood', 'steel': 'metal', 'stainless steel': 'metal', 'metal': 'metal', 'iron': 'metal'}


@dataclass
class Shape:
    outline: shapely.Polygon
    solid: bool
    waters: list = field(default_factory=list)   # a basin's, where they are known
    material: str = 'stone'
    usual: float = None      # m a solid is high where the laser didn't see it, if not as others of its size
    highest: float = 15      # m a solid can be: what the laser saw above that is something else


def width(poly):
    return max(poly.bounds[2] - poly.bounds[0], poly.bounds[3] - poly.bounds[1])


def alike(a, b):
    """Whether two outlines are as large, to a tenth across and a quarter in area."""
    return width(a) > SMALL and abs(width(a) / width(b) - 1) < 0.1 and abs(a.area / b.area - 1) < 0.25


def sort_parts(parts):
    """The shapes of one fountain, from its closed outlines as (polygon, tags)."""
    parts = sorted(parts, key=lambda part: -part[0].area)
    outlines, tags = [p for p, _ in parts], [set(t.items()) for _, t in parts]
    tagged = [bool(t & WET) for t in tags]
    wet, solid = tagged[:], [bool(t & SOLID) and not w for t, w in zip(tags, tagged)]
    # the smallest outline round each
    holder = [next((j for j in reversed(range(i)) if outlines[j].contains(p)), None) for i, p in enumerate(outlines)]
    for i, poly in enumerate(outlines):   # the largest first, so a part's holder is known
        if wet[i] or solid[i]:
            continue
        j = holder[i]
        if j is not None and not wet[j] and not solid[j] and width(poly) > SMALL:
            wet[i] = True       # the hole in a rim
        else:
            solid[i] = j is not None or width(poly) <= SMALL and i not in holder
    shapes = []
    for i, poly in enumerate(outlines):
        if wet[i] and holder[i] is not None:
            continue    # its holder's water
        waters = [outlines[k] for k in range(i + 1, len(parts)) if holder[k] == i and wet[k]]
        kerb = ('barrier', 'kerb') in tags[i]
        if not wet[i] and not solid[i]:
            if waters:
                if shapely.hausdorff_distance(poly, shapely.union_all(waters)) > (KERB if kerb else PLATFORM):
                    shapes += [Shape(w, False) for w in waters]
                    continue
            elif kerb:
                continue    # a sandpit's frame
            elif not any(k == 'barrier' for k, _ in tags[i]) and any(tagged):    # beside the basins
                if poly.area > PAVING:
                    continue
                solid[i] = True
        thin = 2 * poly.area / poly.length < THIN    # about its width, of a long one
        shapes.append(Shape(poly, solid[i] and not waters, waters, MATERIALS.get(parts[i][1].get('material'), 'stone'),
                            THIN_HEIGHT if thin else None))
    return shapes


def read(path):
    """The fountains as [(middle, [(polygon, tags)])], and the points as [(point, tags)], in LV95."""
    root = ET.parse(path).getroot()

    def tags(x):
        return {t.get('k'): t.get('v') for t in x.findall('tag')}

    nodes = {x.get('id'): to_lv95(float(x.get('lat')), float(x.get('lon'))) for x in root.iter('node')}
    points = [(shapely.Point(nodes[x.get('id')]), tags(x)) for x in root.iter('node') if x.find('tag') is not None]
    lines = {x.get('id'): ([nodes[r.get('ref')] for r in x.findall('nd')], tags(x)) for x in root.iter('way')}

    def polygons(refs):
        """The closed ways, and the rings that open ones make together."""
        closed = [(shapely.Polygon(line), t) for line, t in map(lines.get, refs) if len(line) >= 4 and line[0] == line[-1]]
        opened = [(line, t) for line, t in map(lines.get, refs) if line[0] != line[-1]]
        rings = shapely.get_parts(shapely.polygonize([shapely.LineString(line) for line, _ in opened]))
        closed += [(ring, opened[0][1]) for ring in rings]
        return [(p, t) for p, t in closed if p.is_valid and p.area >= 0.01 and not OTHER & t.keys()]

    found, used = [], set()
    for x in root.iter('relation'):
        t = tags(x)
        if t.get('amenity') in FOUNTAIN:
            refs = [m.get('ref') for m in x.findall('member') if m.get('type') == 'way' and m.get('ref') in lines.keys() - used]
            used.update(refs)
            if t.get('indoor') != 'yes':
                found.append(polygons(dict.fromkeys(refs)))
    found += [polygons([r]) for r, (_, t) in lines.items()
              if r not in used and t.get('amenity') in FOUNTAIN and t.get('indoor') != 'yes']
    return [(shapely.box(*shapely.union_all([p for p, _ in parts]).bounds).centroid, parts) for parts in found if parts], points


def cover(box, kinds):
    """The survey's land cover of these kinds that meets the box, as one area."""
    return shapely.union_all([shapely.Polygon(rings[0], [r for r in rings[1:] if len(r) >= 4]).buffer(0)
                              for kind, rings in survey_objects(box, 'LCSF') if kind in kinds and len(rings[0]) >= 4])


def inside_building(poly):
    return cover(poly.bounds, {'Gebaeude'}).intersects(poly)


def inside(point, square):
    return (point.x // 1000, point.y // 1000) == square


def fountains(square, surveyed, mapped):
    """The shapes of the square's fountains (those whose middle is in it), a list for each. `surveyed`: the survey's
    outlines there and round it; `mapped`: read()'s fountains."""
    theirs = shapely.buffer(shapely.union_all(surveyed), APART)
    out = []
    for middle, parts in mapped:
        if not inside(middle, square) or inside_building(middle):
            continue
        # (what is round one of theirs is its step or paving)
        shapes = [s for s in sort_parts(parts) if all(
            shapely.intersection(a, theirs).area < ON_SURVEY * a.area for a in [s.outline, *s.waters])]
        # one of theirs a little aside
        shapes = [s for s in shapes if not any(shapely.distance(s.outline, q) < SAME and alike(s.outline, q) for q in surveyed)]
        if shapes:
            out.append(shapes)
    return out


def posts(square, surveyed, mapped, points):
    """The square's drinking fountains and taps that are points, as solids."""
    outlines = shapely.union_all([*surveyed, *(p for _, parts in mapped for p, _ in parts)])
    out = []
    for point, t in points:
        tap = t.get('man_made') == 'water_tap'
        drinking = (t.get('amenity') == 'drinking_water' or t.get('man_made') == 'drinking_fountain'
                    or t.get('fountain') in ('drinking', 'bubbler'))
        if (not (tap or drinking) or t.get('indoor') == 'yes'
                or not inside(point, square)
                or shapely.distance(point, outlines) < SAME or inside_building(shapely.buffer(point, WALL))):
            continue
        if all(shapely.distance(point, q) >= SAME for q, _ in out):   # some have two points
            out.append((point, tap))
    return [Shape(shapely.buffer(point, (TAP if tap else POST) / 2, cap_style='square'), True, material='metal',
                  usual=POST_HEIGHT, highest=POST_HIGHEST)
            for point, tap in out]
