"""A glTF 2.0 binary file's triangles with their colour texture, for source/sculptures.py: what a
photo scan from Sketchfab has (no compression, no skins or morph targets)."""
import io, json, struct

import numpy as np
from PIL import Image

COMPONENT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
# the extensions whose meaning is read here (the rest of a material doesn't matter for a colour)
READ = {'KHR_materials_pbrSpecularGlossiness', 'KHR_materials_unlit'}
# Textures are read at most this wide: a scan's 8k textures, 16 to 20 of them, would take 4 GB, and
# the colours end up on corners a few cm apart.
TEXTURE = 2048


def _matrix(node):
    if 'matrix' in node:
        return np.array(node['matrix'], float).reshape(4, 4).T
    t = np.eye(4)
    x, y, z, w = node.get('rotation', (0, 0, 0, 1))
    r = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    t[:3, :3] = r * np.array(node.get('scale', (1, 1, 1)))
    t[:3, 3] = node.get('translation', (0, 0, 0))
    return t


class Model:
    """The triangles of every mesh in the default scene, in the scene's frame (y up, metres as the
    file has them): `position` (n, 3), `triangles` (m, 3) into it, `uv` (n, 2), and `texture` (m,),
    which of `textures` each triangle's colour comes from (-1: none, its material's colour in
    `colours`)."""

    def __init__(self, path):
        data = open(path, 'rb').read()
        magic, version, _ = struct.unpack('<III', data[:12])
        if magic != 0x46546C67 or version != 2:
            raise ValueError(f'{path}: not a binary glTF 2.0 file')
        length, kind = struct.unpack('<II', data[12:20])
        self.json = j = json.loads(data[20:20 + length])
        at = 20 + length
        self.bin = data[at + 8:at + 8 + struct.unpack('<I', data[at:at + 4])[0]] if at < len(data) else b''
        for ext in set(j.get('extensionsRequired', [])) - READ:
            raise ValueError(f'{path}: needs {ext}, which is not read')
        self._images = {}
        positions, triangles, uvs, textures = [], [], [], []
        count = 0
        scene = j['scenes'][j.get('scene', 0)]
        stack = [(n, np.eye(4)) for n in scene['nodes']]
        while stack:
            n, parent = stack.pop()
            node = j['nodes'][n]
            m = parent @ _matrix(node)
            stack += [(c, m) for c in node.get('children', [])]
            if 'mesh' not in node:
                continue
            for prim in j['meshes'][node['mesh']]['primitives']:
                if prim.get('mode', 4) != 4:
                    continue
                p = self.accessor(prim['attributes']['POSITION']).astype(float)
                p = p @ m[:3, :3].T + m[:3, 3]
                idx = (self.accessor(prim['indices']).astype(np.int64) if 'indices' in prim
                       else np.arange(len(p))).reshape(-1, 3)
                if np.linalg.det(m[:3, :3]) < 0:
                    idx = idx[:, ::-1]
                uv = (self.accessor(prim['attributes']['TEXCOORD_0']).astype(float)
                      if 'TEXCOORD_0' in prim['attributes'] else np.zeros((len(p), 2)))
                positions.append(p)
                uvs.append(uv)
                triangles.append(idx + count)
                textures.append(np.full(len(idx), self.colour_texture(prim.get('material'))))
                count += len(p)
        self.position = np.concatenate(positions)
        self.triangles = np.concatenate(triangles)
        self.uv = np.concatenate(uvs)
        self.texture = np.concatenate(textures)

    def accessor(self, i):
        a = self.json['accessors'][i]
        view = self.json['bufferViews'][a['bufferView']]
        dtype, width = np.dtype(COMPONENT[a['componentType']]), WIDTH[a['type']]
        start = view.get('byteOffset', 0) + a.get('byteOffset', 0)
        stride = view.get('byteStride', dtype.itemsize * width)
        raw = np.frombuffer(self.bin, np.uint8, stride * (a['count'] - 1) + dtype.itemsize * width, start)
        out = np.lib.stride_tricks.as_strided(raw, (a['count'], dtype.itemsize * width), (stride, 1)).copy()
        out = out.view(dtype).reshape(a['count'], width)
        if a.get('normalized'):
            out = out.astype(float) / np.iinfo(dtype).max
        return out if width > 1 else out[:, 0]

    def colour_texture(self, material):
        """The image index of a material's colour (glTF's base colour, or the diffuse of the
        specular-glossiness extension), or -1."""
        if material is None:
            return -1
        mat = self.json['materials'][material]
        sg = mat.get('extensions', {}).get('KHR_materials_pbrSpecularGlossiness', {})
        tex = sg.get('diffuseTexture') or mat.get('pbrMetallicRoughness', {}).get('baseColorTexture')
        return self.json['textures'][tex['index']]['source'] if tex else -1

    def image(self, i):
        """Image i as an (h, w, 3) float array of sRGB values 0..1, at most TEXTURE wide."""
        if i not in self._images:
            img = self.json['images'][i]
            view = self.json['bufferViews'][img['bufferView']]
            start = view.get('byteOffset', 0)
            im = Image.open(io.BytesIO(self.bin[start:start + view['byteLength']]))
            im.draft('RGB', (TEXTURE, TEXTURE))
            im = im.convert('RGB')
            if max(im.size) > TEXTURE:
                im = im.resize((min(TEXTURE, im.size[0]), min(TEXTURE, im.size[1])), Image.BOX)
            self._images[i] = np.asarray(im, np.float32) / 255
        return self._images[i]

    def colours_at(self, tri, bary):
        """The texture's colour (sRGB 0..1) at points given by triangle and barycentric weights."""
        uv = np.einsum('nk,nkd->nd', bary, self.uv[self.triangles[tri]])
        out = np.full((len(tri), 3), 0.6, np.float32)
        tex = self.texture[tri]
        for i in np.unique(tex):
            if i < 0:
                continue
            sel = tex == i
            im = self.image(i)
            h, w = im.shape[:2]
            # glTF's default sampler repeats; the scans' UVs stay within 0..1 anyway
            x = (np.mod(uv[sel, 0], 1) * w).astype(int).clip(0, w - 1)
            y = (np.mod(uv[sel, 1], 1) * h).astype(int).clip(0, h - 1)
            out[sel] = im[y, x]
        return out
