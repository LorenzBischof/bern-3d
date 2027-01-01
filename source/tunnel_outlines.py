"""The cadastral survey's tunnels and underpasses, into tiles/tunnel-outlines.json, for build/tunnels.mjs: where their
openings are and how wide.

    nix develop -c python3 source/tunnel_outlines.py

The survey (source/survey) has the outlines of their covers, no heights. Those mostly under a building are left out: arcades
(source/arcades.py) and passages through houses. What goes through is in tiles/tunnels.json (source/swisstunnels.py), and for
the outlines without a line there, in OpenStreetMap's ways tagged as tunnels, or those under one tagged as a bridge, given here
without heights: the build takes the ground's at their ends. Run it again after either of them, or the survey, is renewed."""
import json
import math
import sys

import shapely

import osm
import survey
import under_bridges
from swissdata import TILES, municipality, write_index

HOUSE = 0.5     # the share of an outline under a building that makes it a passage through that
THROUGH = 2     # m of a line in an outline: it goes through
BEYOND = 15     # m that OpenStreetMap's line is carried on past the outline, along the ways that lead there
# what OpenStreetMap's ways are in swissTLM3D's classes, for their height and a width to check the outline with
CLASSES = {'rail': 'Normalspur', 'light_rail': 'Schmalspur', 'narrow_gauge': 'Schmalspur', 'tram': 'Schmalspur',
           'footway': '2m Weg', 'path': '2m Weg', 'pedestrian': '2m Weg', 'cycleway': '2m Weg', 'track': '3m Strasse',
           'service': '4m Strasse', 'residential': '4m Strasse', 'living_street': '4m Strasse', 'unclassified': '6m Strasse',
           'tertiary': '6m Strasse', 'secondary': '8m Strasse', 'primary': '10m Strasse'}


def integers(points):
    return [[round((x - 2600000) * 100), round((y - 1200000) * 100)] for x, y in points]


def carried_on(line, ids, ways_at, nodes):
    """A way's line with BEYOND m of what leads on most nearly straight at its ends, or straight on."""
    for _ in range(2):
        (x0, y0), (x1, y1) = line.coords[0], line.coords[1]
        size = math.dist((x0, y0), (x1, y1))
        d = (x0 - x1) / size, (y0 - y1) / size
        best = 0.5, (x0 + d[0] * BEYOND, y0 + d[1] * BEYOND)
        for other in ways_at.get(ids[0], ()):
            for path in (other, other[::-1]):
                if path[0] == ids[0] and path[1] != ids[1]:
                    on = shapely.LineString([nodes[i][:2] for i in path]).interpolate(BEYOND)
                    far = max(math.dist((on.x, on.y), (x0, y0)), 1e-6)
                    best = max(best, (((on.x - x0) * d[0] + (on.y - y0) * d[1]) / far, (on.x, on.y)))
        line, ids = shapely.LineString([best[1], *line.coords]).reverse(), ids[::-1]
    return line


def crossed(tree, shape):
    return [i for i in tree.query(shape, 'intersects') if tree.geometries[i].intersection(shape).length > THROUGH]


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    squares = municipality(351)
    box = (min(e for e, _ in squares) * 1000, min(n for _, n in squares) * 1000,
           max(e for e, _ in squares) * 1000 + 1000, max(n for _, n in squares) * 1000 + 1000)
    houses = shapely.STRtree(under_bridges.areas_of(survey.objects(box, 'LCSF'), 'Gebaeude'))
    shapes = [part for shape in under_bridges.outlines(box, under_bridges.TUNNEL) for part in shapely.get_parts(shape)
              if shapely.area(shapely.intersection(houses.geometries[houses.query(part, 'intersects')], part)).sum() < HOUSE * part.area]
    known = shapely.STRtree([shapely.LineString([(2600000 + e / 10, 1200000 + n / 10) for e, n, _ in t['line']])
                             for t in json.loads((TILES / 'tunnels.json').read_text())])
    nodes, ways = osm.read(osm.only('tunnels', 'w/highway', 'w/railway'))
    ways = [(tags, ids) for tags, ids in ways if (tags.get('highway') or tags.get('railway')) in CLASSES
            and len(ids) > 1 and all(i in nodes for i in ids)]
    ways_at = {}
    for _, ids in ways:
        for end in {ids[0], ids[-1]}:
            ways_at.setdefault(end, []).append(ids)
    lines = [shapely.LineString([nodes[i][:2] for i in ids]) for _, ids in ways]
    tree, through = shapely.STRtree(lines), set()

    def tagged(i, key):
        return ways[i][0].get(key, 'no') != 'no'

    for shape in shapes:
        if not crossed(known, shape):
            here = crossed(tree, shape)
            through.update([i for i in here if tagged(i, 'tunnel')]
                           or [i for i in here if not tagged(i, 'bridge') and any(tagged(j, 'bridge') for j in here)])
    found = {'outlines': sorted([integers(ring.coords[:-1]) for ring in (shape.exterior, *shape.interiors)] for shape in shapes),
             'lines': [{'class': CLASSES[tags.get('highway') or tags['railway']], 'kind': 'road' if 'highway' in tags else 'rail',
                        'name': tags.get('name', ''), 'line': integers(carried_on(lines[i], ids, ways_at, nodes).coords)}
                       for i in sorted(through) for tags, ids in [ways[i]]]}
    (TILES / 'tunnel-outlines.json').write_text('{\n' + ',\n'.join(
        f' "{key}": [\n' + ',\n'.join('  ' + json.dumps(row, separators=(',', ':'), ensure_ascii=False) for row in rows) + '\n ]'
        for key, rows in found.items()) + '\n}\n')
    write_index('tunnel-outlines', {}, {
        'sources': {'Cadastral survey (tunnels and underpasses)': survey.SOURCE,
                    'OpenStreetMap (tunnels)': {'url': 'https://www.openstreetmap.org/copyright', 'licence': '© OpenStreetMap contributors, ODbL'}},
        'file': 'tunnel-outlines.json',
        'about': "the covers' outlines, each a ring and those of its holes, and the lines through those that tunnels.json has none "
                 'for, in cm east and north of 2 600 000 / 1 200 000'}, replace=True)
    print(', '.join(f'{len(rows)} {key}' for key, rows in found.items()))


if __name__ == '__main__':
    main()
