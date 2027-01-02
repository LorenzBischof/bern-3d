"""Tests of bernmarkings.py's deterministic parking, lane, yield, stop, bike-box and red-surface rules:

    nix develop -c python3 -m unittest discover -s source -p '*_test.py'"""
import importlib.util
import unittest
from types import SimpleNamespace
from unittest.mock import patch

NEED = all(importlib.util.find_spec(m) for m in ('numpy', 'scipy', 'shapely'))
if NEED:
    import numpy as np
    import shapely
    import bernmarkings as bm
    import swisscrossings as sc


class FakePhoto:
    """Deterministic photo stub for testing red-paint detection without network or files."""

    def __init__(self, red_zone=None, lit=True):
        self.red_zone = red_zone
        self.lit = lit

    def sample_red(self, points):
        pts = np.asarray(points, float)
        lit = np.full(len(pts), self.lit, bool)
        if self.red_zone is None or not len(pts):
            return np.zeros(len(pts), bool), lit
        red = shapely.contains_xy(self.red_zone, pts[:, 0], pts[:, 1])
        return red, lit


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class ParkingSpaces(unittest.TestCase):
    def lines(self, ring, spaces, edge=((-100, -100), (100, -100))):
        at = np.array([2600000, 1200000])
        found = bm.space_lines([tuple(p + at) for p in ring], spaces, shapely.LineString(edge + at))
        return [shapely.get_coordinates(l) - at for l in found]

    def test_square_to_the_street(self):
        lines = self.lines([(0, 0), (10, 0), (10, 5), (0, 5)], 4)
        self.assertEqual(len(lines), 3)
        for line, x in zip(lines, (2.5, 5, 7.5)):
            np.testing.assert_allclose(sorted(map(tuple, line)), [(x, 0), (x, 5)], atol=1e-6)

    def test_slanted_as_the_ends(self):
        lines = self.lines([(0, 0), (14, 0), (18, 4), (4, 4)], 4)
        self.assertEqual(len(lines), 3)
        for line in lines:
            u = np.abs(line[1] - line[0])
            self.assertAlmostEqual(u[0], u[1], places=6)

    def test_none_along_the_street_or_of_unusual_width(self):
        self.assertEqual(self.lines([(0, 0), (16, 0), (16, 2), (0, 2)], 3), [])
        self.assertEqual(self.lines([(0, 0), (10, 0), (10, 5), (0, 5)], 7), [])
        self.assertEqual(self.lines([(0, 0), (10, 0), (10, 5), (0, 5)], 1), [])

    def test_two_rows_back_to_back(self):
        # one row of six and one of three, and the line between them
        lines = self.lines([(0, 0), (15, 0), (15, 5), (7.5, 5), (7.5, 10), (0, 10)], 9)
        between = [l for l in lines if np.ptp(l[:, 0]) < 1e-6]
        self.assertEqual(len(between), 5 + 2)
        middle = [l for l in lines if np.allclose(l[:, 1], 5)]
        self.assertEqual(len(between) + len(middle), len(lines))
        self.assertAlmostEqual(sum(np.ptp(l[:, 0]) for l in middle), 15, places=6)

    def test_none_where_a_notch_makes_three_rows(self):
        notched = [(0, 0), (30, 0), (30, 10), (17.5, 10), (17.5, 5), (12.5, 5), (12.5, 10), (0, 10)]
        self.assertEqual(self.lines(notched, 18), [])

    def test_tapered_row_from_either_end(self):
        # 3.2 m deep at one end, 5 m at the other
        row = [(0, 0), (12.5, 0), (12.5, 5), (0, 3.2)]
        self.assertEqual(len(self.lines(row, 5)), 4)
        self.assertEqual(len(self.lines([(12.5 - x, y) for x, y in row], 5)), 4)

    def test_none_where_a_half_is_no_row(self):
        self.assertEqual(self.lines([(0.74, 0), (0.88, 7.83), (8.09, 6.29), (1.65, 7.72), (0.32, 8.91)], 8), [])

    def test_square_pair_backs_onto_the_edge(self):
        pair = [(0, 0), (5, 0), (5, 5), (0, 5)]
        north, east = ((-9, 5.2), (9, 5.2)), ((5.2, -9), (5.2, 9))
        self.assertAlmostEqual(np.ptp(self.lines(pair, 2, north)[0][:, 0]), 0, places=6)
        self.assertAlmostEqual(np.ptp(self.lines(pair, 2, east)[0][:, 1]), 0, places=6)


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class LaneLayout(unittest.TestCase):
    def test_lane_values_ordering(self):
        # One-way forward: OSM left->right reverses to right->left (k=0 rightmost)
        tags = {'lanes': '3', 'oneway': 'yes', 'bus:lanes': 'no|yes|designated'}
        self.assertEqual(bm.lane_values(tags, 'bus:lanes', 3), ['designated', 'yes', 'no'])
        # One-way backward (-1): OSM left->right in backward travel matches right->left of way
        tags = {'lanes': '2', 'oneway': '-1', 'bus:lanes': 'yes|designated'}
        self.assertEqual(bm.lane_values(tags, 'bus:lanes', 2), ['yes', 'designated'])
        # Two-way with :forward and :backward
        tags = {'lanes': '3', 'lanes:forward': '2', 'lanes:backward': '1',
                'bus:lanes:forward': 'yes|designated', 'bus:lanes:backward': 'designated'}
        self.assertEqual(bm.lane_values(tags, 'bus:lanes', 3), ['designated', 'yes', 'designated'])

    def test_dividers_bus_and_change_lanes(self):
        # Bus lane on rightmost forward lane -> yellow solid divider between lane 0 and 1
        lay = bm.layout({'lanes': '2', 'oneway': 'yes', 'bus:lanes': 'yes|designated'})
        self.assertEqual(lay['bus_lanes'], (True, False))
        self.assertEqual(lay['dividers'], (('yellow', True),))
        # Explicit change:lanes=no|no -> solid white divider
        lay = bm.layout({'lanes': '2', 'oneway': 'yes', 'change:lanes': 'no|no'})
        self.assertEqual(lay['dividers'], (('white', True),))
        # only_left|only_right forbids crossing the shared divider in both directions
        lay = bm.layout({'lanes': '2', 'oneway': 'yes', 'change:lanes': 'only_left|only_right'})
        self.assertEqual(lay['dividers'], (('white', True),))
        # Backward oneway (-1) reverses left/right relative to way direction
        lay = bm.layout({'lanes': '2', 'oneway': '-1', 'change:lanes': 'only_left|only_right'})
        self.assertEqual(lay['dividers'], (('white', True),))
        # not_left|not_right permits crossing the shared divider from both lanes -> dashed yellow bus divider
        lay = bm.layout({'lanes': '2', 'oneway': 'yes', 'bus:lanes': 'yes|designated',
                         'change:lanes': 'not_left|not_right'})
        self.assertEqual(lay['dividers'], (('yellow', False),))
        lay = bm.layout({'lanes': '2', 'oneway': '-1', 'bus:lanes': 'yes|designated',
                         'change:lanes': 'not_left|not_right'})
        self.assertEqual(lay['dividers'], (('yellow', False),))
        # Plain 2-lane road -> dashed white divider
        lay = bm.layout({'lanes': '2'})
        self.assertEqual(lay['dividers'], (('white', False),))
        # Tunnel or lane_markings=no -> None
        self.assertIsNone(bm.layout({'lanes': '2', 'tunnel': 'yes'}))
        self.assertIsNone(bm.layout({'lanes': '2', 'lane_markings': 'no'}))

    def test_dashes_keep_their_gap_where_bridges_meet(self):
        joint = bm.bridge_lanes.JOINT
        for length in (23, 29, 34, 100):
            first, period = bm.rhythm(length + 2 * joint, bm.GAP, (True, True))
            first -= joint
            last = first + period * ((length - first) // period)
            self.assertAlmostEqual(first + length - last - bm.DASH, period - bm.DASH)   # as between the others
            self.assertLess(abs(period - bm.DASH - bm.GAP), 2.5)
        self.assertEqual(bm.rhythm(30 + joint, bm.GAP, (True, False)), (joint + 3, 9))
        self.assertEqual(bm.rhythm(30 + joint, bm.GAP, (False, True)), (6, 9))
        self.assertEqual(bm.rhythm(30, bm.GAP, (False, False)), (0, 9))

    def test_an_unbroken_line_goes_on_where_bridges_meet(self):
        painted = []
        for ends, on in ((((0, 0), (40.4, 0)), (False, True)), (((40.4, 0), (80, 0)), (True, False))):
            axis = bm.bridge_lanes.longer(shapely.LineString(ends), on)
            area = bm.bridge_lanes.lanes_area(axis, -3.2, 3.2)
            lay = bm.layout({'lanes': '2', 'oneway': 'yes', 'change:lanes': 'no|no'}) | {'goes on': on}
            painted += [shape for *_, shape in bm.lane_lines([(axis, lay)], area, area.buffer(-0.1), *[shapely.box(-99, -99, 199, 99)] * 2)]
        line = shapely.union_all(painted)
        self.assertEqual(line.geom_type, 'Polygon')
        self.assertGreater(line.bounds[2] - line.bounds[0], 80)

    def test_what_a_deck_leaves_of_a_line(self):
        line = lambda length: shapely.box(0, 0, length, bm.LANE_LINE)
        self.assertFalse(bm.whole_dash(line(bm.DASH), 0.5 * line(bm.DASH).area))
        self.assertTrue(bm.whole_dash(line(5), 0.5 * line(5).area))


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class LinesByTracks(unittest.TestCase):
    """A straight street 8 m wide, along x, with tram tracks (their middles' y)."""

    def lines(self, tags, *middles):
        box = shapely.box(-10, -20, 110, 20)
        room = shapely.box(0, -4, 100, 4)
        tracks = [shapely.LineString([(-10, y), (110, y)] if np.isscalar(y) else y) for y in middles]
        return [g for _, _, g in bm.lane_lines([(shapely.LineString([(0, 0), (100, 0)]), bm.layout(tags))],
                                               room, room.buffer(-.1), box, box, tracks=tracks)]

    def middles(self, lines):
        return [g.centroid.y for g in lines]

    def test_midway_between_two_tracks(self):
        found = self.lines({'lanes': '2'}, -0.7, 2.1)
        self.assertGreater(len(found), 8)
        np.testing.assert_allclose(self.middles(found), 0.7, atol=.01)

    def test_midway_past_a_crossover(self):
        found = self.lines({'lanes': '2'}, -0.7, 2.1, ((40, -0.7), (60, 2.1)))
        beyond = [g for g in found if not 40 < g.centroid.x < 60]
        self.assertGreater(len(beyond), 6)
        np.testing.assert_allclose(self.middles(beyond), 0.7, atol=.01)

    def test_as_before_without_tracks(self):
        np.testing.assert_allclose(self.middles(self.lines({'lanes': '2'})), 0, atol=.01)

    def test_beside_the_nearer_rail(self):
        found = self.lines({'lanes': '2', 'oneway': 'yes'}, 0.4)
        self.assertGreater(len(found), 8)
        np.testing.assert_allclose(self.middles(found), 0.4 - 0.5 - bm.RAIL_CLEAR - bm.LANE_LINE / 2, atol=.01)

    def test_none_in_the_middle_of_a_track(self):
        self.assertEqual(self.lines({'lanes': '2'}, 0.0), [])

    def test_solid_line_is_cut_at_a_crossing_track(self):
        solid = {'lanes': '2', 'oneway': 'yes', 'change:lanes': 'no|no'}
        found, = self.lines(solid, ((50, -20), (50, 20)))
        self.assertEqual(len(shapely.get_parts(found)), 3)
        self.assertGreater(found.distance(shapely.LineString([(50.5, -20), (50.5, 20)])), .05)


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class ApproachMarkings(unittest.TestCase):
    def setUp(self):
        self.room = shapely.box(0, -4, 100, 4)
        self.clear = self.room.buffer(-.1)
        self.box = shapely.box(-10, -10, 110, 10)
        self.line = shapely.LineString([(0, 0), (100, 0)])
        self.ap = {'kind': 'give_way', 'point': (50., 0.), 'line': self.line, 's': 50., 'sign': 1,
                   'tags': {'oneway': 'yes'}, 'is_cycle': False, 'wid': 1}
        self.image = SimpleNamespace(e0=40, top=10, rgb=np.full((200, 200, 3), 105.),
                                     paint=np.zeros((200, 200), bool))
        y, x = np.indices(self.image.paint.shape)
        self.x, self.y = 40 + (x + .5) * bm.PX, 10 - (y + .5) * bm.PX

    def markings(self, *aps, red=None):
        with patch.object(bm, '_MarkingPhoto', return_value=self.image):
            return bm.approach_markings(aps, self.clear, self.box, FakePhoto(red))

    def test_blank_road_and_dashes_are_not_a_row(self):
        for kind in ('give_way', 'roundabout_yield', 'stop', 'signal_stop', 'asl'):
            self.assertEqual(self.markings(dict(self.ap, kind=kind)), ([], []))
        for y in np.arange(-1.5, 2, .75):
            self.image.rgb[(abs(self.x - 50) < .18) & (abs(self.y - y) < .2)] = 230
        self.assertEqual(self.markings(self.ap), ([], []))

    def test_oblique_yield_snaps_once_and_points_upstream(self):
        u = np.array([.28, .96])
        for t in np.arange(-2, 3) * .75:
            m = np.array([51., 0]) + t * u
            tri = shapely.Polygon([m - .25 * u, m + .25 * u, m - [.6, 0]])
            self.image.rgb[shapely.contains_xy(tri, self.x, self.y)] = 235
        other = dict(self.ap, kind='roundabout_yield', wid=2, point=(51., 0.), s=51.)
        marks, avoid = self.markings(self.ap, other)
        self.assertEqual(len(avoid), 1)
        self.assertEqual(len(marks), 5)
        for (kind, colour, tri), t in zip(marks, np.arange(-2, 3) * .75):
            self.assertEqual((kind, colour), ('yield', 'white'))
            a, b, tip, _ = np.asarray(tri.exterior.coords)
            np.testing.assert_allclose((a + b) / 2, [51., 0] + t * u, atol=.1)
            np.testing.assert_allclose(tip - (a + b) / 2, [-.6, 0], atol=1e-8)

    def test_nearly_parallel_teeth_follow_crossing_without_flattening_skew_entry(self):
        tree = shapely.STRtree([shapely.box(44, y, 48, y + .5) for y in (-2, -1, 0, 1)])
        for dx in (.04, .3):
            axis = np.array([dx, np.sqrt(1 - dx ** 2)])
            marks = []
            for t in np.arange(-2, 3) * .75:
                p = [50, 0] + axis * t
                marks.append(('yield', 'white', shapely.Polygon(
                    [p - .25 * axis, p + .25 * axis, p - [.6, 0]])))
            aligned = bm._align_row(marks, tree, self.clear)
            if dx > .1:
                self.assertEqual(aligned, marks)
            else:
                bases = np.array([np.asarray(g.exterior.coords)[:2] for _, _, g in aligned])
                np.testing.assert_allclose(bases[:, :, 0], 50)
                np.testing.assert_allclose(np.diff(bases.mean(1)[:, 1]), .75)

    def test_local_lane_widths(self):
        for tags, width in [({'lanes': '2', 'cycleway:right': 'lane'}, .15),
                            ({'lanes': '2', 'oneway': 'yes', 'bus:lanes': 'yes|designated'}, .20)]:
            lanes = bm.lane_lines([(self.line, bm.layout(tags))], self.room, self.clear, self.box, self.box)
            lane = next(g for _, colour, g in lanes if colour == 'yellow')
            self.assertAlmostEqual(lane.bounds[3] - lane.bounds[1], width)

    def test_measured_stop_extent_and_neighbour_avoidance(self):
        self.image.rgb[(abs(self.x - 49) < .25) & (abs(self.y + 1) < 1.5)] = 235
        ap = dict(self.ap, kind='signal_stop')
        marks, avoid = self.markings(ap)
        self.assertEqual(len(marks), 1)
        self.assertEqual(marks[0][:2], ('stop', 'white'))
        np.testing.assert_allclose(avoid[0].bounds, [48.75, -2.5, 49.25, .5], atol=.1)
        self.box = shapely.box(50, -10, 100, 10)
        marks, avoid = self.markings(ap)
        self.assertEqual(marks, [])
        self.assertEqual(len(avoid), 1)

    def test_lone_rear_stop_is_kept_without_inventing_a_box(self):
        self.image.rgb[(abs(self.x - 46) < .25) & (abs(self.y) < 2)] = 235
        marks, avoid = self.markings(dict(self.ap, kind='asl'))
        self.assertEqual([k for k, _, _ in marks], ['stop'])
        self.assertAlmostEqual(avoid[0].centroid.x, 46, delta=.1)

    def test_box_requires_both_bars_and_protects_interior(self):
        self.image.paint[:] = (abs(self.x - 51) < .25) & (abs(self.y) < 3)
        ap = dict(self.ap, kind='asl')
        self.assertEqual(self.markings(ap), ([], []))
        self.image.rgb[(abs(self.x - 47) < .25) & (abs(self.y) < 2)] = 235
        marks, avoid = self.markings(ap, red=self.room)
        self.assertEqual([k for k, _, _ in marks], ['stop', 'bike box', 'red lane'])
        self.assertTrue(avoid[0].covers(shapely.Point(49, 0)))
        bus = bm.layout({'lanes': '2', 'oneway': 'yes', 'bus:lanes': 'yes|designated'})
        lanes = bm.lane_lines([(self.line, bus)], self.room, self.clear, self.box, self.box, avoid=avoid)
        self.assertTrue(lanes)
        self.assertTrue(all(g.disjoint(avoid[0]) for _, _, g in lanes))

    def test_lane_border_stays_out_of_bus_zigzag(self):
        field = shapely.LineString(bm.zigzag(16, 4) + [20, -4]).buffer(.075)
        road = bm.layout({'lanes': '2', 'cycleway:right': 'lane'})
        lanes = bm.lane_lines([(self.line, road)], self.room, self.clear, self.box, self.box,
                              avoid=[field.convex_hull])
        yellow = [g for _, c, g in lanes if c == 'yellow']
        self.assertTrue(yellow)
        self.assertTrue(all(g.disjoint(field.convex_hull) for g in yellow))

    def test_refuge_island_sections_cannot_repeat_stripes(self):
        stripes = [shapely.box(x, -2, x + .5, 2) for x in (1, 2, 3, 2.01, 3.02)]
        with (patch.object(sc, 'street_room', return_value=self.room),
              patch.object(sc, 'Photo'), patch.object(sc, 'place', return_value=(stripes, True))):
            rows = sc.build_square((0, 0), [('way/1', [(1, 0), (4, 0)], [], None)])
        self.assertEqual(len(rows[0]['stripes']), 3)

    def test_bare_fallback_colliding_with_a_photographed_row_is_omitted(self):
        stripes = lambda dx: [shapely.box(x + dx, -2, x + .5 + dx, 2) for x in (1, 2, 3)]
        candidates = [(name, [(1, 0), (4, 0)], [], None) for name in ('a', 'b', 'c')]
        with (patch.object(sc, 'street_room', return_value=self.room),
              patch.object(sc, 'Photo') as image,
              patch.object(sc, 'place', side_effect=[(stripes(0), False), (stripes(.45), True),
                                                    (stripes(10), False)])):
            image.return_value.is_bare.return_value = True
            rows = sc.build_square((0, 0), candidates)
        self.assertEqual([r['osm'] for r in rows], ['b', 'c'])

    def test_walk_to_junction_respects_distance_limit_without_midpoints(self):
        # Junction 100 m away must be rejected even when there is no intermediate node
        nodes = {1: (0.0, 0.0), 2: (100.0, 0.0), 3: (100.0, 50.0)}
        tagged = {1: {'highway': 'traffic_signals'}}
        ways = [(10, {'highway': 'secondary', 'oneway': 'yes'}, [1, 2]),
                (20, {'highway': 'secondary'}, [2, 3])]
        self.assertEqual(bm.extract_approaches(nodes, tagged, ways), [])

    def test_square_edge_centroid_has_exactly_one_owner(self):
        self.image.rgb[(abs(self.x - 50) < .25) & (abs(self.y) < 1.5)] = 235
        ap = dict(self.ap, kind='signal_stop')
        _, avoid = self.markings(ap)
        cx = avoid[0].centroid.x
        # Shared square boundary sits exactly on the fitted centroid x = cx
        self.box = shapely.box(0, -10, cx, 10)
        left_marks, _ = self.markings(ap)
        self.box = shapely.box(cx, -10, 100, 10)
        right_marks, _ = self.markings(ap)
        self.assertEqual(len(left_marks), 0)
        self.assertEqual(len(right_marks), 1)

    def test_bare_fallback_preserves_one_when_both_bare_and_ignores_one_stripe_photo(self):
        stripes = lambda dx, n=3: [shapely.box(x + dx, -2, x + .5 + dx, 2) for x in range(1, 1 + n)]
        # Two overlapping bare fallbacks: keep the first representative
        with (patch.object(sc, 'street_room', return_value=self.room),
              patch.object(sc, 'Photo') as image,
              patch.object(sc, 'place', side_effect=[(stripes(0), False), (stripes(.1), False)])):
            image.return_value.is_bare.return_value = True
            rows = sc.build_square((0, 0), [('a', [(1, 0), (4, 0)], [], None),
                                            ('b', [(1, 0), (4, 0)], [], None)])
        self.assertEqual([r['osm'] for r in rows], ['a'])
        # A rejected 1-stripe photo candidate must not suppress a valid bare fallback
        with (patch.object(sc, 'street_room', return_value=self.room),
              patch.object(sc, 'Photo') as image,
              patch.object(sc, 'place', side_effect=[(stripes(0, 3), False), (stripes(0, 1), True)])):
            image.return_value.is_bare.return_value = True
            rows = sc.build_square((0, 0), [('a', [(1, 0), (4, 0)], [], None),
                                            ('b', [(1, 0), (4, 0)], [], None)])
        self.assertEqual([r['osm'] for r in rows], ['a'])

    def test_roundabout_deduplicates_against_give_way(self):
        # Roundabout node at (50, 0), entry arm from (0, 0) to (50, 0) with explicit give_way at (44, 0)
        nodes = {1: (0.0, 0.0), 2: (44.0, 0.0), 3: (50.0, 0.0), 4: (50.0, 10.0), 5: (60.0, 0.0)}
        tagged = {2: {'highway': 'give_way', 'direction': 'forward'}}
        ways = [
            (10, {'highway': 'secondary'}, [1, 2, 3]),
            (20, {'highway': 'secondary', 'junction': 'roundabout'}, [3, 4, 5, 3]),
        ]
        aps = bm.extract_approaches(nodes, tagged, ways)
        self.assertEqual([a['kind'] for a in aps], ['give_way'])


@unittest.skipUnless(NEED, 'needs numpy, scipy and shapely')
class RedStrips(unittest.TestCase):
    def test_car_gap_and_red_at_way_ends(self):
        at = np.arange(0, 20, 1.)
        edge = np.column_stack((at, np.zeros_like(at)))
        box = shapely.box(-1, -1, 21, 3)
        red = box.difference(shapely.box(7, -1, 12, 3))
        strips = bm.red_strips(at, edge, edge + [0, 1.6], FakePhoto(red), box, box)
        self.assertEqual(len(strips), 1)
        self.assertEqual(strips[0].bounds[::2], (0., 19.))

    def test_min_run_filters_short_red_car(self):
        at = np.arange(0, 30, 1.0)
        ea = np.column_stack([at, np.zeros_like(at)])
        eb = np.column_stack([at, np.full_like(at, 1.6)])
        clear = shapely.box(-1, -1, 35, 3)
        box = shapely.box(0, -10, 100, 10)
        # 3 m red car at x=5..8 should be rejected; 10 m red bike lane at x=15..25 kept
        red_zone = shapely.union_all([shapely.box(5, 0, 8, 1.6), shapely.box(15, 0, 25, 1.6)])
        polys = bm.red_strips(at, ea, eb, FakePhoto(red_zone=red_zone), clear, box)
        self.assertEqual(len(polys), 1)
        self.assertGreater(polys[0].bounds[0], 14.0)
        self.assertGreater(polys[0].area, 10.0)


if __name__ == '__main__':
    unittest.main()
