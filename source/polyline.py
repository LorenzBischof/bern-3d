"""Lines of corners in space."""
import numpy as np


def straight(points, within=0.04):
    """A line without the corners that are within so many m of it, also in height (Douglas-Peucker)."""
    if len(points) < 3:
        return points
    a, d = points[0], points[-1] - points[0]
    rel = points - a
    off = np.linalg.norm(rel - np.outer(rel @ d / (d @ d), d), axis=1) if d @ d else np.linalg.norm(rel, axis=1)
    k = int(off.argmax())
    return np.array([a, points[-1]]) if off[k] <= within else np.concatenate([straight(points[:k + 1], within)[:-1], straight(points[k:], within)])
