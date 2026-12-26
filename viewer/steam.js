// The steam of a steam locomotive (transit.js), near the camera only: soft puffs facing the camera, in one
// draw. Nothing is kept from frame to frame: each puff's place follows from where the chimney was when it
// left it, so that the plume stays behind as the train goes on, and a clock held holds it too. A puff is a
// ball of noise lit as one by the sun and the sky, growing, rising ever more slowly, drifting and thinning
// out, as games draw smoke (sorted, without writing depth).
import * as THREE from 'three';
import { warmMaterials } from './layer.js';

const EVERY = 0.15, LIFE = 6.6;      // s from one puff to the next, and how long it is seen
const BETWEEN = 4, JET = 0.8;        // out of the chimney that many times as many, the ones between gone after JET s, for one jet
const COUNT = Math.ceil(LIFE / EVERY) + Math.ceil(JET / EVERY) * BETWEEN;
const NEAR = 85, FAR = 130;          // m from the camera: whole up to, and none beyond
const RISE = 2.6, SLOWING = 1.15, LIFT = 0.34;   // m/s out of the chimney, how fast that is lost (1/s), and what is left
const DRIFT = [0.42, 0.2];           // m/s the air carries it, east and north
const RUNNING = 1.2;                 // m/s from which it steams fully; standing only STANDING of that
const STANDING = 0.22;

const VERTEX_HEAD = /* glsl */`
  attribute vec4 puff;    // its middle, and its radius
  attribute vec3 state;   // its age from 0 to 1, a number of its own, how thick it is
  varying vec2 vAcross;
  varying vec3 vState;`;
const FRAGMENT_HEAD = /* glsl */`
  varying vec2 vAcross;
  varying vec3 vState;
  float steamHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float steamNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(steamHash(i), steamHash(i + vec2(1.0, 0.0)), f.x), mix(steamHash(i + vec2(0.0, 1.0)), steamHash(i + 1.0), f.x), f.y);
  }`;

export function createSteam({ group, shade, extend }) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const puff = new THREE.InstancedBufferAttribute(new Float32Array(4 * COUNT), 4).setUsage(THREE.DynamicDrawUsage);
  const state = new THREE.InstancedBufferAttribute(new Float32Array(3 * COUNT), 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('puff', puff);
  geometry.setAttribute('state', state);
  geometry.instanceCount = 0;
  const material = new THREE.MeshLambertMaterial({ color: '#f1f3f4', transparent: true, depthWrite: false });
  material.customProgramCacheKey = () => (extend ? 'steam-city' : 'steam');
  material.onBeforeCompile = (shader) => {
    shade(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>${VERTEX_HEAD}`)
      .replace('#include <begin_vertex>', `
        // the camera's right and up, here
        vec3 steamRight = vec3(modelViewMatrix[0][0], modelViewMatrix[1][0], modelViewMatrix[2][0]);
        vec3 steamUp = vec3(modelViewMatrix[0][1], modelViewMatrix[1][1], modelViewMatrix[2][1]);
        vec3 transformed = puff.xyz + (steamRight * position.x + steamUp * position.y) * puff.w;
        vAcross = position.xy;
        vState = state;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>${FRAGMENT_HEAD}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        // three octaves of noise, turned a little as it ages, eat into the ball from its edge
        float turn = vState.y * 6.28 + vState.x * (vState.y - 0.5) * 2.0;
        vec2 on = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * vAcross + vState.y * 37.0;
        float billow = 0.55 * steamNoise(on * 1.7 + vState.x) + 0.3 * steamNoise(on * 3.9 - vState.x * 2.0) + 0.15 * steamNoise(on * 8.3);
        float edge = length(vAcross) + (billow - 0.5) * 1.15;
        float thick = smoothstep(0.88, 0.28, edge) * smoothstep(1.0, 0.8, length(vAcross));
        diffuseColor.a = thick * vState.z;
        if (diffuseColor.a < 0.004) discard;`)
      // lit as a ball with the noise's dents
      .replace('#include <normal_fragment_begin>', `
        float faceDirection = 1.0;
        vec2 bulge = vAcross * 0.85 + (billow - 0.5) * 0.9;
        vec3 normal = normalize(vec3(bulge, sqrt(max(1.0 - dot(bulge, bulge), 0.12))));
        vec3 nonPerturbedNormal = normal;`);
    extend?.(shader, 'transit');
  };
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'transit: steam';
  mesh.userData.outside = true;
  mesh.frustumCulled = false;   // only made when its train is in view
  mesh.renderOrder = 2;
  mesh.visible = false;
  group.add(mesh);
  const retire = warmMaterials(group, [material]);

  const at = new THREE.Vector3(), puffs = Array.from({ length: COUNT }, () => ({ far: 0, v: new Float32Array(7) }));
  const own = (k) => { const x = Math.sin(k * 12.9898) * 43758.5453; return x - Math.floor(x); };
  return {
    // Before a frame: `chimney(s, out)` puts the chimney's top at s s into its trip into `out` and says
    // whether it is in the open; `speed(s)` in m/s; `now` in s; `camera` in the group's frame. Null: none.
    update(train, camera) {
      retire();
      const away = train ? camera.distanceTo(train.middle) : Infinity;
      mesh.visible = away < FAR;
      if (!mesh.visible) return;
      const share = 1 - THREE.MathUtils.smoothstep(away, NEAR, FAR);
      const step = EVERY / BETWEEN, newest = Math.floor(train.now / step), oldest = newest - LIFE / step;
      let n = 0;
      for (let k = newest; k > oldest && n < COUNT; k--) {
        const born = k * step, age = train.now - born, t = age / LIFE, between = k % BETWEEN !== 0;
        if (between && age >= JET) { k -= k % BETWEEN - 1; continue; }   // on to the next that lasts
        if (t >= 1 || !train.chimney(born, at)) continue;
        const r1 = own(k), r2 = own(k + 0.37), going = Math.min(1, Math.max(train.speed(born) / RUNNING, 0));
        const force = STANDING + (1 - STANDING) * going;
        const p = puffs[n++], sway = age * 0.16;
        const x = at.x + (DRIFT[0] + (r1 - 0.5) * 0.3) * age + sway * Math.sin(age * 1.7 + r1 * 9);
        const y = at.y + (DRIFT[1] + (r2 - 0.5) * 0.3) * age + sway * Math.cos(age * 1.3 + r2 * 9);
        const z = at.z + force * RISE * (0.8 + 0.4 * r2) * (1 - Math.exp(-SLOWING * age)) / SLOWING + LIFT * age;
        const thick = share * (0.35 + 0.65 * force) * (0.75 + 0.25 * r1) * Math.min(age / 0.12, 1) * (1 - t) ** 1.25 * 0.97 * (between ? 1 - age / JET : 1);
        p.v.set([x, y, z, 0.08 + (0.45 + 0.55 * force) * 0.46 * age ** 0.8, t, r1, thick]);
        p.far = (x - camera.x) ** 2 + (y - camera.y) ** 2 + (z - camera.z) ** 2;
      }
      puffs.slice(0, n).sort((a, b) => b.far - a.far).forEach(({ v }, i) => {
        puff.array.set(v.subarray(0, 4), 4 * i);
        state.array.set(v.subarray(4), 3 * i);
      });
      geometry.instanceCount = n;
      puff.needsUpdate = state.needsUpdate = true;
    },
  };
}
