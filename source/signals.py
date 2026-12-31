"""The traffic signals on the city's ground (tiles/made/ground and structures, so build those first), from where
bernsignals.py found them (tiles/signals.json): tiles/made/signals.bin, which viewer/signals.js draws.

    nix develop -c python3 source/signals.py

The sizes are those of the city's manual for its signals (Handbuch Lichtsignalanlagen V 2.1, chapters 11, 12 and 14 and
annex J; "HB").

tiles/made/signals.bin: b'CSIG', uint32 version, uint32 count; then for each part its kind (KINDS), east and north from
ORIGIN and its height above the sea in cm, where it faces or an arm goes in hundredths of a degree from east to north, a
mast's height or an arm's length in cm (0 for the others), the street it is for (0 or 1) and its junction (all int32)."""
import hashlib, json, math, struct, sys
from collections import defaultdict

import numpy as np

from city_ground import ORIGIN, Ground
from swissdata import MADE, TILES, read_index, write_index
from transit import Decks

MAGIC, VERSION = b'CSIG', 1
KINDS = ('mast', 'arm', 'car', 'over', 'foot', 'bike', 'tram', 'box')   # as in viewer/signals.js
CLEAR = 2.35       # m from the ground to a head (HB 12.2.2)
CLEAR_BIKE = 1.53  # its red lens is 1.80 m up (HB 12.4)
BOARD = 1.4        # m: the backing board of three fields of 300 mm
MAST = 3.3         # m: a mast's cap, over three fields; the scan has its top at 3 to 3.5 m
BOX = 1.10         # m: the request box's button (HB 14.2)
OFF = 0.24         # m from the mast's middle to a head's
OFF_BOX = 0.11     # and to a request box's
ASIDE = 0.4       # m between two heads side by side
DECK = 60.0        # m from the ground up to a bridge's deck, at most
BESIDE = 1.0       # m from a mast to the deck it stands at the edge of
OVER_ARM = 0.1     # m a mast goes on above its arm


def turn(a, b):
    """How far two directions are apart, in degrees."""
    return abs((a - b + 180) % 360 - 180)


def parts(mast):
    """The parts of a mast of signals.json, from its foot: [(kind, east, north, up, direction, size, road)]."""
    out = []
    arms = mast.get('arms', [])
    out.append(('mast', 0.0, 0.0, 0.0, 0, max([MAST, *(arm['up'] + OVER_ARM for arm in arms)]), 0))
    for arm in arms:
        out.append(('arm', 0.0, 0.0, arm['up'], arm['towards'], arm['length'], 0))
    beside = []   # the ways the heads on the mast look
    for h in mast['heads']:
        way = math.radians(h['facing'])
        c, s = math.cos(way), math.sin(way)
        if h['kind'] == 'over':
            to, up = math.radians(arms[h['arm']]['towards']), arms[h['arm']]['up']
            out.append(('over', math.cos(to) * h['out'] + c * OFF, math.sin(to) * h['out'] + s * OFF, up - BOARD / 2, h['facing'], 0, h['road']))
            continue
        # one more that looks the same way hangs to the right of the first
        alike = [f for f in beside if turn(h['facing'], f) < 40]
        aside, along = ASIDE * len(alike), math.radians((alike or [0])[0])
        beside.append(h['facing'])
        up = CLEAR_BIKE if h['kind'] == 'bike' else CLEAR
        out.append((h['kind'], c * OFF + math.sin(along) * aside, s * OFF - math.cos(along) * aside, up, h['facing'], 0, h['road']))
    for b in mast.get('boxes', []):
        way = math.radians(b)
        out.append(('box', math.cos(way) * OFF_BOX, math.sin(way) * OFF_BOX, BOX, b, 0, 0))
    return out


def stands(masts, ground, decks):
    """The height each mast stands at, NaN where nothing is drawn. Where a deck is over the ground, a mast is on it or
    under it: at the height nearest that of its junction's masts that have only one, else on it where
    OpenStreetMap has a bridge, on the lower of two (a motorway goes over the other)."""
    at = np.array([m['at'] for m in masts])
    low = ground.heights(at)
    high = [decks.levels(*p, z, DECK) for p, z in zip(at, low)]
    known = defaultdict(list)
    for m, a, b in zip(masts, low, high):
        if math.isfinite(a) and not b:
            known[m['junction']].append(a)
    out = []
    for m, a, b in zip(masts, low, high):
        if near := known[m['junction']]:
            # at a deck's edge the point can be just beside it
            beside = b or [z for e, n in ((BESIDE, 0), (0, BESIDE), (-BESIDE, 0), (0, -BESIDE))
                           for z in decks.levels(m['at'][0] + e, m['at'][1] + n, a, DECK)]
            out.append(min([a, *beside], key=lambda z: abs(z - np.median(near))))
        else:
            out.append(b[0] if b and m.get('deck', False) else a)
    return out


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    masts = json.loads((TILES / 'signals.json').read_text())
    ground = Ground(MADE / 'ground')
    if not ground.squares:
        sys.exit('no ground in tiles/made/ground: make it first (docs/updating-data.md)')
    rows, off = [], 0
    for m, z in zip(masts, stands(masts, ground, Decks(MADE / 'structures'))):
        if not math.isfinite(z):
            off += 1
            continue
        e, n = m['at']
        for kind, x, y, up, way, size, road in parts(m):
            rows.append((KINDS.index(kind), *(round(v * 100) for v in (e + x - ORIGIN[0], n + y - ORIGIN[1], z + up, way, size)),
                         road, m['junction']))
    data = MAGIC + struct.pack('<II', VERSION, len(rows)) + np.array(rows, '<i4').tobytes()
    (MADE / 'signals.bin').write_bytes(data)
    write_index('signals', {'all': {'masts': len(masts) - off, 'parts': len(rows), 'bytes': len(data),
                                    'sha256': hashlib.sha256(data).hexdigest()}},
                {'sources': read_index()['signal-masts']['sources']}, replace=True, folder=MADE)
    print(f'tiles/made/signals.bin: {len(masts) - off} masts, {len(rows)} parts, {len(data) // 1024} KB; {off} left out where '
          'the ground has no height', file=sys.stderr)


if __name__ == '__main__':
    main()
