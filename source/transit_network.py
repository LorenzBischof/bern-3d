"""What source/transit.py needs of the map, for the timetable to be made from it, the ground and the
GTFS alone: tiles/made/transit-network.npz, with the tracks, the roads a bus may take, the platforms and
the lines' routes of OpenStreetMap, and of the cadastral survey the kerbs and the trams' tracks as they were
measured (tram_tracks.py).

    nix develop -c python3 source/transit_network.py

The rails (swissrails.py) are made from it too, so that the trams and trains run on the rails that are drawn."""
import hashlib, json, sys
from collections import defaultdict

import numpy as np
import shapely

from osm import URL as OSM_URL
from survey import SOURCE as SURVEY, objects as survey_objects
from swissdata import MADE, municipality, to_lv95, union, write_index
from transit_paths import RAIL, ROADS, is_tram, read_osm

FILE = MADE / 'transit-network.npz'
TRACK_REACH = 3    # m from a tram's track on the map to a surveyed one worth keeping (more than NEAR in tram_tracks.py)
# the tags swissrails.py, transit.py, transit_paths.py and rail_heights.py read
TAGS = ('access', 'area', 'bridge', 'bus', 'construction', 'covered', 'embedded', 'gauge', 'highway', 'junction', 'lanes',
        'layer', 'location', 'oneway', 'oneway:bus', 'oneway:psv', 'psv', 'public_transport', 'railway', 'railway:track_ref',
        'service', 'tunnel', 'usage')
SOURCES = {
    'OpenStreetMap (tracks, roads, platforms, routes)': {'url': OSM_URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
    'Cadastral survey, land cover (amtliche Vermessung)': SURVEY,
}


def used(tags):
    """Whether a vehicle can run on a way, or it is a platform."""
    return (tags.get('highway') in ROADS or tags.get('railway') in RAIL or tags.get('embedded') in ('yes', 'paved')
            or tags.get('railway') == 'construction' and tags.get('construction') in RAIL
            or 'platform' in (tags.get('railway'), tags.get('public_transport'), tags.get('highway')))


def kerb_lines(squares):
    """The edges of the survey's sidewalks and traffic islands in squares of 1 km."""
    # each square as bernmarkings.py asks for it, so that the answers come from its cache
    boxes = [(e * 1000 - 40, n * 1000 - 40, e * 1000 + 1040, n * 1000 + 1040) for e, n in squares]
    walk = union([r for box in boxes for k, r in survey_objects(box, 'LCSF') if k in ('Trottoir', 'Verkehrsinsel')])
    return shapely.get_parts(shapely.boundary(walk))


def tram_lines(squares, nodes, ways):
    """The survey's tracks (Bahngeleise) along OpenStreetMap's for trams, in squares of 1 km."""
    trams = [shapely.LineString([nodes[n] for n in nds if n in nodes]) for tags, nds in ways.values()
             if is_tram(tags) and sum(n in nodes for n in nds) > 1]
    west, south = np.min(squares, axis=0) * 1000
    east, north = np.max(squares, axis=0) * 1000 + 1000
    lines = np.array([shapely.LineString(r[0]) for k, r in survey_objects((west, south, east, north), 'SOLI') if k == 'Bahngeleise'], object)
    return lines[np.unique(shapely.STRtree(lines).query(trams, 'dwithin', TRACK_REACH)[1])]


def text(value):
    return np.frombuffer(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode(), np.uint8)


def starts(lengths):
    return np.cumsum([0, *lengths]).astype(np.uint32)


def write(path, nodes, ways, routes, kerbs, tracks):
    """nodes: {id: (lat, lon)} in 1e-7 degrees; ways and routes as read_osm() has them."""
    ways = {w: ({k: v for k, v in tags.items() if k in TAGS}, nds) for w, (tags, nds) in ways.items() if used(tags)}
    on = {n for _, nds in ways.values() for n in nds}
    ids = [n for n in nodes if n in on]
    kinds = {}
    kind = [kinds.setdefault(json.dumps(tags, sort_keys=True), len(kinds)) for tags, _ in ways.values()]
    named = {f'{mode} {ref}': sorted(w & ways.keys()) for (mode, ref), w in sorted(routes.items()) if w & ways.keys()}
    np.savez_compressed(
        path, node_id=np.diff(np.array(ids, np.int64), prepend=0),
        node_at=np.diff(np.array([nodes[n] for n in ids], np.int32), axis=0, prepend=0),
        way_id=np.array([*ways], np.int64), way_kind=np.array(kind, np.uint16), kinds=text([json.loads(k) for k in kinds]),
        way_first=starts(len(nds) for _, nds in ways.values()),
        way_node=np.array([n for _, nds in ways.values() for n in nds], np.int64), routes=text(named),
        **packed('kerb', kerbs), **packed('track', tracks))
    return len(ids), len(ways), len(kerbs), len(tracks)


def packed(name, lines):
    """Lines as arrays of a file: where each starts, and the points in mm, each from the one before."""
    return {f'{name}_first': starts(shapely.get_num_coordinates(lines)),
            f'{name}_at': np.diff(np.round(shapely.get_coordinates(lines) * 1000).astype(np.int64), axis=0, prepend=0)}


def unpacked(name, z):
    of = np.repeat(np.arange(len(z[f'{name}_first']) - 1), np.diff(z[f'{name}_first'].astype(np.int64)))
    return shapely.linestrings(np.cumsum(z[f'{name}_at'], axis=0) / 1000, indices=of)


def read(path=FILE):
    """(nodes {id: (east, north)}, ways {id: (tags, [node id, ...])}, routes {(mode, line): {way id,
    ...}}, the kerbs' lines, the trams' surveyed tracks), the first three as transit_paths.read_osm() gives them."""
    z = np.load(path)
    ids, at = np.cumsum(z['node_id']).tolist(), np.cumsum(z['node_at'], axis=0, dtype=np.int64)
    nodes = {n: to_lv95(lat / 1e7, lon / 1e7) for n, (lat, lon) in zip(ids, at.tolist())}
    kinds, first, refs = json.loads(z['kinds'].tobytes()), z['way_first'].tolist(), z['way_node'].tolist()
    ways = {w: (kinds[k], refs[a:b]) for w, k, a, b in zip(z['way_id'].tolist(), z['way_kind'].tolist(), first, first[1:])}
    routes = defaultdict(set, {tuple(k.split(' ', 1)): set(w) for k, w in json.loads(z['routes'].tobytes()).items()})
    return nodes, ways, routes, unpacked('kerb', z), unpacked('track', z)


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    nodes, ways, routes = read_osm(lambda lat, lon: (round(lat * 1e7), round(lon * 1e7)))
    MADE.mkdir(parents=True, exist_ok=True)
    squares = municipality(351)
    placed = {n: to_lv95(lat / 1e7, lon / 1e7) for n, (lat, lon) in nodes.items()}
    n, w, k, t = write(FILE, nodes, ways, routes, kerb_lines(squares), tram_lines(squares, placed, ways))
    data = FILE.read_bytes()
    print(f'{FILE}: {n} nodes, {w} ways, {k} kerbs, {t} surveyed tracks, {len(data) / 2**20:.1f} MB', file=sys.stderr)
    write_index('transit-network', {'all': {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}}, {'sources': SOURCES}, replace=True, folder=MADE)


if __name__ == '__main__':
    main()
