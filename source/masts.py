"""The power lines, the radio masts, the floodlights and the railways' signals and buffer stops of tiles/masts.json (swissmasts.py) on the city's ground and roofs:
tiles/made/masts.bin, which viewer/masts.js draws.

    nix develop -c python3 source/masts.py

All of it is bars: a tower's legs, braces and arms, a pole, a mast's panels, a stretch of a wire. The places, the heights, the towers'
arms and the wires' sag are measured where swissmasts.py could; how thick the bars are, how a tower is braced, what hangs on a
mast and the sizes named USUAL here are a likeness.

The file (gzipped by the build): b'CMST', uint32 version, uint32 length of the head (JSON: the origin, the number of bars, the colours (sRGB)), the head
padded to 4 bytes; then of all bars one after the other where each begins (east and north from the origin and the height above
the sea, int32, cm), of all how far it goes from there (int16, cm), of all its thickness (uint16, mm), of all its colour (uint8)."""
import hashlib, json, math, statistics, struct, sys
from collections import Counter

import numpy as np

from city_ground import ORIGIN, Ground
from swissdata import MADE, TILES, read_index, write_index
from transit import Decks

MAGIC, VERSION = b'CMST', 1
STEEL, WIRE, WOOD, PANEL, LAMP, GLASS, BLACK, RED, WHITE = range(9)   # numbers in COLOURS
COLOURS = [(138, 143, 144), (92, 96, 99), (112, 96, 80), (214, 215, 212), (196, 199, 200), (104, 84, 72),
           (34, 36, 38), (176, 44, 40), (228, 229, 226)]
SINK = 0.5             # m that a foot reaches into the ground
USUAL_TOWER = 28.0     # m, by the scan's median
USUAL_ARMS = ((3.0, 3.6), (6.5, 4.6), (10.0, 4.0))   # m under the top, and long to either side: a line of two circuits
USUAL_WIDTH = 0.13     # of its height that a tower is wide at its foot
WAIST = 1.0            # m that it is wide from its lowest arm up
SLIM = 1.5             # m: a tower narrower than this at its foot is one pole
USUAL_POLE = 10.0      # m, of a line in the country
USUAL_RADIO, USUAL_ROOF = 25.0, 4.0    # m, on the ground and on a roof: the median of swissTLM3D's on roofs is 5
USUAL_LIGHT = 14.0     # m, by the scan's median
SIGNAL = 4.6           # m, a railway signal's top, and its board's height and distance from the mast (a guess, by photos)
BOARD = 1.3
SAG = 2.1e-4           # of a stretch's length squared (1/m) that its wires sag, by the median of those measured, where none of its line's was
MOST = {'tower': 9.0, 'pole': 2.5}   # m that they sag then on the line's longest stretch, so that they stay clear of the ground
PIECE = 22.0           # m of a wire that are drawn straight, at most
DECK_UP = 80.0         # m over the ground that a roof is looked for


class Bars:
    def __init__(self):
        self.rows = []

    def add(self, p, q, width, colour=STEEL):
        self.rows.append((*p, *np.subtract(q, p), width, colour))


def turned(at, along):
    """A function from (m along a direction in degrees, m to its left, height) to a point."""
    c, s = math.cos(math.radians(along)), math.sin(math.radians(along))
    return lambda x, y, z: np.array([at[0] + c * x - s * y, at[1] + s * x + c * y, z])


def arms_of(row, foot):
    """A tower's top and arms: the measured ones, or usual ones."""
    top = row.get('top', foot + USUAL_TOWER)
    if row.get('arms'):
        return top, row['arms']
    part = min(1.0, (top - foot) / USUAL_TOWER)
    return top, [(top - down * part, long * part, long * part) for down, long in USUAL_ARMS]


def tower(bars, row, foot, ground):
    """A lattice tower: four legs that come together below the arms, each from the `ground` under it, braced crosswise, and its arms."""
    top, arms = arms_of(row, foot)
    at = turned(row['at'], row['along'])
    height = top - foot
    base = row.get('width') or USUAL_WIDTH * height
    if base < SLIM:
        for low, high, width in ((-SINK, 0.4, 0.6), (0.4, 0.75, 0.45), (0.75, 1.0, 0.3)):
            bars.add(at(0, 0, foot + (low if low < 0 else low * height)), at(0, 0, foot + high * height), width)
        waist = 0.3
    else:
        waist = min(WAIST, base)
        waisted = min(arms[-1][0] - 1.0, foot + 0.8 * height)
        half = lambda z: (np.interp(z, (foot, waisted, top - 2, top), (base, waist, waist * 0.7, 0.2))) / 2
        levels = [foot]
        while levels[-1] < top - 1:
            levels.append(min(top, levels[-1] + max(1.8, 1.5 * 2 * half(levels[-1]))))
        corners = [(1, 1), (1, -1), (-1, -1), (-1, 1)]
        feet = ground.heights(np.array([at(x * base / 2, y * base / 2, 0)[:2] for x, y in corners]))
        # up a slope from the tower's middle a leg begins on the ground too, but under the next level
        feet = np.minimum(np.where(np.isfinite(feet), feet, foot), levels[1] - 0.5)
        for low, high in zip(levels, levels[1:]):
            a, b = half(low), half(high)
            begin = feet if low == foot else [low] * 4
            for k, (x, y) in enumerate(corners):
                u, v = corners[(k + 1) % 4]
                under = SINK if low == foot else 0
                bars.add(at(x * a, y * a, begin[k] - under), at(x * b, y * b, high), 0.16 if low < waisted else 0.12)
                bars.add(at(x * a, y * a, begin[k]), at(u * b, v * b, high), 0.07)
                bars.add(at(u * a, v * a, begin[(k + 1) % 4]), at(x * b, y * b, high), 0.07)
    for z, *reach in arms:
        for side, long in zip((1, -1), reach):
            if long < 0.8:
                continue
            tip, deep = at(0, side * long, z), min(1.1, max(0.4, top - z))
            for x in (-waist / 2, waist / 2):
                bars.add(at(x, 0, z), tip, 0.1)
                bars.add(at(x, 0, z + deep), tip, 0.08)
            for part in (0.35, 0.65):   # between the upper and the lower
                bars.add(at(0, side * long * part, z), at(0, side * long * (part - 0.2), z + deep * (1.2 - part)), 0.06)


def pole(bars, row, foot):
    """A wooden pole with a crossarm."""
    top, at = row.get('top', foot + USUAL_POLE), turned(row['at'], row['along'])
    bars.add(at(0, 0, foot - SINK), at(0, 0, top), 0.26, WOOD)
    bars.add(at(0, -0.9, top - 0.6), at(0, 0.9, top - 0.6), 0.1)


def ends(row, foot):
    """Where a tower's or a pole's wires are fixed, by their level from the top down and their side, as points: {(level, side): point}."""
    at = turned(row['at'], row['along'])
    if row['kind'] == 'pole':
        top = row.get('top', foot + USUAL_POLE)
        return {(0, 0): at(0, 0, top + 0.1), (1, 1): at(0, 0.85, top - 0.45), (1, -1): at(0, -0.85, top - 0.45)}
    top, arms = arms_of(row, foot)
    return {(0, 0): at(0, 0, top)} | {(level, side): at(0, side * long, z) for level, (z, *reach) in enumerate(arms, 1)
                                      for side, long in zip((1, -1), reach) if long >= 0.8}


def wires(bars, a, b, feet, sag):
    """The wires from one tower or pole to the next."""
    length = math.dist(a['at'], b['at'])
    turned_round = -1 if math.cos(math.radians(a['along'] - b['along'])) < 0 else 1   # one's left is the other's right
    last = ends(b, feet[1])
    for (level, side), p in ends(a, feet[0]).items():
        q = last.get((level, side * turned_round))
        if q is None:
            continue
        power = a['kind'] == b['kind'] == 'tower'
        hang = sag * (0.8 if level == 0 and power else 1)   # what runs along the top is the earth's
        t = np.linspace(0, 1, max(4, math.ceil(length / PIECE)) + 1)
        at = p + t[:, None] * (q - p)
        at[:, 2] -= 4 * hang * t * (1 - t)
        for k in range(len(t) - 1):
            bars.add(at[k], at[k + 1], 0.028 if power else 0.014, WIRE)
        if power and level:   # the insulators
            for end, on in ((at[0], at[1]), (at[-1], at[-2])):
                bars.add(end, end + (on - end) * min(0.4, 1.6 / math.dist(end, on)), 0.2, GLASS)


def radio(bars, row, foot, roof):
    """A radio mast: a steel tube, and near its top the panels for mobile phones, three round it, over each other on a high one."""
    top, at = row['top'], turned(row['at'], 0)
    height = top - foot
    if roof:
        bars.add(at(0, 0, foot - 0.2), at(0, 0, top), 0.11)
    else:
        for low, high, width in ((-SINK, 0.45, 0.7), (0.45, 0.8, 0.5), (0.8, 0.95, 0.3), (0.95, 1.0, 0.08)) if height > 12 else ((-SINK, 1.0, 0.25),):
            bars.add(at(0, 0, foot + (low if low < 0 else low * height)), at(0, 0, foot + high * height), width)
    if row.get('plain') or height < 2.5:
        return
    out = 0.35 if roof else 0.65
    for ring in range(2 if height > 18 and not roof else 1):
        high = top - 0.05 * height - 2.8 * ring
        for k in range(3):
            c, s = math.cos(math.radians(30 + 120 * k)) * out, math.sin(math.radians(30 + 120 * k)) * out
            bars.add(at(c, s, high - min(2.0, 0.5 * height)), at(c, s, high), 0.28, PANEL)
            bars.add(at(0, 0, high - 0.5), at(c, s, high - 0.5), 0.06)


def light(bars, row, foot):
    """A floodlight's mast: a beam across its top with lamps that look down at the field, or round it without one near."""
    top, at = row.get('top', foot + USUAL_LIGHT), turned(row['at'], row.get('along', 0))
    height = top - foot
    bars.add(at(0, 0, foot - SINK), at(0, 0, foot + 0.5 * height), 0.26)
    bars.add(at(0, 0, foot + 0.5 * height), at(0, 0, top), 0.17)
    if 'along' in row:
        bars.add(at(0, -1.1, top - 0.2), at(0, 1.1, top - 0.2), 0.09)
        for y in (-0.95, -0.32, 0.32, 0.95):
            bars.add(at(0.05, y, top - 0.1), at(0.5, y, top - 0.35), 0.4, LAMP)
    else:
        for x, y in ((1, 0), (0, 1), (-1, 0), (0, -1)):
            bars.add(at(0.1 * x, 0.1 * y, top - 0.1), at(0.6 * x, 0.6 * y, top - 0.3), 0.35, LAMP)


def signal(bars, row, foot):
    """A railway signal: a mast with a black board, which looks at the train that comes."""
    at = turned(row['at'], row['along'])
    bars.add(at(0, 0, foot - SINK), at(0, 0, foot + SIGNAL), 0.14)
    for y in (-0.13, 0.13):   # as wide as two round ones
        bars.add(at(-0.2, y, foot + SIGNAL - BOARD), at(-0.2, y, foot + SIGNAL), 0.3, BLACK)


def buffer(bars, row, foot):
    """A buffer stop: a red and white beam over the track, held by a strut from each rail."""
    at = turned(row['at'], row['along'])
    for k in range(5):
        bars.add(at(0, -1.2 + 0.48 * k, foot + 1.25), at(0, -0.72 + 0.48 * k, foot + 1.25), 0.3, WHITE if k % 2 else RED)
    for y in (-0.75, 0.75):
        bars.add(at(0, y, foot), at(0, y, foot + 1.25), 0.16)
        bars.add(at(1.5, y, foot + 0.1), at(0, y, foot + 1.15), 0.14)


def packed(bars):
    """The file's bytes."""
    rows = np.array(bars.rows)
    if not np.isfinite(rows).all() or abs(rows[:, 3:6]).max() > 300:   # what an int16 holds
        sys.exit('a bar without a place, or a longer one than the file can hold')
    head = json.dumps({'origin': ORIGIN, 'bars': len(rows), 'colours': COLOURS}).encode()
    head += b' ' * (-len(head) % 4)
    start = np.round((rows[:, :3] - (*ORIGIN, 0)) * 100)
    way = np.round((rows[:, :3] + rows[:, 3:6] - (*ORIGIN, 0)) * 100) - start   # so that one ends where the next begins
    return b''.join([MAGIC, struct.pack('<II', VERSION, len(head)), head, start.astype('<i4').tobytes(), way.astype('<i2').tobytes(),
                     np.round(rows[:, 6] * 1000).astype('<u2').tobytes(), rows[:, 7].astype(np.uint8).tobytes()])


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    ground = Ground(MADE / 'ground')
    if not ground.squares:
        sys.exit('no ground in tiles/made/ground: make it first (docs/updating-data.md)')
    rows, roofs, decks = json.loads((TILES / 'masts.json').read_text()), Decks(MADE / 'buildings'), Decks(MADE / 'structures')
    feet = {id(row): float(ground.heights(np.array([row['at']]))[0]) for row in rows if 'at' in row}
    bars, count = Bars(), Counter()
    for row in rows:
        kind = row['kind']
        if kind == 'line':
            # where it isn't measured, as much as on the rest of the line, for its length
            stretches = list(zip(row['through'], row['through'][1:]))
            length = [math.dist(rows[a]['at'], rows[b]['at']) for a, b in stretches]
            known = [sag / m ** 2 for sag, m in zip(row['sags'], length) if sag is not None and m > 80]
            usual = statistics.median(known) if known else min(SAG, MOST[rows[row['through'][0]]['kind']] / max(length) ** 2)
            for (a, b), sag, m in zip(stretches, row['sags'], length):
                pair = rows[a], rows[b]
                wires(bars, *pair, [feet[id(r)] for r in pair], usual * m ** 2 if sag is None else sag)
                count['stretches of wire'] += 1
            continue
        foot = feet[id(row)]
        if row.get('bridge') and (deck := decks.height(*row['at'], foot, DECK_UP)) > foot:
            foot = deck
        if kind == 'radio':
            # on the highest roof there that is under its top
            most = row.get('top', foot + DECK_UP) - 0.8
            e, n = row['at']
            roof = max((z for x, y in ((0, 0), (0.5, 0), (-0.5, 0), (0, 0.5), (0, -0.5))
                        if math.isfinite(z := roofs.height(e + x, n + y, (foot + most) / 2, (most - foot) / 2))), default=None) if most > foot else None
            if roof is None and row.get('roof'):
                count['left out: no roof'] += 1
                continue
            stands = foot if roof is None else roof
            row = {'top': stands + (USUAL_RADIO if roof is None else USUAL_ROOF)} | row
            radio(bars, row, stands, roof is not None)
            count['radio, on a roof' if roof is not None else 'radio, on the ground'] += 1
            continue
        if kind == 'tower':
            tower(bars, row, foot, ground)
        else:
            {'pole': pole, 'light': light, 'signal': signal, 'buffer': buffer}[kind](bars, row, foot)
        count[kind] += 1
    data = packed(bars)
    (MADE / 'masts.bin').write_bytes(data)
    write_index('masts', {'all': {'bars': len(bars.rows), 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}},
                {'sources': read_index()['mast-places']['sources']}, replace=True, folder=MADE)
    print(f'tiles/made/masts.bin: {len(bars.rows)} bars, {len(data) // 1024} KB; {dict(count)}', file=sys.stderr)


if __name__ == '__main__':
    main()
