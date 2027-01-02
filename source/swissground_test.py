"""Tests of which squares swissground.py makes again; no data is needed:

    python3 -m unittest discover -s source -p '*_test.py'"""
import unittest
from unittest import mock

import numpy as np
import shapely

import digests
import swissground
from covered_stairs import Surface
from platforms import Platform

SQUARE = (2600, 1200)
ITEMS = {f'{e}-{n}': (f'alti-{e}-{n}', '') for e in range(2598, 2603) for n in range(1198, 1203)}


def ring(e, n, size=5):
    return [(e, n), (e + size, n), (e + size, n + size), (e, n + size), (e, n)]


def stair(e, n):
    return {'line': [(e, n), (e + 5, n)], 'width': 1.2}


class MadeFrom(unittest.TestCase):
    def digest(self, survey=(), stripes=(), scan='scan', items=ITEMS, osm_steps=(), tlm_stairs=(), surfaces=None, platforms=(), covered=()):
        """Of SQUARE, with the survey's objects (layer, kind, corner) and the crossings' stripes (corners)."""
        def objects(box, layer):
            for of, kind, (e, n) in survey:
                if of == layer and box[0] <= e <= box[2] and box[1] <= n <= box[3]:
                    yield kind, [ring(e, n)]
        with (mock.patch.object(swissground, 'survey_objects', objects),
              mock.patch.object(swissground, 'read_crossings', lambda name: [shapely.Polygon(ring(*s)) for s in stripes
                                                                             if name == f'{s[0] // 1000}-{s[1] // 1000}']),
              mock.patch.object(swissground, 'read_markings', lambda name: {p: [] for p in swissground.PAINTS}),
              mock.patch.object(swissground, 'scanned_ground', lambda reach: (np.zeros((0, 3)), shapely.Polygon())),
              mock.patch.object(swissground, 'scan_item', lambda sheet: (scan, ''))):
            return swissground.made_from(SQUARE, swissground.inputs(SQUARE, osm_steps, tlm_stairs, surfaces, platforms=(platforms, ()), covered=covered), items)

    def test_what_is_near_counts(self):
        for name, change in {'land cover': {'survey': [('LCSF', 'Trottoir', (2600500, 1200500))]},
                             'the next square, near': {'survey': [('LCSF', 'Trottoir', (2601020, 1200500))]},
                             'steps': {'survey': [('SOLI', 'wichtige_Treppe', (2600500, 1200500))]},
                             'a bridge': {'survey': [('SOSF', 'Bruecke_Passerelle', (2600500, 1200500))]},
                             'a crossing': {'stripes': [(2600500, 1200500)]},
                             'a crossing of the next square, near': {'stripes': [(2601020, 1200500)]},
                             "OpenStreetMap's stairs": {'osm_steps': [stair(2600500, 1200500)]},
                             "swissTLM3D's stairs": {'tlm_stairs': [stair(2600500, 1200500)]},
                             'a stair of the next square, near': {'osm_steps': [stair(2601020, 1200500)]},
                             'a surface': {'surfaces': {3: shapely.box(2600500, 1200500, 2600505, 1200505)}},
                             'a platform': {'platforms': [Platform(shapely.box(2600500, 1200500, 2600505, 1200600), [np.zeros((2, 3))])]},
                             'a covered stair': {'covered': [Surface(np.array([[(2600500, 1200500, 9), (2600505, 1200500, 9), (2600500, 1200505, 9)]], float))]},
                             'a newer scan': {'scan': 'newer'},
                             'newer heights beside it': {'items': ITEMS | {'2601-1200': ('newer', '')}}}.items():
            with self.subTest(name):
                self.assertNotEqual(self.digest(**change), self.digest())

    def test_the_rest_does_not(self):
        for name, change in {'far': {'survey': [('LCSF', 'Trottoir', (2602500, 1200500))]},
                             'tracks': {'survey': [('SOLI', 'Bahngeleise', (2600500, 1200500))]},
                             'a crossing of the next square, far': {'stripes': [(2601500, 1200500)]},
                             'stairs of the next square, far': {'osm_steps': [stair(2601500, 1200500)],
                                                                'tlm_stairs': [stair(2601500, 1200500)]},
                             'a surface of the next square, far': {'surfaces': {3: shapely.box(2601500, 1200500, 2601505, 1200505)}},
                             'a platform of the next square, far': {'platforms': [Platform(shapely.box(2601500, 1200500, 2601505, 1200600), [np.zeros((2, 3))])]},
                             'heights elsewhere': {'items': ITEMS | {'2602-1200': ('newer', '')}}}.items():
            with self.subTest(name):
                self.assertEqual(self.digest(**change), self.digest())

    def test_which_squares_there_are_does_not(self):
        self.assertFalse([name for name in digests.code('swissground.py', 'packed_square') if name.startswith('area.py')])


if __name__ == '__main__':
    unittest.main()
