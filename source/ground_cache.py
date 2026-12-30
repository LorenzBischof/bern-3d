"""The slow steps of the ground, kept in ~/.cache/bern-3d/ground by all they are made from: the triangulation of each square
(ground_tin.py), most of the work on it, the squares themselves (swissground.py), and what the city's streets are made of (ground_surfaces.py), which is worked out for all of it at
once. Most changes to the ground's code (its colours, stairs or what is painted on it) leave the first and the last as they are in all squares but a few.
Each is kept as soon as it is made, so that a run that is stopped is gone on with."""
import functools, hashlib, os, time, zipfile

import numpy as np
import shapely

import digests
from swissdata import CACHE, TILES

KEPT = CACHE.parent / 'ground'
KEEP_BYTES = 1.5e9   # some twice the city's


def digest(parts):
    """Of arrays, geometries and what json can write."""
    found = hashlib.sha256()
    for part in parts:
        if isinstance(part, shapely.Geometry):
            part = shapely.to_wkb(part)
        if isinstance(part, np.ndarray):
            data = f'{part.dtype}{part.shape}'.encode() + part.tobytes()
        elif isinstance(part, bytes):
            data = part
        else:
            data = repr(part).encode()
        found.update(f'{type(part).__name__} {len(data)} '.encode() + data)
    return found.hexdigest()


@functools.cache
def made_with(script, name):
    """The code of a step, this function or class and what it uses, and the pinned packages."""
    return repr([sorted(digests.code(script, name).items()), (TILES.parent / 'flake.lock').read_text()])


def kept(script, name, made_from, make):
    """The arrays by name that make() gives, the step `name` in `script`, from the cache where they were made from the same."""
    path = KEPT / f'{digest([made_with(script, name), *made_from])[:32]}.npz'
    try:
        with np.load(path) as file:
            arrays = dict(file)
        os.utime(path)   # used
        return arrays
    except (OSError, ValueError, EOFError, zipfile.BadZipFile):
        pass   # not there, or not whole
    arrays = make()
    KEPT.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(f'.{os.getpid()}.tmp')
    with temporary.open('wb') as file:
        np.savez(file, **arrays)
    temporary.replace(path)
    return arrays


def prune(room=KEEP_BYTES):
    """Removes those used longest ago past `room` bytes, and what a run that was stopped was writing."""
    for path in KEPT.glob('*.tmp'):
        if path.stat().st_mtime < time.time() - 3600:
            path.unlink(missing_ok=True)
    for path in sorted(KEPT.glob('*.npz'), key=lambda path: -path.stat().st_mtime):
        room -= path.stat().st_size
        if room < 0:
            path.unlink(missing_ok=True)
