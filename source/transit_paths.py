"""The way a vehicle takes between two stops, for source/transit.py: OpenStreetMap's tracks
and roads as a network for each kind of vehicle, the stops put on it, and the cheapest way along it
that a vehicle can drive: no turn sharper than the vehicle can take (a train doesn't reverse at a
switch), the roads' one-way streets kept, and the ways of the line's own OSM route preferred."""
import heapq, itertools, math
import xml.etree.ElementTree as ET
from collections import defaultdict

import numpy as np
from scipy.spatial import cKDTree

import osm
from swissdata import to_lv95

RAIL = {'rail', 'light_rail', 'narrow_gauge', 'tram', 'subway', 'funicular', 'miniature'}
APART = {'funicular', 'miniature'}   # each a network of its own
ROADS = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street',
         'service', 'road', 'busway', 'pedestrian', 'bus_guideway',
         *(f'{k}_link' for k in ('motorway', 'trunk', 'primary', 'secondary', 'tertiary'))}
# how much a way costs a metre, off the line's own route: a bus keeps to the main roads, a train
# to the main tracks
ROAD_COST = {'motorway': 1.5, 'trunk': 1.5, 'primary': 1.5, 'secondary': 1.5, 'tertiary': 1.8, 'busway': 1.2,
             'bus_guideway': 1.2, 'unclassified': 2.5, 'residential': 3, 'living_street': 5, 'service': 5,
             'pedestrian': 8, 'road': 5}
# the sharpest turn at a node, in degrees from straight on
TURN = {'rail': 45, 'funicular': 45, 'miniature': 45, 'tram': 45, 'bus': 150}
SNAP = {'rail': 60, 'funicular': 60, 'miniature': 10, 'tram': 40, 'bus': 40}   # m from a stop to its track or road
# Swiss trains keep left on double track: a track with a parallel one on its left only (beside it,
# TRACK_GAP m off) is the right-hand one going that way, and costs this much more a metre
LEFT_HAND = 1.5
TRACK_GAP = (2.5, 6.0)
TRACK_NEAR = 15   # m: the track the timetable names wins over a nearer one this close to the stop


def is_tram(tags):
    return tags.get('railway') == 'tram'


def read_osm(place=to_lv95):
    """(nodes {id: place(lat, lon)}, ways {id: (tags, [node id, ...])}, routes {(mode, line): {way id,
    ...}}) of OpenStreetMap's tracks, roads and routes."""
    path = osm.only('transit', 'w/railway', 'w/highway', 'r/route=bus,trolleybus,tram,train,light_rail')
    nodes, ways, routes = {}, {}, defaultdict(set)
    for _, el in ET.iterparse(path):
        if el.tag == 'node':
            nodes[int(el.get('id'))] = place(float(el.get('lat')), float(el.get('lon')))
        elif el.tag == 'way':
            ways[int(el.get('id'))] = ({t.get('k'): t.get('v') for t in el.iter('tag')}, [int(n.get('ref')) for n in el.iter('nd')])
        elif el.tag == 'relation':
            tags = {t.get('k'): t.get('v') for t in el.iter('tag')}
            mode = {'train': 'rail', 'light_rail': 'tram', 'tram': 'tram', 'bus': 'bus', 'trolleybus': 'bus'}.get(tags.get('route'))
            if mode and tags.get('ref'):
                for m in el.iter('member'):
                    if m.get('type') == 'way':
                        for ref in tags['ref'].split(';'):
                            routes[mode, ref.strip()].add(int(m.get('ref')))
        if el.tag in ('node', 'way', 'relation'):
            el.clear()
    return nodes, ways, routes


class Network:
    """The ways a kind of vehicle can take: `mode` rail, tram, bus or funicular; for rail also the
    gauge (mm), for a funicular which of its two `car`s (0 or 1): each keeps to its own track where
    they pass, both uphill and downhill, as only its outer wheels have flanges."""

    def __init__(self, mode, nodes, ways, routes, gauge=None, car=None):
        self.mode, self.nodes, self.ways = mode, nodes, ways
        self.routes = {ref: w for (m, ref), w in routes.items() if m == mode}
        self.adj = defaultdict(list)    # node -> [(next node, way)]
        self.into = defaultdict(list)   # node -> [(node before, way)]
        self.cost = {}
        other = self.passing(1 - car) if car is not None else set()
        for wid, (tags, nds) in ways.items():
            cost = self.way_cost(tags, gauge)
            if cost is None:
                continue
            self.cost[wid] = cost
            ow = self.oneway(tags)
            for a, b in zip(nds, nds[1:]):
                if a not in nodes or b not in nodes or frozenset((a, b)) in other:
                    continue
                for u, v in [(a, b)] * (ow >= 0) + [(b, a)] * (ow <= 0):
                    self.adj[u].append((v, wid))
                    self.into[v].append((u, wid))
        # the segments, for putting stops on them: points every 5 m along each
        seg, pts = [], []
        for wid in self.cost:
            nds = [n for n in ways[wid][1] if n in nodes]
            for a, b in zip(nds, nds[1:]):
                if frozenset((a, b)) in other:
                    continue
                (ea, na), (eb, nb) = nodes[a], nodes[b]
                k = max(1, int(math.hypot(eb - ea, nb - na) / 5))
                for i in range(k + 1):
                    pts.append((ea + (eb - ea) * i / k, na + (nb - na) * i / k))
                    seg.append((a, b, wid))
        self.seg, self.tree = seg, cKDTree(np.array(pts))
        self.right_hand = self.sides() if mode == 'rail' else set()

    def passing(self, car):
        """The segments, as pairs of nodes, that only one of a funicular's two cars takes: where a way starts
        and ends on another one, the stretch of the way with the lower number is car 0's."""
        out, done = set(), set()
        tracks = {w: nds for w, (tags, nds) in sorted(self.ways.items()) if tags.get('railway') == 'funicular'}
        for w, nds in tracks.items():
            ends = {nds[0], nds[-1]}
            for v, others in tracks.items():
                if v == w or len(ends) < 2 or not ends <= set(others) or frozenset(ends) in done:
                    continue
                done.add(frozenset(ends))
                i, j = sorted(others.index(n) for n in ends)
                own = nds if (w < v) == (car == 0) else others[i:j + 1]
                out |= {frozenset(pair) for pair in zip(own, own[1:])}
        return out

    def sides(self):
        """The directed segments (a, b) of the main tracks that are the right-hand track of a
        double track going from a to b: with other main tracks parallel beside them on the left
        only (at a station, between two, neither side wins)."""
        def main(wid):
            return self.cost[wid] < 3     # not a siding or a track being built
        P, pts, out = self.nodes, self.tree.data, set()
        for a, b, wid in dict.fromkeys(self.seg):
            if not main(wid):
                continue
            (ea, na), (eb, nb) = P[a], P[b]
            length = math.hypot(eb - ea, nb - na)
            if length < 1:
                continue
            u = np.array([eb - ea, nb - na]) / length
            m = np.array([(ea + eb) / 2, (na + nb) / 2])
            left = right = False
            for i in self.tree.query_ball_point(m, TRACK_GAP[1]):
                c, d, other = self.seg[i]
                if other == wid or not main(other) or {c, d} & {a, b}:
                    continue
                (ec, nc), (ed, nd) = P[c], P[d]
                v = np.array([ed - ec, nd - nc])
                if abs(u @ v) < 0.97 * max(np.linalg.norm(v), 1e-9):
                    continue    # not parallel
                side = u[0] * (pts[i][1] - m[1]) - u[1] * (pts[i][0] - m[0])
                if TRACK_GAP[0] <= abs(side) <= TRACK_GAP[1]:
                    left |= side > 0
                    right |= side < 0
            if left != right:
                out.add((a, b) if left else (b, a))
        return out

    def way_cost(self, tags, gauge):
        if self.mode == 'bus':
            if tags.get('highway') not in ROADS or tags.get('area') == 'yes':
                return None
            if tags.get('access') in ('no', 'private') and tags.get('bus') not in ('yes', 'designated') and tags.get('psv') not in ('yes', 'designated'):
                return None
            return ROAD_COST.get(tags['highway'], 5)
        kind = tags.get('railway')
        # a track that opens with the timetable may still be mapped as being built
        building = kind == 'construction' and tags.get('construction') in RAIL
        if building:
            kind = tags['construction']
        if kind not in RAIL or (kind in APART or self.mode in APART) and kind != self.mode:
            return None
        if kind in APART:
            return 1
        g = tags.get('gauge', '').split(';')[0]
        if self.mode == 'tram':
            # the trams run on tram tracks and, to Worb, on the RBS's metre gauge
            if kind not in ('tram', 'light_rail') and g != '1000':
                return None
        elif kind == 'tram' or (g or '1435') != str(gauge):
            return None
        return 3 if building or tags.get('service') in ('siding', 'yard', 'spur') else 1.3

    def oneway(self, tags):
        """1 along the way only, -1 against it only, 0 both."""
        if self.mode != 'bus':
            return 0
        if any(tags.get(k) == 'no' for k in ('oneway:bus', 'oneway:psv')):
            return 0
        ow = tags.get('oneway')
        if ow in ('yes', '1', 'true') or tags.get('junction') in ('roundabout', 'circular') or tags.get('highway') == 'motorway':
            return 1
        return -1 if ow == '-1' else 0

    def snap(self, e, n, line, track=None):
        """The nearest place on the network to a stop, preferring the track the timetable names
        (`track`, OSM's railway:track_ref), then the line's own route's ways: (node before, node
        after, way, fraction along, distance), or None beyond SNAP."""
        found = self.snaps(e, n, line, track)
        return found[0] if found else None

    def snaps(self, e, n, line, track=None):
        """Every way within SNAP of a stop, its nearest place on each, best first (as snap())."""
        prefer = self.routes.get(line, set())
        best = {}
        for i in self.tree.query_ball_point((e, n), SNAP[self.mode] + 5):
            a, b, wid = self.seg[i]
            (ea, na), (eb, nb) = self.nodes[a], self.nodes[b]
            dx, dy = eb - ea, nb - na
            t = min(1, max(0, ((e - ea) * dx + (n - na) * dy) / (dx * dx + dy * dy or 1)))
            d = math.hypot(ea + dx * t - e, na + dy * t - n)
            if d > SNAP[self.mode]:
                continue
            # the timetable's track, if this near, wins over every other; a way of the line's route
            # over one up to 15 m nearer
            score = d - (15 if wid in prefer else 0)
            if track and d <= TRACK_NEAR and track in self.ways[wid][0].get('railway:track_ref', '').split(';'):
                score -= 2 * SNAP[self.mode]
            if wid not in best or score < best[wid][0]:
                best[wid] = (score, (a, b, wid, t, d))
        return [v for _, v in sorted(best.values(), key=lambda x: x[0])]

    def turn_ok(self, a, b, c):
        (ea, na), (eb, nb), (ec, nc) = self.nodes[a], self.nodes[b], self.nodes[c]
        u, v = (eb - ea, nb - na), (ec - eb, nc - nb)
        lu, lv = math.hypot(*u), math.hypot(*v)
        if lu < 1e-6 or lv < 1e-6:
            return True
        cos = (u[0] * v[0] + u[1] * v[1]) / (lu * lv)
        return cos >= math.cos(math.radians(TURN[self.mode]))

    def metre(self, line, back=False):
        """What a metre costs on a way from node a to node b, as a function of (way, a, b); with
        `back`, of a search that goes from a to b against the vehicle's direction."""
        prefer = self.routes.get(line, set())
        def cost(wid, a, b):
            right = ((b, a) if back else (a, b)) in self.right_hand
            return (1.0 if wid in prefer else self.cost[wid]) * (LEFT_HAND if right else 1)
        return cost

    def place(self, stop):
        """Where a snapped stop is, (e, n)."""
        a, b, _, t, _ = stop
        (ea, na), (eb, nb) = self.nodes[a], self.nodes[b]
        return ea + (eb - ea) * t, na + (nb - na) * t

    # The searches' states are directed segments (from, to), so that each turn can be checked; the
    # first is ('S', node), from the stop.

    def leaving(self, stop, metre, back=False):
        """The first states from a snapped stop with their costs: either way along a two-way track."""
        a, b, wid, _, _ = stop
        ow = self.oneway(self.ways[wid][0]) * (-1 if back else 1)
        for u, v, open_ in ((a, b, ow >= 0), (b, a, ow <= 0)):
            if open_:
                yield ('S', v), math.dist(self.place(stop), self.nodes[v]) * metre(wid, u, v)

    def onward(self, state, stop, back=False):
        """The next (node, way) from a state, without the turns too sharp for the vehicle and the
        way back along the stop's own segment."""
        prev, node = state
        for nxt, wid in (self.into if back else self.adj)[node]:
            if (nxt in stop[:2] and wid == stop[2]) if prev == 'S' else not self.turn_ok(prev, node, nxt):
                continue
            yield nxt, wid

    def walked(self, state, wid, came, stop):
        """The points from a snapped stop to a state, each with the way that leaves it (the last
        with `wid`), by the state and way each state came from."""
        out = []
        while True:
            out.append((*self.nodes[state[1]], wid))
            if came[state] is None:
                break
            state, wid = came[state]
        return [(*self.place(stop), stop[2])] + out[::-1]

    def route(self, start, end, line, limit=4.0):
        """The cheapest way from one snapped stop to the next, as LV95 points with each point's way
        [(e, n, way)], or None. A vehicle may leave a stop either way along a two-way track."""
        metre, P = self.metre(line), self.nodes
        sa, sb, sw, st, _ = start
        ea, eb, ew, et, _ = end
        sp, ep = self.place(start), self.place(end)
        # both on one segment, the end ahead
        if (sa, sb) == (ea, eb) and et >= st:
            return [(*sp, sw), (*ep, ew)]
        if (sa, sb) == (eb, ea) and (1 - et) >= st and self.oneway(self.ways[sw][0]) == 0:
            return [(*sp, sw), (*ep, ew)]
        heap, best, came, order = [], {}, {}, itertools.count()
        def push(state, cost, prev):
            if cost < best.get(state, math.inf):
                best[state] = cost
                came[state] = prev
                ahead = 0 if state[0] == 'E' else math.dist(P[state[1]], ep)
                heapq.heappush(heap, (cost + ahead, cost, next(order), state))
        for state, cost in self.leaving(start, metre):
            push(state, cost, None)
        bound = limit * math.dist(sp, ep) + 2000
        while heap:
            _, cost, _, state = heapq.heappop(heap)
            if cost > best.get(state, math.inf) or cost > bound:
                continue
            if state == ('E', None):
                break
            node = state[1]
            for nxt, wid in self.onward(state, start):
                step = math.dist(P[node], P[nxt]) * metre(wid, node, nxt)
                if wid == ew and {node, nxt} == {ea, eb}:
                    # onto the end's own segment: stop at the end
                    push(('E', None), cost + step * (et if node == ea else 1 - et), (state, wid))
                push((node, nxt), cost + step, (state, wid))
        if ('E', None) not in came:
            return None
        return self.walked(*came['E', None], came, start) + [(*ep, ew)]

    def toward(self, stop, far, line, back=False, reach=80000):
        """For a stop beyond the extract: the way from a snapped stop to the place on the network,
        within `reach` m, that comes nearest to the far point (e, n), as route() gives it. With
        `back`, the way from that place to the stop: searched from the stop too, against the
        vehicle's direction."""
        metre, P = self.metre(line, back), self.nodes
        heap, best, came, order = [], {}, {}, itertools.count()
        def push(state, cost, prev):
            if cost < best.get(state, math.inf) and cost < reach:
                best[state] = cost
                came[state] = prev
                heapq.heappush(heap, (cost, next(order), state))
        for state, cost in self.leaving(stop, metre, back):
            push(state, cost, None)
        nearest, near = None, math.inf
        while heap:
            cost, _, state = heapq.heappop(heap)
            if cost > best.get(state, math.inf):
                continue
            node = state[1]
            d = math.dist(P[node], far)
            if d < near:
                nearest, near = state, d
            for nxt, wid in self.onward(state, stop, back):
                push((node, nxt), cost + math.dist(P[node], P[nxt]) * metre(wid, node, nxt), (state, wid))
        if nearest is None:
            return None
        way = self.walked(nearest, came[nearest][1] if came[nearest] else stop[2], came, stop)
        if back:
            # turned round, each point takes the way of the segment that now leaves it
            way.reverse()
            way = [(e, n, w) for (e, n, _), (_, _, w) in zip(way, way[1:])] + way[-1:]
        return way
