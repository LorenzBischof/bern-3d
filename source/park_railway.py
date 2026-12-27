"""The miniature railway in the park on the Gurten, for source/transit.py: its trains' rides, which the
timetable doesn't have. The track is OpenStreetMap's (gauge 200 mm); the operator gives the hours
(gurtenpark.ch: Monday to Friday 13:30 to 16:00, weekends 10:30 to 16:00, in dry weather). Its
trains run at once, evenly apart. A guess: that they run every day, and how long a ride and the stop between two take."""
import datetime, itertools, math

import numpy as np
from scipy.interpolate import splev, splprep

OPERATOR = 'Gurtenpark'
TRAINS = 'grey', 'blue', 'molly'   # their locomotives, as in viewer/vehicles.js (photos)
RIDE, STAND = 300, 90    # s; the ride goes twice round the pool, where trains on their first and second lap keep apart so
STOP = 'park-railway'
# m from the station's end, where a path crosses the tracks, back to the middle of a standing train: the longest one's
# half and room before the path, which puts it beside the station's building
BACK = 9.0
HOURS = {'week': (13.5, 16), 'weekend': (10.5, 16)}
# From the station once round by the bridge and through the tunnel, then back into it: OpenStreetMap's ways,
# each from one of its nodes to another
WAYS = [(765962619, 1215866903, 1215866772), (223681375, 1215866772, 1215866867), (223681374, 1215866867, 1215866744),
        (105586076, 1215866744, 1215866794), (416306556, 1215866794, 1215866814), (209746619, 1215866814, 1215866891),
        (105586076, 1215866891, 1215866794), (105586077, 1215866794, 1215866903)]


# The map has the track as straight pieces between points put down by hand; it is drawn as curves by them
ROUGH = 0.12     # m: how far off its curve such a point is, about
FINE = 0.3       # m between the curve's points
SWITCH, LOOSE = 6.0, 0.6   # m from the track it joins a branch's points may be this far off, for a wide bend
STRAIGHT = 3.0   # m: a longer piece stays straight
ONWARD = math.cos(math.radians(30))   # a way goes on into another one that turns no more than this


def smooth(nodes, ways):
    """Puts the park railway's tracks on smooth curves, in place: its nodes moved onto them, and new ones between.
    The main track first, then each branch, which leaves the track it joins along that one's own direction."""
    small = {w: nds for w, (tags, nds) in ways.items() if tags.get('railway') == 'miniature' and tags.get('gauge') and len(nds) > 1}
    new, left = itertools.count(-1, -1), set(small)
    tangent = {}          # at each node on a curve already drawn
    unit = lambda v: v / max(np.linalg.norm(v), 1e-9)
    at = lambda n: np.array(nodes[n], float)
    def onward(nds, taken):
        """The way that goes on most nearly straight from the end of a chain of nodes, turned that way."""
        heading, best = unit(at(nds[-1]) - at(nds[-2])), (ONWARD, None, None)
        for w in left - taken:
            for path in (small[w], small[w][::-1]):
                if path[0] == nds[-1]:
                    best = max(best, (float(heading @ unit(at(path[1]) - at(path[0]))) - ('service' in ways[w][0]) * 0.05, w, path), key=lambda b: b[0])
        return best[1:]
    while left:
        # from a way of the line itself, the longest first
        start = max(left, key=lambda w: ('service' not in ways[w][0], len(small[w]), w))
        chain, taken = list(small[start]), {start}
        for _ in range(2):
            while chain[0] != chain[-1]:
                w, path = onward(chain, taken)
                if w is None:
                    break
                chain, taken = chain + path[1:], taken | {w}
            chain.reverse()
        left -= taken
        ring = chain[0] == chain[-1]
        # with points along the long straight pieces, `own` the map's among them
        pts, own = [at(chain[0])], [0]
        for a, b in zip(chain, chain[1:]):
            k = max(1, round(math.dist(at(a), at(b)) / STRAIGHT))
            pts += [at(a) + (at(b) - at(a)) * i / k for i in range(1, k + 1)]
            own.append(len(pts) - 1)
        pts, own = np.array(pts), np.array(own)
        weight = np.full(len(pts), 1 / ROUGH)
        lead = 0
        if not ring:
            weight[[0, -1]] = 1000
            for end in (0, 1):
                joined = tangent.get(chain[-end])
                if joined is not None:   # a run-up along the track it joins
                    away = pts[1] - pts[0] if end == 0 else pts[-2] - pts[-1]
                    t = joined if joined @ away < 0 else -joined
                    up = [pts[-end] + t * d for d in (0.7, 1.4, 2.1)]
                    away = np.hypot(*(pts - pts[-end]).T)
                    weight[(away > 0) & (away < SWITCH)] = 1 / LOOSE
                    pts = np.vstack([up[::-1], pts] if end == 0 else [pts, up])
                    weight = np.r_[[1000] * 3, weight] if end == 0 else np.r_[weight, [1000] * 3]
                    lead += 3 if end == 0 else 0
        if len(pts) < 4:
            curve = lambda u, der=0: np.column_stack([np.interp(u, *z) for z in zip([[0, 1]] * 2, pts[[0, -1]].T)]) if not der else np.tile(pts[-1] - pts[0], (len(u), 1))
            u = np.linspace(0, 1, len(pts))
        else:
            spline, u = splprep(pts.T, w=weight, s=len(pts), per=ring)
            curve = lambda u, der=0: np.column_stack(splev(u, spline, der=der))
        u = u[lead + own]
        between = {}
        for a, b, ua, ub in zip(chain, chain[1:], u, u[1:]):
            k = max(1, math.ceil(math.dist(*curve(np.array([ua, ub]))) / FINE))
            ids = [next(new) for _ in range(k - 1)]
            for i, p in zip(ids, curve(np.linspace(ua, ub, k + 1))[1:-1]):
                nodes[i] = tuple(p)
            between[a, b], between[b, a] = ids, ids[::-1]
        for n, p, d in zip(chain, curve(u), curve(u, 1)):
            nodes[n], tangent[n] = tuple(p), unit(d)
        for w in taken:
            nds = small[w]
            ways[w] = (ways[w][0], [nds[0]] + [i for a, b in zip(nds, nds[1:]) for i in (*between[a, b], b)])


def ride(nodes, ways):
    """The ride as Network.route() gives a way, [(east, north, way)], or None if the map has changed."""
    out = []
    for wid, a, b in WAYS:
        ids = ways[wid][1] if wid in ways else []
        if a not in ids or b not in ids:
            return None
        i, j = ids.index(a), ids.index(b)
        out += [(*nodes[n], wid) for n in (ids[i:j + 1] if i < j else ids[j:i + 1][::-1])[:-1]]
    # the ways start and end at the station's end; the ride where the trains stand before it
    back, k = 0, 0
    while back < BACK:
        k -= 1
        back += math.dist(out[k][:2], out[k + 1][:2])
    return out[k:] + out[:k] + out[k:][:1]


def add(feed, way):
    """Puts the rides into the timetable's feed (transit_gtfs.read())."""
    feed['stops'][STOP] = (*way[0][:2], 'Kleineisenbahn', '')
    feed['routes'][STOP] = {'mode': 'miniature', 'type': None, 'line': '', 'operator': OPERATOR}
    for name, (opens, closes) in HOURS.items():
        feed['services'][f'{STOP} {name}'] = {
            d for d in range(feed['days']) if ((feed['first'] + datetime.timedelta(d)).weekday() >= 5) == (name == 'weekend')}
        # each train's day is one trip, ride after ride, so that it is there all the time
        lap = RIDE + STAND
        for k, train in enumerate(TRAINS):
            start = int(opens * 3600) + k * lap // len(TRAINS)
            leaves = range(start, int(closes * 3600) - RIDE + 1, lap)
            feed['trips'][f'{STOP} {name} {train}'] = {
                'route': STOP, 'service': f'{STOP} {name}', 'headsign': '', 'train': train,
                'stops': [(STOP, start, start), *((STOP, t + RIDE, t + lap) for t in leaves)]}
