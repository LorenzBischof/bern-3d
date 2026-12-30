"""The sports fields whose lines, goals and nets are drawn, into tiles/sports.json: where a pitch of OpenStreetMap's has
one sport of RULES and its field that sport's size. pitch_markings.py paints them, pitch_equipment.py has what stands on them.

    nix develop -c python3 source/swisssports.py

Where the field lies is swissTLM3D's (TLM_SPORTBAUTE_PLY), whose outlines follow the outermost lines: on the aerial photo
they mostly lie on them within some 0.2 m (up to 2 m where the outline is skewed, as the field drawn is a rectangle), and a surface with two tennis courts has two. OpenStreetMap's outline mostly is
the edge of the surface, some metres further out; it is the field where swissTLM3D has none of that size and it has that size
itself, and a beach volleyball court lies in the middle of its sand.

Left out, with only their surface's colour: pitches for several sports or none named, odd shapes, and
other sizes. Among them are the small football pitches, as some have lines (of every kind) and most only goals that
stand anywhere, and the school yards of 40 by 20 m tagged as basketball, which have the lines of many sports.

Reads swissTLM3D directly from data.geo.admin.ch with GDAL range requests, as swissstairs.py does (some 1 MB), and
OpenStreetMap from osm.py's extract."""
import math, sys
from collections import Counter

import numpy as np
import shapely

import osm
from ground_surfaces import on_the_ground, read
from pitch_markings import FILE
from swissdata import municipality, write_index, write_rows
from swissstairs import RELEASE, fetch

LAYER = 'TLM_BAUTEN/swissTLM3D_TLM_SPORTBAUTE_PLY.shp'
SOURCES = {
    f'swissTLM3D {RELEASE}, Bauten (Sportplätze)': {
        'url': 'https://www.swisstopo.admin.ch/en/landscape-model-swisstlm3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'OpenStreetMap (sports pitches)': {'url': osm.URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'}}
# each sport's field, m: its length, from and to, and its width; half a metre more either way than football's rules
RULES = {'soccer': ((89.5, 120.5), (44.5, 90.5)), 'tennis': ((23.2, 24.6), (10.5, 11.5)), 'basketball': ((25.5, 28.6), (13.8, 15.5)),
         'handball': ((38, 44), (18, 22)), 'beachvolleyball': ((15.5, 16.6), (7.6, 8.9))}
ALSO = {'team_handball': 'handball'}
FIXED = {'tennis': (23.77, 10.97), 'beachvolleyball': (16, 8)}   # these have one size, whatever the outline's error
SAND = (19, 28.5), (10, 16.6)   # m: beach volleyball's court with the free zone round it
FULL = 0.95     # of its smallest rectangle: less is an odd shape


def rectangle(area):
    """An area's smallest rectangle: its middle, its direction (degrees from east to north, along the longer side), length
    and width, or None for an odd shape."""
    corners = shapely.get_coordinates(shapely.minimum_rotated_rectangle(area))
    sides = corners[1:3] - corners[:2]
    long = np.hypot(*sides.T)
    k = int(long[1] > long[0])
    if area.area < FULL * long[0] * long[1]:
        return None
    return corners[:4].mean(0), math.degrees(math.atan2(sides[k, 1], sides[k, 0])) % 180, long[k], long[1 - k]


def fits(found, size):
    return found is not None and all(low <= value <= high for value, (low, high) in zip(found[2:], size))


def fields(features, surveyed):
    """The (sport, middle, direction in degrees, length, width) of each field, from OpenStreetMap's features ((tags,
    shape), as ground_surfaces.read()) and swissTLM3D's sports fields."""
    tree = shapely.STRtree(shapely.centroid(surveyed))
    found = []
    for tags, shape in features:
        sport = ALSO.get(tags.get('sport'), tags.get('sport'))
        if tags.get('leisure') != 'pitch' or sport not in RULES or not on_the_ground(tags):
            continue
        courts = [r for i in sorted(tree.query(shape, 'intersects')) if fits(r := rectangle(surveyed[i]), RULES[sport])]
        own = rectangle(shape)
        if not courts and (fits(own, RULES[sport]) or sport == 'beachvolleyball' and fits(own, SAND)):
            courts = [own]
        # a field that two pitches are mapped on is one
        found += [(sport, middle, along, *FIXED.get(sport, size)) for middle, along, *size in courts
                  if not any(math.dist(middle, other[1]) < size[1] / 2 for other in found)]
    return found


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    keys = municipality(351)
    corners = np.array(sorted(keys)) * 1000
    box = (*corners.min(0).tolist(), *(corners.max(0) + 1000).tolist())
    surveyed = [shapely.Polygon(part[0]) for f in fetch(LAYER, box)
                for part in ([f['geometry']['coordinates']] if f['geometry']['type'] == 'Polygon' else f['geometry']['coordinates'])]
    city = shapely.union_all(shapely.box(*corners.T, *(corners + 1000).T))
    found = [(sport, middle, along, length, width) for sport, middle, along, length, width in fields(read(shapely.box(*box)), shapely.force_2d(surveyed))
             if shapely.dwithin(city, shapely.Point(middle), length / 2)]
    write_rows(FILE, [[sport, *(round(float(v), 2) for v in middle), round(along, 3), round(float(length), 2), round(float(width), 2)]
                      for sport, middle, along, length, width in found])
    print(dict(Counter(sport for sport, *_ in found)), file=sys.stderr)
    write_index('sports', {}, {'sources': SOURCES, 'file': FILE.name, 'about': "the sports fields drawn: the sport, the middle in LV95 m, "
                               'the direction of the long side in degrees from east to north, the length and the width in m'}, replace=True)


if __name__ == '__main__':
    main()
