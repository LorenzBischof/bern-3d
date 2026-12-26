"""The railway tracks of the city, for the viewer to draw their ballast, sleepers and rails
(viewer/rails.js), and the trams' rails in the street: tiles/made/rails.bin.

    nix develop -c python3 source/swissrails.py

Every train track of OpenStreetMap (railway=rail, narrow_gauge, light_rail), and the trams' tracks
and others in the street (railway=tram, a track `embedded`; STREET), as tiles/made/transit-network.npz
has them (transit_network.py). A train track has the heights the trains take too (rail_heights.py): one smooth
line along it, fitted to the city's ground (on a bridge its deck, through tunnels and under covers
what joins the two sides), so that the trains run on the rails; they are those of the top of the
ballast, as the scan sees the ballast as ground, and transit.py lifts the trains by its RAIL_TOP,
onto the rails. A track in the street has the street's height (transit.shape()): its rails lie in
it, with neither ballast nor sleepers.

The file: b'CRAL', uint32 version, uint32 length of the head (JSON: origin, the number of lines and
points, the gauges), the head padded to 4 bytes; then for each line uint32 its first point (and
one more, the end), uint8 its gauge (an index into the head's gauges, 0xff for both of a dual-gauge
track) and uint8 its rank (0 the main lines, 1 sidings and yards; at a switch the main line's
sleepers are drawn over the siding's; STREET a track in the street; PARK, HILL, FRAME below), padded to 4 bytes; then each point's east, north and height
in cm from the origin (int32), and uint8 whether the stretch from it to the next is seen (not in a
tunnel, in the city's squares). The tracks in tunnels are in the file too, unseen: the build
(build/tunnels.mjs) shows them in the tunnels' mouths."""
import argparse, hashlib, json, struct, sys
from pathlib import Path

import numpy as np

from swissdata import MADE, write_index
from rail_heights import fitted, in_street
from city_ground import ORIGIN
from funicular_frame import on_frame
import park_railway
from transit import FINE, FLATTEN, RAIL_TOP, city_heights, shape, simplify, track_heights
from osm import URL as OSM_URL
from transit_network import read

MAGIC, VERSION = b'CRAL', 1
GAUGES = [1435, 1000, 800, 200]
MAPPED = {'900': '800'}   # the one funicular OpenStreetMap has with 900 mm has 800 (its operator's data sheet)
STREET = 2        # the rank of a track in the street
PARK, HILL, FRAME = 3, 4, 5   # of a park's small railway, a funicular's track (steel sleepers), and one on a steel frame


def gauges(tags):
    """The gauge index of a track: 0, 1, or 0xff for a dual-gauge track (three rails)."""
    g = {x.strip() for x in tags.get('gauge', '1435' if tags.get('railway') == 'rail' else '1000').split(';')}
    g = {MAPPED.get(x, x) for x in g}
    known = [i for i, v in enumerate(GAUGES) if str(v) in g]
    return 0xff if len(known) > 1 else known[0] if known else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--out', type=Path, default=MADE / 'rails.bin')
    parser.add_argument('--measure', action='store_true', help='how far the ground under the tracks is from their line')
    args = parser.parse_args()

    ground, decks = city_heights()
    nodes, ways, *_ = read()
    park_railway.smooth(nodes, ways)
    tracks = track_heights(nodes, ways, ground, decks)
    rail_ways = tracks.ways

    lines, firsts, meta, pts, seen = [], [0], [], [], []
    for k, wid in enumerate(sorted(rail_ways)):
        nds = [n for n in rail_ways[wid][1] if n in nodes]
        if not any(ground.inside(*nodes[n]) for n in nds):
            continue
        tags = rail_ways[wid][0]
        if fitted(tags):
            found = tracks.profile(wid)
            xyz, vis = simplify(*found, near=FINE if tags.get('railway') == 'miniature' else FLATTEN) if found else (None, None)
        else:
            route, part = tracks.route(wid)
            xyz, vis = shape(route, tracks.net, ground, decks, part, rails=False, tracks=tracks) if route else (None, None)
        if xyz is None or len(xyz) < 2 or not xyz[:, 2].any():   # no height known all along
            continue
        kind = tags.get('railway')
        rank = PARK if kind == 'miniature' else (FRAME if on_frame(tags) else HILL) if kind == 'funicular' else STREET if in_street(tags) else 0 if tags.get('service') in (None, 'main') and tags.get('usage') != 'industrial' else 1
        pts.append(xyz)
        seen.append(np.r_[vis[:-1] & vis[1:], False])
        meta.append((gauges(tags), rank))
        firsts.append(firsts[-1] + len(xyz))
        lines.append(wid)
        if k % 1000 == 0:
            print(f'{k} of {len(rail_ways)} tracks', file=sys.stderr)
    if len(lines) < 2:
        sys.exit(f'{len(lines)} tracks with heights: is tiles/made/ground the city\'s?')
    pts = np.vstack(pts)
    seen = np.concatenate(seen).astype(np.uint8)
    seg = np.linalg.norm(np.diff(pts[:, :2], axis=0), axis=1)
    inner = np.ones(len(pts) - 1, bool)
    inner[np.array(firsts[1:-1]) - 1] = False
    shown = seen[:-1].astype(bool) & inner
    print(f'{len(lines)} tracks, {len(pts)} points, {seg[shown].sum() / 1000:.1f} km seen', file=sys.stderr)

    if args.measure:
        measure(pts, seen, firsts, ground)

    head = {'origin': ORIGIN, 'lines': len(lines), 'points': len(pts), 'gauges': GAUGES, 'railTop': RAIL_TOP}
    blob = json.dumps(head).encode()
    blob += b' ' * (-len(blob) % 4)
    m = np.array(meta, np.uint8).reshape(-1)
    rel = np.round((pts - [*ORIGIN, 0]) * 100).astype('<i4')
    data = b''.join([MAGIC, struct.pack('<II', VERSION, len(blob)), blob, np.array(firsts, '<u4').tobytes(),
                     m.tobytes(), b'\0' * (-len(m) % 4), rel.tobytes(), seen.tobytes()])
    args.out.write_bytes(data)
    print(f'{args.out}: {len(data) / 2**20:.2f} MB', file=sys.stderr)
    write_index('rails', {'all': {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(), 'tracks': len(lines)}},
                {'sources': {'OpenStreetMap (tracks)': {'url': OSM_URL, 'licence': '© OpenStreetMap contributors, ODbL, https://www.openstreetmap.org/copyright'},
                             'heights': 'the city\'s ground and structures (tiles/made/ground, tiles/made/structures)'}}, replace=True)


def measure(pts, seen, firsts, ground):
    """The ground across each seen track, every metre along it, against the line's height: how
    far it comes over the line (where it would show through the ballast) and how far under it."""
    samples = []
    for a, b in zip(firsts, firsts[1:]):
        p = pts[a:b]
        for i in range(len(p) - 1):
            if not seen[a + i]:
                continue
            d = p[i + 1, :2] - p[i, :2]
            length = np.linalg.norm(d)
            if length < 1e-6:
                continue
            t = np.arange(0, length, 1.0) / length
            across = np.array([-d[1], d[0]]) / length
            for off in (-1.7, -1.0, 0.0, 1.0, 1.7):
                xy = p[i, :2] + t[:, None] * d + off * across
                z = p[i, 2] + t * (p[i + 1, 2] - p[i, 2])
                samples.append(np.column_stack([np.full(len(t), off), ground.heights(xy) - z]))
    s = np.vstack(samples)
    s = s[np.isfinite(s[:, 1])]
    print(f'{(np.abs(s[:, 1]) > 2).mean():.1%} of the samples more than 2 m off (bridges, covers, cuts): left out', file=sys.stderr)
    s = s[np.abs(s[:, 1]) <= 2]
    for off in (0.0, 1.0, 1.7):
        d = s[np.abs(np.abs(s[:, 0]) - off) < 1e-6, 1]
        q = np.percentile(d, [1, 5, 50, 95, 99, 99.9])
        print(f'{off} m off the middle: ground less line, percentiles 1 5 50 95 99 99.9: '
              + ' '.join(f'{v:+.3f}' for v in q) + f'; over 0.05: {(d > 0.05).mean():.1%}, over 0.1: {(d > 0.1).mean():.1%}', file=sys.stderr)


if __name__ == '__main__':
    main()
