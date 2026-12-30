"""What stands on the sports fields (tiles/sports.json), for streetfurniture.py: football and handball
goals with their nets, tennis and beach volleyball nets, basketball hoops. Their sizes are the rules', but for the posts'
thickness and how deep a goal's net is, which are guesses. Apart from the lines, so that a change here doesn't make the
ground again."""
import math

import numpy as np

WHITE, CORDS, DARK, HOOP = (235, 235, 230), (205, 207, 205), (98, 106, 104), (196, 88, 44)
# in m: a goal's width between its posts, its height, the posts' thickness, how deep its net is
GOALS = {'soccer': (7.32, 2.44, 0.12, 2.0), 'handball': (3, 2, 0.08, 1.0)}
# from post to post, the posts' thickness, the net's lower and upper edge over the ground, its colour
NETS = {'tennis': (12.8, 0.08, 0.02, 0.91, DARK), 'beachvolleyball': (10, 0.1, 1.43, 2.43, CORDS)}
MESH = 0.5      # m between a net's cords, far more than a real one's 10 cm, to have fewer triangles
CORD = 0.02     # m


def equipment(field):
    """The things that stand on a field, each as where it stands (east, north) and its boxes: (east, north, radians from east,
    length, width, base, top, colour), base and top over the ground."""
    sport, middle, along, length, _ = field
    if sport in NETS:
        parts = [(0, 1, net(*NETS[sport]))]
    else:
        parts = [(length / 2, end, hoop() if sport == 'basketball' else goal(*GOALS[sport])) for end in (1, -1)]
    for x, end, boxes in parts:
        turn = end * np.array([along, (-along[1], along[0])])
        yield middle + (x, 0) @ turn, [(*(middle + (x + dx, dy) @ turn), math.atan2(along[1], along[0]), *rest) for dx, dy, *rest in boxes]


def steps(a, b):
    return np.linspace(a, b, max(1, round((b - a) / MESH)) + 1)


# each thing's boxes: (x, y, length along the field, width across it, base, top, colour), x out of the field from where it
# stands and y across


def goal(wide, high, post, deep):
    y = (wide + post) / 2
    yield 0, 0, post, wide, high, high + post, WHITE
    for side in (-y, y):
        yield 0, side, post, post, 0, high + post, WHITE
    # the net: level cords behind and at the sides, upright ones there, and those from the front over the top
    for level in steps(0, high)[1:]:
        yield deep, 0, CORD, wide, level - CORD, level, CORDS
        for side in (-y, y):
            yield deep / 2, side, deep, CORD, level - CORD, level, CORDS
    for across in steps(-y, y):
        yield deep, across, CORD, CORD, 0, high, CORDS
    for across in steps(-y, y)[1:-1]:
        yield deep / 2, across, deep, CORD, high - CORD, high, CORDS
    for back in steps(0, deep)[1:-1]:
        for side in (-y, y):
            yield back, side, CORD, CORD, 0, high, CORDS


def hoop():
    # the board's face 1.20 m inside the end line, the ring's middle 1.575 m, its post outside the field
    yield 0.6, 0, 0.15, 0.15, 0, 3.4, DARK
    yield -0.3, 0, 1.8, 0.1, 3.2, 3.3, DARK
    yield -1.18, 0, 0.04, 1.8, 2.9, 3.95, WHITE
    yield -1.575, 0, 0.45, 0.45, 3.03, 3.05, HOOP


def net(wide, post, low, high, colour):
    for side in (-wide / 2, wide / 2):
        yield 0, side, post, post, 0, high + 0.12, DARK
    yield 0, 0, 0.03, wide, high - 0.06, high, WHITE
    for level in np.arange(low, high - 0.1, 0.2):
        yield 0, 0, CORD, wide, level, level + CORD, colour
    for across in steps(-wide / 2, wide / 2)[1:-1]:
        yield 0, across, CORD, CORD, low, high, colour
