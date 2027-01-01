// The power lines with their towers and poles, the masts of radio antennas and floodlights, and the railways' signals and
// buffer stops (source/masts.py makes masts.bin and says its format): all of them bars, straight and round, from a tower's leg to a stretch of a wire.
//
// A wire is 3 cm thick and a tower's braces 8 cm, far less than a pixel from most views, where solid ones would break
// into dots. So each bar is a strip turned to the camera and shaded as round, widened to at least BAR_PX pixels and
// blended over what lies behind by its real share of that width, as the rails are (rails.js). Farther off it fades
// out, and is left out from where it has (GONE): the bars of a chunk come thickest first, so that is a shorter count.
// What is as wide as it is, near by, is drawn first and solid, and what is widened after it, without hiding what is behind it:
// in one go a faint brace would cut a gap into the leg behind.
import * as THREE from 'three';
import { warmMaterials, loadGzip, jsonHeader, pixelsPerMetre } from './layer.js';
import { slice } from './slice.js';

const CHUNK = 4000;       // m
const BAR_PX = 1.2;
// Bars narrower than a pixel are drawn stronger than their real share, or they would be lost at once; from FAINT times
// widened that is taken back, until at GONE times nothing is left.
const FAINT = 4, GONE = 35;
// The sky is several times as bright as what is white in the picture: with a bar's share of it blended as it is, a pixel
// stays blue sky until the bar covers nearly all of it. So against the sky the rest that shines through is taken to this power.
const SKY = 2.2;

/** How many bars of a chunk to draw, whose `widths` (m) go down, where a pixel is `pixel` m large: all that aren't gone, or only
 * those that can be `solid`. */
export function drawn(widths, pixel, solid = false) {
  const least = BAR_PX * pixel / (solid ? 1 : GONE);
  let from = 0, to = widths.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if (widths[middle] > least) from = middle + 1; else to = middle;
  }
  return from;
}

function material({ shade, extend }, viewport, eye, solid) {
  const m = new THREE.MeshLambertMaterial({ transparent: !solid, depthWrite: solid, side: THREE.DoubleSide });
  m.forceSinglePass = true;
  m.customProgramCacheKey = () => (solid ? 'masts-solid' : 'masts-thin');
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { barViewport: viewport, barEye: eye });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 barFrom, barTo, barColour;
        attribute float barWidth;
        uniform float barViewport;
        uniform vec3 barEye;
        varying vec3 vBarSide, vBarFront, vBarColour;
        varying float vBarAcross, vBarShare, vBarWiden;`)
      .replace('#include <beginnormal_vertex>', `
        vec3 barAt = mix(barFrom, barTo, position.y), barWay = normalize(barTo - barFrom), barSight = barEye - barAt;
        vec3 barSide = cross(barWay, barSight);
        // looked at along it, any side will do
        barSide = dot(barSide, barSide) > 1e-6 ? normalize(barSide) : normalize(cross(barWay, vec3(0.31, 0.95, 0.05)));
        vec3 objectNormal = cross(barSide, barWay);`)
      .replace('#include <begin_vertex>', `
        float barPixel = 2.0 * max(-(modelViewMatrix * vec4(barAt, 1.0)).z, 1e-3) / (projectionMatrix[1][1] * barViewport);
        float barWiden = max(1.0, ${BAR_PX.toFixed(2)} * barPixel / barWidth);
        vec3 transformed = barAt + barSide * position.x * 0.5 * barWidth * barWiden;
        float barGain = mix(sqrt(barWiden), 1.0, smoothstep(${Math.log2(FAINT).toFixed(3)}, ${Math.log2(GONE).toFixed(3)}, log2(barWiden)));
        vBarShare = barGain / barWiden * (1.0 - smoothstep(${(GONE / 2).toFixed(1)}, ${GONE.toFixed(1)}, barWiden));
        // up from the eye, over the hills, there is the sky behind it
        float barSky = smoothstep(0.02, 0.08, -barSight.z / length(barSight));
        vBarShare = 1.0 - pow(1.0 - vBarShare, mix(1.0, ${SKY.toFixed(1)}, barSky));
        vBarWiden = barWiden;
        vBarSide = normalMatrix * barSide;
        vBarFront = normalMatrix * objectNormal;
        // what is thinner than a pixel shows all its sides at once
        vBarAcross = position.x / barWiden;
        vBarColour = barColour;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vBarSide, vBarFront, vBarColour;
        varying float vBarAcross, vBarShare, vBarWiden;`)
      .replace('#include <color_fragment>', `if (vBarWiden ${solid ? '>' : '<='} 1.0) discard;
        diffuseColor = vec4(sRGBTransferEOTF(vec4(vBarColour, 1.0)).rgb, ${solid ? '1.0' : 'vBarShare'});`)
      .replace('#include <normal_fragment_maps>', `
        float barX = clamp(vBarAcross, -1.0, 1.0);
        normal = normalize(normalize(vBarSide) * barX + normalize(vBarFront) * sqrt(1.0 - barX * barX));`);
    shade(shader);
    extend?.(shader, 'masts');
  };
  return m;
}

/** The bars of a file: the head's origin, and for each bar its ends (m from there), its width (m) and its colour (0 to 1). */
export function parse(buffer) {
  const { head, at } = jsonHeader(buffer, 'CMST', 'masts');
  const n = head.bars, from = new Int32Array(buffer, at, 3 * n), way = new Int16Array(buffer, at + 12 * n, 3 * n);
  const width = new Uint16Array(buffer, at + 18 * n, n), colour = new Uint8Array(buffer, at + 20 * n, n);
  return { head, n, from, way, width, colour };
}

// `after`, if given, is waited for before the masts are downloaded.
export function createMasts({ url, frame, query = '', shade, extend, invalidate, after }) {
  const group = new THREE.Group();
  group.name = 'masts';
  group.matrixAutoUpdate = false;
  const viewport = { value: 1000 }, eye = { value: new THREE.Vector3() }, inverse = new THREE.Matrix4();
  const [solid, thin] = [true, false].map((is) => material({ shade, extend }, viewport, eye, is));
  const retire = warmMaterials(group, [solid, thin]);
  const chunks = [];
  let dirty = true;
  const loaded = Promise.resolve(after).then(() => loadGzip(url + query, 'low')).then(async (buffer) => {
    const { head, n, from, way, width, colour } = parse(buffer), byChunk = new Map();
    for (let i = 0; i < n; i++) {
      const key = `${Math.floor(from[3 * i] / 100 / CHUNK)},${Math.floor(from[3 * i + 1] / 100 / CHUNK)}`;
      if (!byChunk.has(key)) byChunk.set(key, []);
      byChunk.get(key).push(i);
    }
    const corners = new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0]), 3);
    const unused = new THREE.BufferAttribute(new Float32Array(12), 3);
    const index = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 3]), 1);
    const meshes = [];
    for (const [key, list] of byChunk) {
      await slice();
      list.sort((a, b) => width[b] - width[a]);
      const ends = [new Float32Array(3 * list.length), new Float32Array(3 * list.length)];
      const widths = new Float32Array(list.length), colours = new Uint8Array(3 * list.length), box = new THREE.Box3(), p = new THREE.Vector3();
      list.forEach((i, k) => {
        for (let c = 0; c < 3; c++) {
          ends[0][3 * k + c] = from[3 * i + c] / 100;
          ends[1][3 * k + c] = (from[3 * i + c] + way[3 * i + c]) / 100;
        }
        for (const end of ends) box.expandByPoint(p.fromArray(end, 3 * k));
        widths[k] = width[i] / 1000;
        colours.set(head.colours[colour[i]], 3 * k);
      });
      const attributes = {
        position: corners,
        normal: unused,   // the shader has its own, but three.js compiles another program without
        barFrom: new THREE.InstancedBufferAttribute(ends[0], 3),
        barTo: new THREE.InstancedBufferAttribute(ends[1], 3),
        barWidth: new THREE.InstancedBufferAttribute(widths, 1),
        barColour: new THREE.InstancedBufferAttribute(colours, 3, true),
      };
      const boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      // the same buffers for both, each with a count of its own
      const own = [solid, thin].map((bars) => {
        const shared = Object.assign(new THREE.InstancedBufferGeometry(), { index, attributes, boundingBox: box, boundingSphere });
        const mesh = new THREE.Mesh(shared, bars);
        mesh.name = `masts: ${bars === solid ? 'solid' : 'thin'} ${key}`;
        mesh.userData.outside = true;
        return mesh;
      });
      own[1].renderOrder = 0.9;   // after the trees and the water, which are to be seen through it
      meshes.push(...own);
      chunks.push({ own, widths, box });
    }
    group.matrix.copy(frame).multiply(new THREE.Matrix4().makeTranslation(...head.origin, 0));
    inverse.copy(group.matrix).invert();
    group.add(...meshes);
    group.updateMatrixWorld(true);
    dirty = true;
    invalidate?.();
  });

  return {
    group,
    loaded,
    // before each frame, with the camera's matrices up to date
    update(camera, height, moved = true) {
      retire();
      if (!chunks.length || (!moved && !dirty)) return;
      dirty = false;
      viewport.value = height;
      eye.value.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inverse);
      const pixels = pixelsPerMetre(camera, height);
      // the depth, which the shader goes by, is less than the distance: in the picture's corners by this
      const [across, , , , , up] = camera.projectionMatrix.elements, corner = 1 / Math.hypot(1, 1 / across, 1 / up);
      for (const { own, widths, box } of chunks) {
        const pixel = box.distanceToPoint(eye.value) * corner / pixels;
        own.forEach((mesh, k) => {
          const count = drawn(widths, pixel, k === 0);
          mesh.visible = count > 0;
          mesh.geometry.instanceCount = count;
        });
      }
    },
  };
}
