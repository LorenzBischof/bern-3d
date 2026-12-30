"""The paint of the sports fields in tiles/sports.json (swisssports.py), for swissground.py. The lines within a field are its
sport's rules' (IFAB Laws of the Game 1, ITF Rules of Tennis, FIBA, IHF and FIVB court drawings)."""
import json, math

import numpy as np
import shapely
from shapely import LineString, Point, box

from swissdata import TILES

FILE = TILES / 'sports.json'
LINE = {'soccer': 0.1}   # m wide, the others' 0.05


def read_fields():
    """The (sport, middle, direction as a unit vector, length, width) of each field."""
    return [(sport, np.array((e, n)), np.array((math.cos(math.radians(along)), math.sin(math.radians(along)))), length, width)
            for sport, e, n, along, length, width in json.loads(FILE.read_text())]


def drawing(sport, length, width):
    """A field's lines but the outer ones on the plane, x along it and y across from its middle."""
    x, y = length / 2, width / 2
    middle = LineString([(0, -y), (0, y)])
    circle = lambda cx, r: Point(cx, 0).buffer(r, quad_segs=8)
    out, ends = [], []   # `ends`: what each half has, at its end x = +length/2
    if sport == 'soccer':
        # the penalty and the goal area, and the penalty arc round the mark, where it is outside the area
        area = box(x - 16.5, -20.16, x, 20.16)
        out = [middle, circle(0, 9.15)]
        ends = [area, box(x - 5.5, -9.16, x, 9.16), circle(x - 11, 9.15).exterior - area]
    elif sport == 'tennis':
        out = [box(-x, -4.115, x, 4.115), box(-6.4, -4.115, 6.4, 4.115), LineString([(-6.4, 0), (6.4, 0)])]
        ends = [LineString([(x, 0), (x - 0.1, 0)])]
    elif sport == 'basketball':
        # the restricted area, the free throw half circle, and the three point line round the basket, straight 0.9 m from the sides
        key, straight, basket = box(x - 5.8, -2.45, x, 2.45), y - 0.9, x - 1.575
        out = [middle, circle(0, 1.8)]
        ends = [key, circle(x - 5.8, 1.8).exterior - key, circle(basket, 6.75) & box(-x, -straight, x, straight) | box(basket, -straight, x, straight)]
    elif sport == 'handball':
        # the goal area line 6 m from the goal of 3 m, the free throw line at 9 m (dashed 15 cm, drawn whole), the 7 m mark
        goal = LineString([(x, -1.5), (x, 1.5)])
        out = [middle]
        ends = [goal.buffer(6, quad_segs=8), goal.buffer(9, quad_segs=8), LineString([(x - 7, -0.5), (x - 7, 0.5)])]
    shapes = [*out, *ends, *shapely.transform(ends, np.negative)]
    return [s.exterior if s.geom_type == 'Polygon' else s for s in shapes]


def lines(field):
    """The paint of a field's lines, as an area."""
    sport, middle, along, length, width = field
    wide = LINE.get(sport, 0.05)
    # the outer lines belong to the field they bound
    whole = box(-length / 2, -width / 2, length / 2, width / 2)
    paint = shapely.union_all([whole - whole.buffer(-wide, join_style='mitre'),
                               *shapely.buffer(drawing(sport, length, width), wide / 2, cap_style='flat', join_style='mitre')]) & whole
    turn = np.array([along, (-along[1], along[0])])
    return shapely.transform(paint, lambda c: middle + c @ turn)
