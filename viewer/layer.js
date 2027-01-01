import * as THREE from 'three';
import { fetchAgain } from './fetch.js';

// compileAsync sees these meshes in the scene. A viewer that renders directly
// warms them on its first frame instead. Three selects programs by mesh type
// and the presence of normals and vertex alpha, not by the custom attributes. Zero vertices draw no pixels.
export function warmMaterials(group, materials, { instanced = false } = {}) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
  if (materials.some((m) => !m.flatShading)) geometry.setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
  if (materials.some((m) => m.vertexColors)) geometry.setAttribute('color', new THREE.Uint8BufferAttribute([], 4, true));
  if (materials.some((m) => m.map)) geometry.setAttribute('uv', new THREE.Float32BufferAttribute([], 2));
  const meshes = materials.map((material) => {
    const mesh = instanced ? new THREE.InstancedMesh(geometry, material, 1) : new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.onAfterRender = () => { mesh.visible = false; };
    group.add(mesh);
    return mesh;
  });
  // Detach between frames. Keep the materials and their compiled programs.
  return function retire() {
    if (!meshes.length || meshes.some((mesh) => mesh.visible)) return;
    for (const mesh of meshes) {
      mesh.removeFromParent();
      if (mesh.isInstancedMesh) mesh.dispose();
    }
    geometry.dispose();
    meshes.length = 0;
  };
}

// How many pixels a metre is large 1 m from the camera, in a picture `height` pixels high. What is left out or simplified
// from afar goes by this, where it is too small to see, so that zooming never shows a change: something `size` m large
// is a pixel at size * pixelsPerMetre() m.
export const pixelsPerMetre = (camera, height) => camera.projectionMatrix.elements[5] * height / 2;

// Distance (m) at which an object of cross-section `width` and span `length` (m) covers 1 px² of screen
// area: sqrt(width * length) * pixels. Keeps compact objects at size * pixels while preventing slender
// poles, masts and arms from staying drawn kilometres past where their thickness is sub-pixel.
export const cullDistance = (pixels, width, length = width) => Math.sqrt(width * length) * pixels;

// A noise from 0 to 1 in each pixel (Jimenez's interleaved gradient noise): what dissolves is left out
// where it is above the share that shows.
export const DITHER = /* glsl */`
  float cityDither() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); }`;

// In place of a picture that is missing for good: one pixel of its mean colour.
export function plainPicture(colour) {
  const plain = new OffscreenCanvas(1, 1).getContext('2d');
  plain.fillStyle = colour;
  plain.fillRect(0, 0, 1, 1);
  return plain.canvas;
}

// `priority` 'auto' is the tiles' own.
export async function loadBinary(url, priority = 'low') {
  const buffer = await fetchAgain(url, { priority }, (response) => (response.ok ? response.arrayBuffer() : response));
  if (buffer instanceof Response) throw new Error(`${url}: ${buffer.status}`);
  return buffer;
}

// A file gzipped by the build. A host that says so (Content-Encoding) has the browser unpack it.
export async function loadGzip(url, priority) {
  const buffer = await loadBinary(url, priority), start = new Uint8Array(buffer, 0, 2);
  if (start[0] !== 0x1f || start[1] !== 0x8b) return buffer;
  return new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// Something of a layer's that is loaded once it is needed, by `load`, and if that fails asked for again LOAD_AGAIN_MS later at the earliest.
const LOAD_AGAIN_MS = 60000;
export function onceNeeded(name, load, invalidate) {
  let asked = false, retryAt = 0, waiting = false, token = 0;
  return {
    // whether it is still to come; not while it is asked for again, without the view counting as loading
    get waiting() { return waiting; },
    need() {
      if (asked || performance.now() < retryAt) return;
      const run = ++token;
      asked = true;
      waiting = !retryAt;
      load().catch((e) => {
        if (run !== token) return;
        console.warn(`no ${name}: ${e.message}`);
        asked = false;
        retryAt = performance.now() + LOAD_AGAIN_MS;
      }).finally(() => {
        if (run !== token) return;
        waiting = false;
        invalidate?.();
      });
    },
    // it is gone: loaded again the next time it is needed
    forget() { token++; asked = false; waiting = false; retryAt = 0; },
  };
}

// Version 1 starts with four magic bytes, the version and a count or JSON length.
export function fileCount(buffer, magic, name, version = 1) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 12 || String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !== magic || view.getUint32(4, true) !== version)
    throw new Error(`${name}.bin: not a ${name} file of version ${version}`);
  return view.getUint32(8, true);
}

// models.bin starts directly with the JSON length.
export function jsonHeader(buffer, magic, name) {
  const offset = magic ? 12 : 4;
  const length = magic ? fileCount(buffer, magic, name) : new DataView(buffer).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, offset, length)));
  return { head, buffer, at: offset + length };
}
