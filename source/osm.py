"""OpenStreetMap's extract of Bern, which the scripts here read: cut out of Geofabrik's of Switzerland
(some 500 MB, renewed every day) with osmium and kept in ~/.cache/bern-3d/osm. Delete it there for a newer one."""
import os, subprocess, sys
import xml.etree.ElementTree as ET
from pathlib import Path

from swissdata import fetch, locked, to_lv95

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


def read(path):
    """OpenStreetMap's XML: the nodes as {id: (east, north, tags)} and the ways as [(tags, [node id,
    ...])]."""
    root = ET.parse(path).getroot()
    if root.tag != 'osm':
        raise ValueError(f'{path} is not an OSM XML extract')
    tags = lambda el: {t.get('k'): t.get('v') for t in el.findall('tag')}
    nodes = {nd.get('id'): (*to_lv95(float(nd.get('lat')), float(nd.get('lon'))), tags(nd)) for nd in root.iter('node')}
    ways = [(tags(way), [r.get('ref') for r in way.findall('nd')]) for way in root.iter('way')]
    return nodes, ways
