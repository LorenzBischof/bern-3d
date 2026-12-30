"""Tests of which part of the survey's areas a surface of OpenStreetMap's goes to; no data is needed:

    python3 -m unittest discover -s source -p '*_test.py'"""
import itertools
import unittest

import shapely

from ground_surfaces import MATERIALS, material, surfaces


def box(kind, *corners):
    return kind, [shapely.get_coordinates(shapely.box(*corners)).tolist()]


# a street 8 m wide from west to east with a sidewalk to its south, and one 6 m wide from it to the north, on a meadow
# with a yard and a house
SURVEY = [box('Strasse_Weg', 0, 0, 100, 8), box('Trottoir', 0, -2, 100, 0), box('Strasse_Weg', 47, 8, 53, 60),
          box('Acker_Wiese_Weide', 0, -50, 100, -2), box('Acker_Wiese_Weide', 53, 8, 100, 60), box('Gebaeude', 80, 20, 90, 30)]
numbers = itertools.count(1)


def line(corners, **tags):
    return {'@id': next(numbers), '@type': 'way', **tags}, shapely.LineString(corners)


def area(corners, **tags):
    return {'@id': next(numbers), '@type': 'way', **tags}, shapely.box(*corners)


class Surfaces(unittest.TestCase):
    def of(self, *features):
        return {MATERIALS[m]: a for m, a in surfaces(SURVEY, list(features)).items() if not a.is_empty}

    def same(self, found, wanted, off=0.02):
        self.assertLess(shapely.symmetric_difference(found, wanted).area, off * wanted.area, found)

    def main(self, **tags):
        return line([(-5, 4.5), (105, 4.5)], highway='residential', **tags)

    def side(self, **tags):
        return line([(50, 4.5), (50, 65)], highway='residential', **tags)

    def test_a_street_ends_at_the_one_it_leads_to(self):
        self.same(self.of(self.main(surface='asphalt'), self.side(surface='sett'))['sett'], shapely.box(47, 8, 53, 60))
        self.same(self.of(self.main(surface='sett'), self.side(surface='asphalt'))['sett'], shapely.box(0, 0, 100, 8))
        self.same(self.of(self.main(), self.side(surface='sett'))['sett'], shapely.box(47, 8, 53, 60))

    def test_a_sidewalk_has_its_own(self):
        walk = line([(0, -1), (100, -1)], highway='footway', footway='sidewalk', surface='paving_stones')
        found = self.of(self.main(surface='sett'), walk)
        self.same(found['paving_stones'], shapely.box(0, -2, 100, 0))
        self.same(found['sett'], shapely.box(0, 0, 100, 8))
        # nor does one drawn on the street by mistake count there
        walk = line([(0, 1), (100, 1)], highway='footway', footway='sidewalk', surface='paving_stones')
        self.assertEqual(self.of(self.main(), walk), {})

    def test_a_path_over_the_sidewalk_does_not_count_on_it(self):
        path = line([(20, 4.5), (20, -30)], highway='path', surface='grass')
        self.assertEqual(self.of(self.main(), path), {})

    def test_a_stream_and_a_bay_belong_to_the_street(self):
        survey = [*SURVEY[1:], box('Strasse_Weg', 0, 0, 100, 5), box('Gewaesser_fliessendes', 0, 5, 100, 6),
                  box('Strasse_Weg', 0, 6, 100, 8), box('Strasse_Weg', 10, 8, 16, 14)]
        found = surfaces(survey, [line([(-5, 2), (105, 2)], highway='residential', surface='sett')])[MATERIALS.index('sett')]
        self.same(found, shapely.union_all([shapely.box(0, 0, 100, 5), shapely.box(0, 6, 100, 8), shapely.box(10, 8, 16, 14)]))

        # not a bay that a line of another material runs through, one that only touches, nor a large one
        def bay(shape, *more):
            found = surfaces([*SURVEY[1:2], box('Strasse_Weg', 0, 0, 100, 8), shape], [line([(1, 4), (99, 4)], highway='residential', surface='sett'), *more])
            return shapely.intersection(found[MATERIALS.index('sett')], shapely.box(0, 8.1, 120, 40)).area
        self.assertGreater(bay(box('Strasse_Weg', 10, 8, 16, 14)), 30)
        self.assertLess(bay(box('Strasse_Weg', 10, 8, 16, 14), line([(10, 11), (16, 11)], highway='path', surface='asphalt')), 1)
        self.assertLess(bay(box('Strasse_Weg', 100, 8, 106, 14)), 1)
        self.assertLess(bay(box('Strasse_Weg', 10, 8, 20, 18)), 1)

    def test_a_path_beyond_a_stream_keeps_to_its_side(self):
        survey = [box('Strasse_Weg', 0, 0, 100, 10), box('Gewaesser_fliessendes', 0, 10, 100, 11.5), box('Strasse_Weg', 0, 11.5, 100, 13.5)]
        found = surfaces(survey, [line([(0, 5), (100, 5)], highway='residential', surface='asphalt'),
                                  line([(0, 12.5), (100, 12.5)], highway='path', surface='gravel')])
        self.same(found[MATERIALS.index('gravel')], shapely.box(0, 11.5, 100, 13.5))

    def test_a_line_alongside_shares_the_street(self):
        path = line([(0, 7), (100, 7)], highway='cycleway', surface='gravel')
        found = self.of(line([(0, 3), (100, 3)], highway='residential', surface='sett'), path)
        self.same(found['gravel'], shapely.box(0, 5, 100, 8))
        self.same(found['sett'], shapely.box(0, 0, 100, 5))

    def test_what_says_nothing(self):
        for surface in ('paved', 'unpaved', 'asphalt:lanes', 'asphalt'):
            self.assertEqual(self.of(self.main(surface=surface)), {}, surface)
        for tags in ({'tunnel': 'yes'}, {'bridge': 'yes'}, {'layer': '1'}):
            self.assertEqual(self.of(self.main(surface='sett', **tags)), {}, tags)
        self.assertEqual(material({'surface': 'cobblestone'}), MATERIALS.index('sett'))

    def test_areas(self):
        pitch = area((60, 10, 95, 40), leisure='pitch', surface='tartan')
        house = shapely.box(80, 20, 90, 30)
        self.same(self.of(pitch)['tartan'], shapely.box(60, 10, 95, 40) - house)
        self.assertEqual(self.of(area((60, 10, 95, 40), leisure='pitch', surface='tartan', location='roof')), {})
        # a smaller one lies on it, also one that says nothing
        inner = area((62, 12, 72, 22), leisure='playground', surface='sand')
        found = self.of(pitch, inner)
        self.same(found['sand'], shapely.box(62, 12, 72, 22))
        self.same(found['tartan'], shapely.box(60, 10, 95, 40) - house - shapely.box(62, 12, 72, 22))
        self.same(self.of(pitch, area((62, 12, 72, 22), leisure='playground'))['tartan'], found['tartan'])
        # drawn a little over the street, it stops at it; asphalt counts off the streets
        self.same(self.of(area((60, 5, 75, 40), leisure='pitch', surface='asphalt'))['asphalt'], shapely.box(60, 8, 75, 40))
        # nor does it take a street's away
        self.same(self.of(self.main(), self.side(surface='gravel'), area((30, 10, 70, 58), leisure='playground'))['gravel'],
                  shapely.box(47, 8, 53, 60))
        # a closed track is the line one runs along, unless it is said to be an area
        ring = area((60, 10, 75, 40), leisure='track', surface='sand')
        self.assertEqual(self.of(ring), {})
        self.assertIn('sand', self.of(({**ring[0], 'area': 'yes'}, ring[1])))


if __name__ == '__main__':
    unittest.main()
