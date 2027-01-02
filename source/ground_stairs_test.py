"""Tests for source/ground_stairs.py: 3D step decomposition, cheek walls, height solving,
synthesized steps, cross-square consistency and deduplication."""
import unittest

import numpy as np
import shapely

from ground_stairs import collect_stairs, decompose_stair, join_surveyed, path_sides, solve_step_heights


def ring(*box):
    return [list(shapely.box(*box).exterior.coords)]


class GroundStairsTest(unittest.TestCase):
    def test_mesh_fills_exact_terrain_cut_even_with_small_edge_slivers(self):
        from ground_stairs import build_stairs_mesh

        class Tin:
            points = np.array([[0., 0.], [3., 0.], [3., 2.], [0., 2.], [4., 0.]])
            triangles = np.array([[0, 1, 2], [2, 3, 0], [1, 4, 2]])
            walk = np.zeros(3, bool)
            walk_area = shapely.Polygon()
            platforms = None
            heights = 500. + points[triangles][:, :, 0] / 2

            def ground_heights(self, xy):
                return 500. + xy[:, 0] / 2

        spec = dict(poly=shapely.box(0.004, -0.003, 2.996, 2.004), soli=[])
        kinds = dict(Treppe=1, Stufenkante=2, Randstein=3)
        replaced, vertices, triangles, cover = build_stairs_mesh([spec], Tin(), (0, 0, 4, 2), kinds)
        self.assertEqual(replaced.tolist(), [True, True, False])
        self.assertIn(2, cover)
        xy = np.rint(vertices[triangles, :2] * 1000).astype(np.int64)
        a, b = xy[:, 1] - xy[:, 0], xy[:, 2] - xy[:, 0]
        area2 = a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]
        self.assertTrue((area2 >= 0).all())
        self.assertEqual(area2.sum(), 2 * 3000 * 2000)

    def test_surveyed_steps_uniform_risers(self):
        # 10-step straight stair climbing east from x=0..3 m (0.30 m treads), rising 0..1.60 m,
        # with noisy terrain in the middle and a steep sideways slope across y.
        poly = shapely.box(0.0, 0.0, 3.0, 2.0)
        soli = [shapely.LineString([(0.3 * k, 0.002), (0.3 * k, 1.998)]) for k in range(1, 10)]
        rng = np.random.default_rng(7)

        def noisy_slope(xy):
            xy = np.asarray(xy, float).reshape(-1, 2)
            # true climb along x plus sideways slope along y and bumps
            base = 500.0 + (1.6 / 3.0) * xy[:, 0] + 0.5 * (xy[:, 1] - 1.0)
            bump = 0.08 * np.sin(xy[:, 0] * 4.0)
            return base + bump

        spec = {'poly': poly, 'soli': soli, 'osm_line': None, 'step_count': None, 'source': 'survey'}
        treads, cheeks = decompose_stair(spec, noisy_slope)
        self.assertEqual(len(treads), 10)
        self.assertEqual(len(cheeks), 0)

        z = solve_step_heights(treads, noisy_slope)
        self.assertIsNotNone(z)
        # Sort by centroid x and verify strictly monotonic, smooth risers (~16 cm)
        order = np.argsort([c.centroid.x for c in treads])
        zs = z[order]
        diffs = np.diff(zs)
        self.assertTrue((diffs > 0.10).all(), f'non-monotonic or tiny risers: {diffs}')
        self.assertTrue((diffs < 0.22).all(), f'oversized risers: {diffs}')
        # Equal-riser smoothing keeps adjacent risers close
        self.assertLess(np.std(diffs), 0.02, f'risers too uneven: {diffs}')

    def test_equal_risers_over_terraces(self):
        # 40 steps beside three garden terraces, which the ground under the stair's roof is taken from
        poly = shapely.box(0.0, 0.0, 12.0, 2.0)
        soli = [shapely.LineString([(0.3 * k, 0.002), (0.3 * k, 1.998)]) for k in range(1, 40)]
        terraces = lambda xy: 500.0 + np.select([np.asarray(xy)[:, 0] < 4, np.asarray(xy)[:, 0] < 8], [0.0, 3.0], 6.4)
        treads, _ = decompose_stair({'poly': poly, 'soli': soli, 'osm_line': None, 'step_count': None, 'source': 'survey'}, terraces)
        z = np.sort(solve_step_heights(treads, terraces))
        self.assertLess(np.ptp(np.diff(z)), 0.01)
        self.assertAlmostEqual(np.diff(z).mean(), 6.4 / 39, delta=0.03)

    def test_cheek_wall_detected_and_excluded_from_treads(self):
        # 2.5 m wide stair with a 0.25 m cheek strip along y=0..0.25 and 10 steps in y=0.25..2.5
        poly = shapely.box(0.0, 0.0, 3.0, 2.5)
        soli = [shapely.LineString([(0.0, 0.25), (3.0, 0.25)])] + [
            shapely.LineString([(0.3 * k, 0.25), (0.3 * k, 2.5)]) for k in range(1, 10)
        ]
        slope = lambda xy: 500.0 + (1.8 / 3.0) * np.asarray(xy, float).reshape(-1, 2)[:, 0]
        spec = {'poly': poly, 'soli': soli, 'osm_line': None, 'step_count': None, 'source': 'survey'}
        treads, cheeks = decompose_stair(spec, slope)
        self.assertEqual(len(treads), 10)
        self.assertEqual(len(cheeks), 1)
        z = solve_step_heights(treads, slope)
        self.assertIsNotNone(z)
        self.assertAlmostEqual(float(z.max() - z.min()), 1.62, delta=0.15)

    def test_synthesized_steps_without_soli(self):
        # Surveyed stair without SOLI lines, plus OSM step_count=8
        poly = shapely.box(0.0, 0.0, 2.4, 1.5)
        slope = lambda xy: 510.0 + (1.3 / 2.4) * np.asarray(xy, float).reshape(-1, 2)[:, 0]
        spec = {'poly': poly, 'soli': [], 'osm_line': shapely.LineString([(0, 0.75), (2.4, 0.75)]),
                'step_count': 8, 'source': 'survey'}
        treads, cheeks = decompose_stair(spec, slope)
        self.assertEqual(len(treads), 8)
        self.assertEqual(len(cheeks), 0)
        z = solve_step_heights(treads, slope)
        self.assertIsNotNone(z)
        self.assertTrue((np.diff(np.sort(z)) > 0.10).all())

    def test_flat_polygon_left_flat(self):
        poly = shapely.box(0.0, 0.0, 2.0, 2.0)
        soli = [shapely.LineString([(0.5 * k, 0.0), (0.5 * k, 2.0)]) for k in range(1, 4)]
        flat = lambda xy: np.full(len(np.asarray(xy, float).reshape(-1, 2)), 500.0)
        spec = {'poly': poly, 'soli': soli, 'osm_line': None, 'step_count': None, 'source': 'survey'}
        treads, _ = decompose_stair(spec, flat)
        z = solve_step_heights(treads, flat)
        self.assertIsNone(z)

    def test_dedup_osm_and_tlm_against_survey(self):
        reach = (0.0, 0.0, 100.0, 100.0)
        sosf = [[[(10.0, 10.0), (13.0, 10.0), (13.0, 12.0), (10.0, 12.0), (10.0, 10.0)]]]
        osm_steps = [
            # Overlaps survey -> should NOT duplicate
            {'line': [(10.0, 11.0), (13.0, 11.0)], 'step_count': 9, 'width': None, 'outdoor': True, 'handrail': 'yes'},
            # Separate outdoor stair -> should be added
            {'line': [(40.0, 40.0), (44.0, 40.0)], 'step_count': 10, 'width': 1.6, 'outdoor': True, 'handrail': None},
            # Indoor stair -> ignored
            {'line': [(60.0, 60.0), (64.0, 60.0)], 'step_count': 10, 'width': 1.6, 'outdoor': False, 'handrail': None},
        ]
        tlm_stairs = [
            # Overlaps OSM -> ignored
            {'line': [(40.0, 40.5), (44.0, 40.5)], 'width': 1.2, 'kind': 'Treppe'},
            # Bridge with stairs -> ignored
            {'line': [(70.0, 70.0), (75.0, 70.0)], 'width': 1.2, 'kind': 'Bruecke mit Treppe'},
            # Separate outdoor TLM stair -> added
            {'line': [(80.0, 80.0), (85.0, 80.0)], 'width': 1.2, 'kind': 'Treppe'},
        ]
        specs = collect_stairs(reach, sosf, [], {}, osm_steps, tlm_stairs)
        sources = [s['source'] for s in specs]
        self.assertEqual(sources, ['survey', 'osm', 'tlm'])
        self.assertEqual(specs[0]['step_count'], 9)

    def test_multi_segment_osm_stair_splits_into_straight_flights_with_landing(self):
        # L-shaped OSM stair: 4 m east, then 4 m north, climbing steadily
        line = shapely.LineString([(0.0, 0.0), (4.0, 0.0), (4.0, 4.0)])
        poly = shapely.buffer(line, 0.8, cap_style='flat', join_style='mitre', mitre_limit=2.0)

        def climb(xy):
            xy = np.asarray(xy, float).reshape(-1, 2)
            # Distance along the L path
            return 500.0 + 0.45 * (np.clip(xy[:, 0], 0, 4) + np.clip(xy[:, 1], 0, 4))

        spec = {'poly': poly, 'soli': [], 'osm_line': line, 'step_count': None, 'width': 1.6, 'source': 'osm'}
        treads, cheeks = decompose_stair(spec, climb)
        self.assertGreaterEqual(len(treads), 12)
        self.assertEqual(len(cheeks), 0)
        z = solve_step_heights(treads, climb)
        self.assertIsNotNone(z)
        self.assertGreater(float(z.max() - z.min()), 2.5)

    def test_surveyed_landing_between_flights_is_one_flat_step(self):
        # Two flights of ten steps with a landing of 3 m between, each an area of its own, on ground that a coarse
        # terrain model slopes evenly; beside the lower flight a wall that is an area too.
        sosf = [ring(0, 0, 3, 2), ring(3, 0, 6, 2), ring(6, 0, 9, 2), ring(0, 2, 3, 2.3)]
        soli = [[(x + 0.3 * k, 0), (x + 0.3 * k, 2)] for x in (0, 6) for k in range(1, 10)]
        slope = lambda xy: 500.0 + 0.4 * np.asarray(xy, float).reshape(-1, 2)[:, 0]
        specs = join_surveyed(collect_stairs((-10, -10, 20, 20), sosf, soli, {}), slope)
        self.assertEqual(len(specs), 1)
        treads, cheeks = decompose_stair(specs[0], slope)
        self.assertEqual((len(treads), len(cheeks)), (21, 1))
        self.assertAlmostEqual(max(t.area for t in treads), 6, places=2)
        z = solve_step_heights(treads, slope)
        rise = np.diff(z[np.argsort([t.centroid.x for t in treads])])
        self.assertTrue((rise > 0.1).all() and (rise < 0.22).all(), rise)

    def test_step_edges_that_end_short_of_the_side_still_divide(self):
        poly = shapely.box(0, 0, 3, 2)
        soli = [shapely.LineString([(0.3 * k, 0), (0.3 * k, 2 - 0.02 * k)]) for k in range(1, 10)]
        slope = lambda xy: 500.0 + 0.5 * np.asarray(xy, float).reshape(-1, 2)[:, 0]
        treads, _ = decompose_stair({'poly': poly, 'soli': soli}, slope)
        self.assertEqual(len(treads), 10)

    def test_long_steep_area_without_step_edges_stays_a_flight(self):
        soli = [[(0.3 * k, 0), (0.3 * k, 2)] for k in range(1, 10)]
        slope = lambda xy: 500.0 + 0.5 * np.asarray(xy, float).reshape(-1, 2)[:, 0]
        specs = collect_stairs((-10, -10, 20, 20), [ring(0, 0, 3, 2), ring(3, 0, 9, 2)], soli, {})
        self.assertEqual(len(join_surveyed(specs, slope)), 2)

    def test_step_edge_through_two_joined_areas_counts_once(self):
        soli = [[(0.3 * k, 0), (0.3 * k, 3.8)] for k in range(1, 10)]
        slope = lambda xy: 500.0 + 0.5 * np.asarray(xy, float).reshape(-1, 2)[:, 0]
        specs = join_surveyed(collect_stairs((-10, -10, 20, 20), [ring(0, 0, 3, 2), ring(0, 2, 3, 4)], soli, {}), slope)
        self.assertEqual([len(s['soli']) for s in specs], [9])
        self.assertEqual(len(decompose_stair(specs[0], slope)[0]), 20)

    def test_osm_steps_on_a_path_fill_it_and_others_end_at_the_street(self):
        path = [[(0, 0), (30, 0), (30, 2.4), (0, 2.4), (0, 0)]]
        covers = {'Strasse_Weg': [path]}
        steps = [{'line': line, 'step_count': None, 'width': None, 'outdoor': True}
                 for line in ([(5, 0.9), (9, 0.9)], [(20, 1.2), (20, 9)])]
        along, up = collect_stairs((-10, -10, 40, 40), [], [], covers, steps)
        beyond, = collect_stairs((-10, -10, 40, 40), [], [], covers, [{**steps[0], 'line': [(22, 1.2), (32, 1.2)]}])
        np.testing.assert_allclose(beyond['poly'].bounds, (22, 0, 32, 2.4), atol=0.01)
        np.testing.assert_allclose(along['poly'].bounds, (5, 0, 9, 2.4), atol=0.01)
        self.assertAlmostEqual(up['poly'].bounds[1], 2.4)
        stripes = [shapely.box(x, 0, x + 0.5, 2.4) for x in (6, 7, 8)]
        self.assertEqual([s['source'] for s in collect_stairs((-10, -10, 40, 40), [], [], covers, steps[:1], (), stripes)], [])
        street = shapely.Polygon(path[0])
        np.testing.assert_allclose(path_sides(shapely.LineString(steps[0]['line']), street), (0.9, 1.5))
        self.assertIsNone(path_sides(shapely.LineString(steps[1]['line']), street))
        self.assertIsNone(path_sides(shapely.LineString([(5, 0), (9, 0)]), shapely.box(-9, -9, 30, 30)))

    def test_long_synthesized_flight_inserts_intermediate_landing(self):
        # 12 m straight flight climbing 4.5 m (~27 steps) -> should insert an intermediate landing
        poly = shapely.box(0.0, 0.0, 12.0, 1.8)
        slope = lambda xy: 500.0 + (4.5 / 12.0) * np.asarray(xy, float).reshape(-1, 2)[:, 0]
        spec = {'poly': poly, 'soli': [], 'osm_line': None, 'step_count': None, 'width': 1.8, 'source': 'survey'}
        treads, _ = decompose_stair(spec, slope)
        areas = sorted(c.area for c in treads)
        # Landing cell should be noticeably wider than regular treads
        self.assertGreater(areas[-1], 2.0 * np.median(areas))

    def test_top_tread_never_rises_above_terrace_on_noisy_terrain(self):
        # Mimics Casino Bern: lower steps rising to a large upper terrace, where terrain noise
        # makes the last narrow tread slightly higher than the terrace.
        treads = [
            shapely.box(0.0, 0.0, 0.35, 6.0),   # 0: bottom step
            shapely.box(0.35, 0.0, 0.70, 6.0),  # 1: step 2
            shapely.box(0.70, 0.0, 1.05, 6.0),  # 2: step 3
            shapely.box(1.05, 0.0, 1.40, 6.0),  # 3: step 4 (noisy hump!)
            shapely.box(1.40, 0.0, 6.40, 6.0),  # 4: large top terrace (30 m²)
        ]
        raw = [539.40, 539.56, 539.72, 540.15, 540.04]   # step 3 bumped 11 cm above terrace

        def terrain(xy):
            xy = np.asarray(xy, float).reshape(-1, 2)
            out = np.empty(len(xy), float)
            for idx, (x, _) in enumerate(xy):
                if x < 0.35: out[idx] = raw[0]
                elif x < 0.70: out[idx] = raw[1]
                elif x < 1.05: out[idx] = raw[2]
                elif x < 1.40: out[idx] = raw[3]
                else: out[idx] = raw[4]
            return out

        z = solve_step_heights(treads, terrain)
        self.assertIsNotNone(z)
        # Strictly ascending into the terrace: step 3 must be BELOW terrace 4!
        self.assertTrue((np.diff(z) > 0.08).all(), f'expected strictly rising into terrace, got {z}')

    def test_gentle_slope_makes_long_steps(self):
        # Gentle 8% garden stair: 10 m long, 0.80 m rise -> ~5 long treads (~2 m each) with ~16 cm risers
        poly = shapely.box(0.0, 0.0, 10.0, 1.6)
        slope = lambda xy: 500.0 + 0.08 * np.asarray(xy, float).reshape(-1, 2)[:, 0]
        spec = {'poly': poly, 'soli': [], 'osm_line': None, 'step_count': None, 'width': 1.6, 'source': 'survey'}
        treads, _ = decompose_stair(spec, slope)
        self.assertEqual(len(treads), 5)
        z = solve_step_heights(treads, slope)
        self.assertIsNotNone(z)
        self.assertTrue((np.diff(np.sort(z)) > 0.10).all())

    def test_cheek_keeps_slope_at_last_step(self):
        from ground_stairs import _cheek_profile, CHEEK_RAISE
        side = shapely.box(-.4, 1, 3, 1.25)
        cells = [shapely.box(i * .3, 0, (i + 1) * .3, 1) for i in range(10)]
        origin, axis, x, h = _cheek_profile(side, cells, 500 + np.arange(10) * .16)
        probe = np.array([[-.3, 1.1], [0, 1.1], [.3, 1.1]])
        np.testing.assert_allclose(np.interp((probe - origin) @ axis, x, h),
                                   np.array([499.76, 499.92, 500.08]) + CHEEK_RAISE)


if __name__ == '__main__':
    unittest.main()
