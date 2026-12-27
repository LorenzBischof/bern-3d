import datetime
import math
import unittest
from collections import defaultdict

import numpy as np

from transit import funicular_car
from park_railway import BACK, STOP, WAYS, add, ride, smooth
from transit_gtfs import repeat
from transit_paths import Network


class FunicularTest(unittest.TestCase):
    def test_frequencies_become_departures(self):
        trips = {'a': {'stops': [('low', 25200, 25200), ('high', 25500, 25500)]}, 'b': {'stops': []}}
        repeat(trips, [{'trip_id': 'a', 'start_time': '07:00:00', 'end_time': '07:30:00', 'headway_secs': '900'},
                       {'trip_id': 'elsewhere', 'start_time': '07:00:00', 'end_time': '08:00:00', 'headway_secs': '60'}])
        self.assertEqual(['b', 'a@25200', 'a@26100'], list(trips))
        self.assertEqual([('low', 26100, 26100), ('high', 26400, 26400)], trips['a@26100']['stops'])

    def test_the_two_cars_change_ends_with_each_departure(self):
        def trip(a, b, start):
            return {'stops': [(a, start, start), (b, start + 300, start + 300)], 'headway': 900}
        up, down = trip('1', '2', 25200), trip('2', '1', 25200)
        self.assertNotEqual(funicular_car(up), funicular_car(down))
        self.assertEqual(funicular_car(up), funicular_car(trip('2', '1', 26100)))
        self.assertEqual(funicular_car(down), funicular_car(trip('1', '2', 26100)))

    def test_each_car_keeps_its_track_both_ways(self):
        nodes = {1: (0, 0), 2: (0, 100), 3: (-2, 150), 4: (2, 150), 5: (0, 200), 6: (0, 300)}
        track = {'railway': 'funicular', 'gauge': '1000'}
        ways = {10: (track, [1, 2]), 11: (track, [2, 3, 5]), 12: (track, [5, 4, 2]), 13: (track, [5, 6])}
        for car, own in ((0, -2), (1, 2)):
            net = Network('funicular', nodes, ways, {}, car=car)
            low, high = net.snap(0, 0, ''), net.snap(0, 300, '')
            for way in (net.route(low, high, ''), net.route(high, low, '')):
                self.assertEqual([own], [e for e, n, _ in way if n == 150])

    def test_the_passing_track_may_start_and_end_within_a_way(self):
        nodes = {1: (0, 0), 2: (0, 100), 3: (-2, 150), 4: (2, 150), 5: (0, 200), 6: (0, 300)}
        track = {'railway': 'funicular', 'gauge': '1000'}
        ways = {10: (track, [1, 2, 3, 5, 6]), 11: (track, [2, 4, 5])}
        found = []
        for car in (0, 1):
            net = Network('funicular', nodes, ways, {}, car=car)
            way = net.route(net.snap(0, 0, ''), net.snap(0, 300, ''), '')
            found.append([e for e, n, _ in way if n == 150])
        self.assertEqual([[-2], [2]], found)

    def test_the_small_track_has_no_corners(self):
        tags = {'railway': 'miniature', 'gauge': '200'}
        ring = {k: (10 * math.cos(k * math.pi / 6), 10 * math.sin(k * math.pi / 6)) for k in range(12)}
        nodes = {**ring, 20: (14, 4), 21: (15, 8), 22: (15, 14)}
        ways = {1: (tags, [*range(12), 0]), 2: ({**tags, 'service': 'spur'}, [0, 20, 21, 22])}
        smooth(nodes, ways)
        self.assertEqual((0, 0, 0, 22), (ways[1][1][0], ways[1][1][-1], ways[2][1][0], ways[2][1][-1]))
        for w in ways:
            d = np.diff([nodes[n] for n in ways[w][1]], axis=0)
            d /= np.linalg.norm(d, axis=1)[:, None]
            self.assertGreater((d[1:] * d[:-1]).sum(1).min(), math.cos(math.radians(8)))
        for p in (nodes[n] for n in ways[1][1]):
            self.assertAlmostEqual(10, math.hypot(*p), delta=0.4)

    def test_a_small_train_stands_before_its_stations_end(self):
        corners = {n: k for k, n in enumerate(dict.fromkeys(a for _, a, _ in WAYS))}
        nodes = {n: (100 * math.cos(k), 100 * math.sin(k)) for n, k in corners.items()}
        ways, new = defaultdict(lambda: ({}, [])), 0
        for wid, a, b in WAYS:
            ids = [a]
            for i in range(1, 100):
                new -= 1
                nodes[new] = tuple(p + (q - p) * i / 100 for p, q in zip(nodes[a], nodes[b]))
                ids.append(new)
            ways[wid][1].extend([*ids, b])
        end = nodes[WAYS[0][1]]
        way = ride(nodes, ways)
        self.assertEqual(way[0][:2], way[-1][:2])
        self.assertAlmostEqual(BACK, math.dist(way[0][:2], end), delta=2)
        self.assertIn(end, [p[:2] for p in way[:15]])

    def test_three_small_trains_run_at_once(self):
        feed = {'first': datetime.date(2026, 12, 13), 'days': 7, 'stops': {}, 'routes': {}, 'services': {}, 'trips': {}}
        add(feed, [(0, 0, 1)])
        week = [t['stops'] for t in feed['trips'].values() if t['service'] == f'{STOP} week']
        self.assertEqual(3, len(week))
        self.assertEqual({5}, {len(feed['services'][f'{STOP} week'])})
        for at in range(14 * 3600, 15 * 3600, 60):
            self.assertTrue(all(stops[0][2] <= at <= stops[-1][1] for stops in week))
        self.assertEqual([130, 130], [b[0][2] - a[0][2] for a, b in zip(week, week[1:])])
        self.assertTrue(all(b[1] - a[2] == 300 for stops in week for a, b in zip(stops, stops[1:])))


if __name__ == '__main__':
    unittest.main()
