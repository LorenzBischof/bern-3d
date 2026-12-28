// A tile's meshes as the viewer loads them: the parts of a layer packed into one mesh, and the
// meshes as a binary glTF compressed with meshopt. What goes into a mesh, and how it is
// simplified, is build.mjs's; this only packs and writes it.
import { MeshoptEncoder } from 'meshoptimizer';

// The buildings of a tile as one mesh: one after the other, with where each starts.
export function buildingsMesh(buildings) {
  const vertices = buildings.reduce((s, b) => s + b.position.length / 3, 0);
  const triangles = buildings.reduce((s, b) => s + b.index.length / 3, 0);
  const position = new Float32Array(3 * vertices), colour = new Uint8Array(4 * vertices), index = new Uint32Array(3 * triangles);
  // the windows' grid on the walls (facades.mjs), zeros where there is none
  const window = new Float32Array(2 * vertices), facade = new Uint8Array(4 * vertices), facade2 = new Uint8Array(4 * vertices);
  const egid = [], first = [];
  let v = 0, t = 0;
  for (const b of buildings) {
    egid.push(b.egid);
    first.push(t / 3);
    position.set(b.position, 3 * v);
    colour.set(b.colour, 4 * v);
    if (b.window) {
      window.set(b.window, 2 * v);
      facade.set(b.facade, 4 * v);
      facade2.set(b.facade2, 4 * v);
    }
    for (let i = 0; i < b.index.length; i++) index[t + i] = b.index[i] + v;
    v += b.position.length / 3;
    t += b.index.length;
  }
  // only where some building has windows (not in the preview's squares)
  const windows = buildings.some((b) => b.window) ? { window, facade, facade2 } : {};
  return { name: 'buildings', position, colour, ...windows, index, extras: { layer: 'buildings', egid, first } };
}

// The ground of a tile as one mesh, its parts (one a square of 1 km) one after the other.
export function groundMesh(parts) {
  const vertices = parts.reduce((s, p) => s + p.position.length / 3, 0);
  const position = new Float32Array(3 * vertices), normal = new Float32Array(3 * vertices), colour = new Uint8Array(4 * vertices);
  const index = new Uint32Array(parts.reduce((s, p) => s + p.index.length, 0));
  let v = 0, t = 0;
  for (const p of parts) {
    position.set(p.position, 3 * v);
    normal.set(p.normal, 3 * v);
    colour.set(p.colour, 4 * v);
    for (let i = 0; i < p.index.length; i++) index[t + i] = p.index[i] + v;
    v += p.position.length / 3;
    t += p.index.length;
  }
  return { name: 'ground', position, normal, colour, index, extras: { layer: 'ground' } };
}

// The water's surface of a tile as one mesh (water.mjs), with each corner's flow and depth.
export function waterMesh(parts) {
  const { position, normal, colour, index } = groundMesh(parts);
  const water = new Float32Array(position.length);
  let v = 0;
  for (const p of parts) { water.set(p.water, v); v += p.water.length; }
  return { name: 'water', position, normal, colour, water, index, extras: { layer: 'water' } };
}

// A mesh's corners in the order its triangles first use them, its triangles (but for the
// buildings', which stay in order, each building's after the last) in the order the GPU's vertex
// cache takes them best: the same mesh, which the GPU draws faster and meshopt compresses better.
function reorder(m) {
  const index = Uint32Array.from(m.index);
  const [remap, vertices] = MeshoptEncoder.reorderMesh(index, m.name !== 'buildings', false);
  const out = { ...m, index };
  for (const [key, size] of [['position', 3], ['normal', 3], ['colour', 4], ['uv', 2], ['water', 3], ['window', 2], ['facade', 4], ['facade2', 4]]) {
    if (!m[key]) continue;
    const from = m[key], to = new from.constructor(size * vertices);
    for (let v = 0; v < remap.length; v++) {
      if (remap[v] !== 0xffffffff) for (let k = 0; k < size; k++) to[size * remap[v] + k] = from[size * v + k];
    }
    out[key] = to;
  }
  return out;
}

// A binary glTF of meshes ({name, position, normal?, colour, uv?, image?, quantize?, water?, index,
// extras}), a node and a primitive each; a mesh with an `image` (a WebP) has it as its material's colour
// texture. With `quantize` (KHR_mesh_quantization), the positions are 16-bit steps across the mesh's box,
// which its node scales back (a step under half a millimetre on a sculpture), the normals 8-bit and the
// uv 16-bit. Every buffer view but the images' is compressed without loss (KHR_meshopt_compression,
// vertex codec 1): some 44% of the bytes, decoded in the viewer's workers to exactly these values.
// MeshoptEncoder.ready has to have resolved.
export function glb(meshes) {
  const parts = [], accessors = [], bufferViews = [];
  let length = 0, full = 0;
  const add = (array, target, accessor, stride) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    const count = bytes.length / stride, mode = target === 34963 ? 'TRIANGLES' : 'ATTRIBUTES';
    const packed = MeshoptEncoder.encodeGltfBuffer(bytes, count, stride, mode, 1);
    bufferViews.push({ buffer: 1, byteOffset: full, byteLength: bytes.length, ...(mode === 'ATTRIBUTES' && { byteStride: stride }), target,
      extensions: { KHR_meshopt_compression: { buffer: 0, byteOffset: length, byteLength: packed.length, byteStride: stride, count, mode } } });
    parts.push([length, packed]);
    length += packed.length + (-packed.length & 3);
    full += bytes.length + (-bytes.length & 3);
    accessors.push({ bufferView: bufferViews.length - 1, ...accessor });
    return accessors.length - 1;
  };
  // the generator names the command that builds the tiles
  const json = { asset: { version: '2.0', generator: 'build/build.mjs' }, extensionsUsed: ['KHR_meshopt_compression'],
    extensionsRequired: ['KHR_meshopt_compression'], scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [] };
  let triangles = 0;
  for (const m of meshes.map(reorder)) {
    const vertices = m.position.length / 3, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.position.length; i++) {
      min[i % 3] = Math.min(min[i % 3], m.position[i]);
      max[i % 3] = Math.max(max[i % 3], m.position[i]);
    }
    const node = { name: m.name };
    const attributes = {};
    if (m.quantize) {
      for (const name of ['KHR_mesh_quantization']) if (!json.extensionsUsed.includes(name)) json.extensionsUsed.push(name), json.extensionsRequired.push(name);
      const step = Math.max(...max.map((x, k) => x - min[k]), 1e-6) / 32767;
      const position = new Int16Array(4 * vertices), normal = new Int8Array(4 * vertices), uv = new Uint16Array(2 * vertices);
      for (let v = 0; v < vertices; v++) {
        for (let k = 0; k < 3; k++) {
          position[4 * v + k] = Math.round((m.position[3 * v + k] - min[k]) / step);
          normal[4 * v + k] = Math.round(m.normal[3 * v + k] * 127);
        }
        for (let k = 0; k < 2; k++) uv[2 * v + k] = Math.round(Math.min(Math.max(m.uv[2 * v + k], 0), 1) * 65535);
      }
      const qmax = max.map((x, k) => Math.round((x - min[k]) / step));
      attributes.POSITION = add(position, 34962, { componentType: 5122, count: vertices, type: 'VEC3', min: [0, 0, 0], max: qmax }, 8);
      attributes.NORMAL = add(normal, 34962, { componentType: 5120, normalized: true, count: vertices, type: 'VEC3' }, 4);
      attributes.TEXCOORD_0 = add(uv, 34962, { componentType: 5123, normalized: true, count: vertices, type: 'VEC2' }, 4);
      Object.assign(node, { translation: min, scale: [step, step, step] });
    } else {
      attributes.POSITION = add(m.position, 34962, { componentType: 5126, count: vertices, type: 'VEC3', min, max }, 12);
      if (m.normal) attributes.NORMAL = add(m.normal, 34962, { componentType: 5126, count: vertices, type: 'VEC3' }, 12);
      if (m.uv) attributes.TEXCOORD_0 = add(m.uv, 34962, { componentType: 5126, count: vertices, type: 'VEC2' }, 8);
    }
    attributes.COLOR_0 = add(m.colour, 34962, { componentType: 5121, normalized: true, count: vertices, type: 'VEC4' }, 4);
    if (m.water) attributes._WATER = add(m.water, 34962, { componentType: 5126, count: vertices, type: 'VEC3' }, 12);
    if (m.window) {
      attributes._WINDOW = add(m.window, 34962, { componentType: 5126, count: vertices, type: 'VEC2' }, 8);
      attributes._FACADE = add(m.facade, 34962, { componentType: 5121, count: vertices, type: 'VEC4' }, 4);
      attributes._FACADE2 = add(m.facade2, 34962, { componentType: 5121, count: vertices, type: 'VEC4' }, 4);
    }
    const index = vertices < 65536 ? Uint16Array.from(m.index) : m.index;
    const indices = add(index, 34963, { componentType: vertices < 65536 ? 5123 : 5125, count: index.length, type: 'SCALAR' }, index.BYTES_PER_ELEMENT);
    const primitive = { attributes, indices };
    if (m.image) {
      // the WebP as it is, in the binary chunk, outside the compression's extension
      for (const name of ['EXT_texture_webp']) if (!json.extensionsUsed.includes(name)) json.extensionsUsed.push(name), json.extensionsRequired.push(name);
      bufferViews.push({ buffer: 0, byteOffset: length, byteLength: m.image.length });
      parts.push([length, m.image]);
      length += m.image.length + (-m.image.length & 3);
      (json.images ??= []).push({ bufferView: bufferViews.length - 1, mimeType: 'image/webp' });
      json.samplers ??= [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }];
      (json.textures ??= []).push({ sampler: 0, extensions: { EXT_texture_webp: { source: json.images.length - 1 } } });
      (json.materials ??= []).push({ pbrMetallicRoughness: { baseColorTexture: { index: json.textures.length - 1 }, metallicFactor: 0 } });
      primitive.material = json.materials.length - 1;
    }
    json.meshes.push({ name: m.name, primitives: [primitive], extras: m.extras });
    json.nodes.push({ mesh: json.meshes.length - 1, ...node });
    json.scenes[0].nodes.push(json.nodes.length - 1);
    triangles += m.index.length / 3;
  }
  // the second buffer is the fallback the extension asks for, with no data: the compressed views are
  // required
  json.buffers = [{ byteLength: length }, { byteLength: full, extensions: { KHR_meshopt_compression: { fallback: true } } }];
  json.bufferViews = bufferViews;
  json.accessors = accessors;
  const bin = new Uint8Array(length);
  for (const [at, bytes] of parts) bin.set(bytes, at);
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc(-text.length & 3, 0x20)]);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  header.writeUInt32LE(text.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return { data: Buffer.concat([header, text, binHeader, Buffer.from(bin)]), triangles };
}
