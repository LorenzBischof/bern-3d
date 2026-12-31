"""The grain of the ground close by, viewer/textures/surfaces.jpg. Run by hand (it needs Pillow); the result is in git:

    nix develop .#sculptures -c python3 source/surface_texture.py

One picture that repeats, a pattern in each channel: the mottle of a lawn in red, of a meadow in blue (METRES across), and grit
in green (gravel, and finer asphalt and grass). Each shades the ground's colour, 0.5 leaving it as it is, and is 0.5 on average, so
that its smaller mipmap levels fade into the plain colour.

The grit is ambientCG's photo (CC0), without what is as large as a good part of the picture: that is what one sees repeat. The
lawn and the meadow are noise with as much of each size as swisstopo's aerial photo has there, but the same in every direction:
the photo itself would show its mowing lanes and spots again and again.
"""
import io
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

from swissdata import fetch

SIZE, METRES = 512, 25.6
GRIT = 'Gravel040'
LAWN, MEADOW = (2600457, 1199105), (2602415, 1197580)   # LV95, the middle of plain grass 17 m wide
PHOTO = ('https://wms.geo.admin.ch/?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=ch.swisstopo.swissimage&CRS=EPSG:2056'
         '&BBOX={},{},{},{}&WIDTH=340&HEIGHT=340&FORMAT=image/jpeg&STYLES=')
LARGEST = 6   # m: larger patches look blotchy
OUT = Path(__file__).parent.parent / 'viewer/textures/surfaces.jpg'


def light(picture):
    """The logarithm of how light a picture is."""
    return np.log((np.asarray(picture.convert('RGB')) / 255) ** 2.2 @ [0.2126, 0.7152, 0.0722] + 0.01)


def frequencies(size, metres):
    """How often each part of a picture's spectrum repeats in a metre."""
    f = np.fft.fftfreq(size, metres / size)
    return np.hypot(f, f[:, None])


def even(a):
    """A pattern spread to 0 to 1 about a mean of 0.5: 2.5 standard deviations each way."""
    for _ in range(4):   # cutting off the ends moves the mean
        a = np.clip((a - a.mean()) / (5 * a.std()), -0.5, 0.5)
    return np.clip(a - a.mean() + 0.5, 0, 1)


def grit():
    with zipfile.ZipFile(fetch(f'https://ambientcg.com/get?file={GRIT}_1K-JPG.zip', f'{GRIT}_1K-JPG.zip')) as z:
        picture = Image.open(io.BytesIO(z.read(f'{GRIT}_1K-JPG_Color.jpg'))).resize((SIZE, SIZE), Image.LANCZOS)
    keep = 1 - np.exp(-(frequencies(SIZE, 1) / 5) ** 4)   # nothing longer than about a fifth of it
    return even(np.fft.ifft2(np.fft.fft2(light(picture)) * keep).real)


def mottle(place, seed):
    e, n = place
    half = 8.5
    path = fetch(PHOTO.format(e - half, n - half, e + half, n + half), f'grass-{e}-{n}.jpg')
    a = light(Image.open(path))
    size = len(a)
    # without its slope, and fading out to its edges: the jump there isn't the grass's
    y, x = np.mgrid[0:size, 0:size] / size
    plane = np.c_[np.ones(size * size), x.ravel(), y.ravel()]
    a = a - (plane @ np.linalg.lstsq(plane, a.ravel(), rcond=None)[0]).reshape(a.shape)
    power = np.abs(np.fft.fft2(a * np.outer(np.hanning(size), np.hanning(size)))) ** 2
    f = frequencies(size, 2 * half)
    edges = np.geomspace(1 / 8, 10, 24)
    rings = [(np.sqrt(low * high), power[(f >= low) & (f < high)].mean()) for low, high in zip(edges, edges[1:])]
    at, much = np.log(rings).T
    f = frequencies(SIZE, METRES)
    amplitude = np.exp(np.interp(np.log(np.maximum(f, 1e-3)), at, much) / 2) * (f >= 1 / LARGEST)
    return even(np.fft.ifft2(np.fft.fft2(np.random.default_rng(seed).normal(size=(SIZE, SIZE))) * amplitude).real)


if __name__ == '__main__':
    picture = Image.fromarray(np.round(np.dstack([mottle(LAWN, 3), grit(), mottle(MEADOW, 4)]) * 255).astype(np.uint8))
    # each channel a pattern of its own: no channel at half the size
    picture.save(OUT, quality=75, subsampling=0, optimize=True)
    print(f'{OUT}: {OUT.stat().st_size / 1000:.0f} kB, means {np.asarray(Image.open(OUT)).mean((0, 1)) / 255}')
