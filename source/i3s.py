"""The City of Bern's 3D model as it streams it, for the scripts that make a layer from it: I3S scene layers of
meshes on gisapp.bern.ch. Downloads are kept in ~/.cache/bern-3d/downloads, by the layer's version, so that a new
edition of a layer is downloaded anew."""
import gzip, json, struct, sys, urllib.request

import numpy as np

from swissdata import AGENT, fetch

SERVER = 'https://gisapp.bern.ch/server/rest/services/Hosted/{}/SceneServer/layers/0'


def get(url, name):
    """A file of a layer, unpacked: the server sends I3S's resources gzipped."""
    data = fetch(url, name).read_bytes()
    return gzip.decompress(data) if data[:2] == b'\x1f\x8b' else data


def strings(data):
    """The values of a text attribute, one for each feature of a node."""
    count, _ = struct.unpack_from('<II', data)
    out, at = [], 8 + 4 * count
    for length in struct.unpack_from(f'<{count}I', data, 8):
        out.append(data[at:at + length].rstrip(b'\0').decode().strip())
        at += length
    return out


def features(layer, cached, field=None):
    """The layer's version and [(feature id, value of the text `field` or None, triangles (n, 3, 3)), ...] with the
    corners as east, north, height in m, LV95 and LN02 as swissBUILDINGS3D: the full detail of each, from the leaves
    of the layer's tree. One that is in several leaves is there once for each. Downloads are cached under the name `cached`."""
    with urllib.request.urlopen(urllib.request.Request(f'{layer}?f=json', headers={'User-Agent': AGENT}), timeout=60) as r:
        info = json.load(r)
    if info['spatialReference'].get('latestWkid') != 2056 or info['spatialReference'].get('latestVcsWkid') != 5728:
        sys.exit(f'the layer is no longer in LV95 / LN02: {info["spatialReference"]}')
    buffer = info['geometryDefinitions'][0]['geometryBuffers'][0]
    if [k for k in buffer if k != 'offset'] != ['position', 'normal', 'uv0', 'color', 'featureId', 'faceRange']:
        sys.exit(f'the layer\'s geometry is laid out otherwise: {buffer}')
    version = info['version']
    attribute = next(a['key'] for a in info['attributeStorageInfo'] if a['name'] == field) if field else None
    nodes, page = [], 0
    while True:
        found = json.loads(get(f'{layer}/nodepages/{page}', f'{cached}-{version}-nodes-{page}.json'))['nodes']
        nodes += found
        if len(found) < info['nodePages']['nodesPerPage']:
            break
        page += 1
    out = []
    for node in nodes:
        if node.get('children') or 'mesh' not in node:
            continue   # the coarser levels
        r = node['mesh']['geometry']['resource']
        data = get(f'{layer}/nodes/{r}/geometries/0', f'{cached}-{version}-{r}.bin')
        vertices, count = struct.unpack_from('<II', data)
        # the corners are offsets from the middle of the node's box, in the layer's frame
        corners = np.frombuffer(data, '<f4', 3 * vertices, 8).reshape(-1, 3, 3).astype(float) + node['obb']['center']
        at = 8 + (12 + 12 + 8 + 4) * vertices   # past position, normal, uv0 and colour
        ids = np.frombuffer(data, '<u8', count, at).tolist()
        ranges = np.frombuffer(data, '<u4', 2 * count, at + 8 * count).reshape(-1, 2).tolist()
        values = [None] * count
        if field:
            values = strings(get(f'{layer}/nodes/{r}/attributes/{attribute}/0', f'{cached}-{version}-{r}-{field}.bin'))
            if len(values) != count:
                sys.exit(f'{layer}: {len(values)} values of {field} for {count} features in node {r}')
        out += [(fid, value, corners[first:last + 1]) for fid, value, (first, last) in zip(ids, values, ranges)]
    print(f'{layer.split("/")[-4]} {version}: {len({f[0] for f in out})} features, {sum(len(f[2]) for f in out)} triangles', file=sys.stderr)
    return version, out
