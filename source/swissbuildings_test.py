import unittest
from unittest import mock

import swissbuildings
from swissbuildings import OLDER_YEARS, roof_colours

SHADED, PANELS, LIT, OLD, TREE = (20, 18, 24), (35, 36, 44), (150, 120, 100), (130, 125, 120), (80, 115, 77)


class RoofColours(unittest.TestCase):
    def colours(self, photos):
        """The colour of a roof that has these in the photos, {year or None for the current one: colour}, and the photos asked for."""
        asked = []

        def fetch(url, name):
            year = next((y for y in OLDER_YEARS if f'TIME={y}' in url), None)
            asked.append(year)
            return photos[year]

        with mock.patch.multiple(swissbuildings, fetch=fetch, read_png=lambda photo: photo, roof_colour=lambda s, photo, box: photo):
            return roof_colours({(1,): []}, (2600, 1199))[1,], asked

    def test_lit_needs_no_older_photo(self):
        self.assertEqual(self.colours({None: LIT}), (LIT, [None]))

    def test_shaded_takes_the_first_older_photo_with_light(self):
        first, second = OLDER_YEARS
        self.assertEqual(self.colours({None: SHADED, first: OLD}), (OLD, [None, first]))
        self.assertEqual(self.colours({None: SHADED, first: SHADED, second: OLD}), (OLD, [None, first, second]))

    def test_green_only_if_no_other_year_has_light(self):
        first, second = OLDER_YEARS
        self.assertEqual(self.colours({None: SHADED, first: TREE, second: OLD})[0], OLD)
        self.assertEqual(self.colours({None: SHADED, first: TREE, second: SHADED})[0], TREE)

    def test_dark_in_all_keeps_the_current_colour(self):
        self.assertEqual(self.colours({None: PANELS} | {y: SHADED for y in OLDER_YEARS})[0], PANELS)

    def test_no_roof_has_no_colour(self):
        self.assertEqual(self.colours({None: None}), (None, [None]))


if __name__ == '__main__':
    unittest.main()
