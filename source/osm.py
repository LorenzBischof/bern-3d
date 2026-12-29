"""OpenStreetMap's extract of Bern, which the scripts here read: cut out of Geofabrik's of Switzerland
(some 500 MB, renewed every day) with osmium and kept in ~/.cache/bern-3d/osm. Delete it there for a newer one."""
import os, subprocess, sys
from pathlib import Path

from swissdata import fetch, locked

URL = 'https://download.geofabrik.de/europe/switzerland-latest.osm.pbf'
FILE = Path.home() / '.cache/bern-3d/osm/geofabrik-bern.osm.pbf'
BOX = '7.172,46.729,7.768,47.169'   # degrees: the city and the lines into it


def osmium(*args):
    try:
        subprocess.run(['osmium', *map(str, args)], check=True)
    except FileNotFoundError:
        sys.exit('needs osmium: run in `nix develop -c python3 source/...`')


@locked('osm')   # downloaded once, though several scripts ask for it
def extract():
    """The extract's path."""
    if not FILE.exists():
        country = fetch(URL, 'switzerland-latest.osm.pbf')
        FILE.parent.mkdir(parents=True, exist_ok=True)
        part = FILE.with_name(f'part-{os.getpid()}.osm.pbf')
        osmium('extract', '-O', '-b', BOX, country, '-o', part)   # ways that cross the edge whole
        part.replace(FILE)
        country.unlink(missing_ok=True)
    return FILE


def only(name, *filters):
    """Filter the city extract afresh, as a script may have changed its filters."""
    pbf = extract()
    out = pbf.with_name(f'{pbf.stem}-{name}.osm')
    part = out.with_suffix(f'.{os.getpid()}.osm')
    try:
        osmium('tags-filter', '-O', pbf, *filters, '-o', part)
        part.replace(out)
    finally:
        part.unlink(missing_ok=True)
    return out
