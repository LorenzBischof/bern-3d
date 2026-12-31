"""How high the street lamps are and where exactly their heads, from the laser scan, into tiles/street-lamps.json: a line for
each head it sees, with its place and its top in m above the sea. ewb's lights (bernlamps.py) are to the metre and
have no height. streetfurniture.py takes them from there, as reading the scan takes its downloads (19 GB).

    nix develop -c python3 source/scanlamps.py

A head is a small group of the scan's points that are nothing else (class 1), within REACH of a light and LAMP_UP over the ground
or the bridge it is on. Tram wires, signs and signals can look the same, but lamps in a street are as high as one
another: only those are kept that have another as high (ALIKE) within ROUND."""
import sys

import numpy as np
from scipy.spatial import cKDTree

import bernlamps
from bernsignals import linked, scanned_near
from city_ground import Ground
from swissdata import MADE, check_made, write_index, write_rows
from streetfurniture import HEADS, LAMP_UP
from transit import Decks

REACH = 1.0          # m from ewb's light, which is to the metre, to the middle of its head
LINK = 0.6           # m between points of one head
POINTS = 3           # at least
WIDE = 1.5           # m a head is long, at most
TALL = 0.5           # m under its top that are the head; the arm and the pole can be in the group too
GROUP = 2.5          # m across that the whole group is at most: else it is a wire, a tree or a building site
ROUND = 120.0        # m
ALIKE = 0.6          # m
SOURCES = {
    'swissSURFACE3D (2023)': {
        'url': 'https://www.swisstopo.admin.ch/en/height-model-swisssurface3d',
        'licence': 'swisstopo open geodata, https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices'},
    'Energie Wasser Bern (where to look)': bernlamps.SOURCE,
}


def head(light, feet, points):
    """The head nearest the light (east, north) in the scan's points (east, north, height): (east, north, its top, how far
    over the foot), or None. `feet`: the heights a lamp can stand on there, the ground's and the decks'."""
    best = None
    label = linked(points, LINK) if len(points) else np.zeros(0)
    for k in np.unique(label):
        group = points[label == k]
        top = group[:, 2].max()
        part = group[group[:, 2] > top - TALL]
        up = [top - z for z in feet if LAMP_UP[0] < top - z < LAMP_UP[1]]
        if len(part) < POINTS or not up or np.ptp(part[:, :2], 0).max() > WIDE or np.ptp(group[:, :2], 0).max() > GROUP:
            continue
        middle = (part[:, :2].min(0) + part[:, :2].max(0)) / 2
        far = np.hypot(*(middle - light))
        if far <= REACH and (best is None or far < best[0]):
            best = far, (*middle, top, min(up))
    return best and best[1]


def alike(heads):
    """Which of the heads (east, north, top, over the foot) have another as high near them."""
    a, b = cKDTree(heads[:, :2]).query_pairs(ROUND, output_type='ndarray').T
    ok = (np.hypot(*(heads[a, :2] - heads[b, :2]).T) > bernlamps.APART) & (abs(heads[a, 3] - heads[b, 3]) < ALIKE)
    return np.isin(np.arange(len(heads)), (a[ok], b[ok]))


def main():
    if len(sys.argv) != 1:
        sys.exit(__doc__)
    check_made('ground')
    ground, decks = Ground(MADE / 'ground'), Decks(MADE / 'structures')
    lights, _ = bernlamps.lights()
    lights = np.unique(lights[[ground.inside(*p) for p in lights]], axis=0)
    points = scanned_near(lights, REACH + GROUP, ground)
    points[:, 2] += ground.heights(points[:, :2])   # over the sea again
    tree, found = cKDTree(points[:, :2]), []
    for light, z in zip(lights, ground.heights(lights)):
        near = points[tree.query_ball_point(light, REACH + GROUP)]
        if at := head(light, [z, *decks.levels(*light, z, 60)], near[near[:, 2] > z + LAMP_UP[0] - TALL]):
            found.append(at)
    found = np.array(found)
    kept = found[alike(found)]
    kept = np.unique(np.round(kept, 2), axis=0)
    print(f'{len(lights)} lights, {len(found)} heads, {len(kept)} with one alike near them, '
          f'{np.percentile(kept[:, 3], [25, 50, 75]).round(1).tolist()} m high', file=sys.stderr)
    write_rows(HEADS, [{'at': [e, n], 'top': top} for e, n, top, _ in kept.tolist()])
    write_index('street-lamps', {'all': {'heads': len(kept)}}, {'sources': SOURCES}, replace=True)


if __name__ == '__main__':
    main()
