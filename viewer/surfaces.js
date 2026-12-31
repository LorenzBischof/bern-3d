// The grain of the ground close by (grass, gravel, asphalt), for the ground's material (city.js), without a repeat
// that shows. It only shades the ground's own colour, by one small picture laid over the city's coordinates
// (source/surface_texture.py): fine grit, another part of it every few metres, and on grass a soft mottle, twice, at two
// sizes that don't fit into each other and turned against each other. What the ground is of comes with the tiles, in the
// colour's alpha.
import * as THREE from 'three';

export const RHYTHM = 237;   // the last of the crossings' alphas, as PAINT_ALPHA in build/ground.mjs
// By the alpha from FIRST on (GRAIN in build/ground.mjs): m the grit is across, how strong it is, and a lawn's and a meadow's mottle.
const FIRST = 241;
const GRAINS = [
  [2.4, 0.6, 0.45, 0],   // lawns
  [2.4, 0.6, 0, 0.6],    // meadows, rough grass and the woods' floor
  [2.5, 1, 0, 0],        // loose: gravel, earth, sand
  [1.5, 0.5, 0, 0],      // asphalt and concrete
];
const MOTTLE = [25.6, 34.7], TURNED = [20, -60], SECOND = 0.75;   // m across, degrees, and how strong the second is
const TAN = [1.35, 0.87, 1.35];   // where grass is lighter it is browner: measured in the aerial photo
// m a pixel covers as they fade: the grit where its largest shapes are two pixels, the mottle before the 2 km stand-ins,
// which don't know what the ground is of, take over (at 1.95 m on a sharp screen, build/land.mjs)
const GRIT_GONE = [0.12, 0.25], MOTTLE_GONE = [1, 1.9];
const REVEAL_MS = 400;
const f = (x) => x.toFixed(6);
const vec = (v) => `vec${v.length}(${v.map(f).join(', ')})`;
const turned = (deg, across) => {
  const a = deg * Math.PI / 180, c = Math.cos(a) / across, s = Math.sin(a) / across;
  return `mat2(${[c, s, -s, c].map(f).join(', ')})`;
};

export function createSurfaces({ after, invalidate }) {
  const uniforms = { cityGrain: { value: null }, cityGrainShare: { value: 0 } };   // 0: the plain colours
  let shown = true, since = null, loading = true;
  Promise.resolve(after).then(() => new THREE.TextureLoader().loadAsync(new URL('textures/surfaces.jpg', import.meta.url).href)).then((picture) => {
    picture.wrapS = picture.wrapT = THREE.RepeatWrapping;
    picture.anisotropy = 4;
    uniforms.cityGrain.value = picture;
    since = performance.now();
  }).catch(() => console.warn('no picture of the ground\'s grain: drawn in plain colours')).finally(() => {
    loading = false;
    invalidate();
  });
  const revealing = () => shown && since !== null && uniforms.cityGrainShare.value < 1;

  return {
    // GLSL for the ground's fragment shader: declarations, and what changes `cityCover` by `cityRhythm`, the alpha of 255
    declare(shader) {
      Object.assign(shader.uniforms, uniforms);
      return `uniform sampler2D cityGrain;
        uniform float cityGrainShare;
        const vec4 GRAINS[${GRAINS.length}] = vec4[](${GRAINS.map(vec).join(', ')});`;
    },
    colour: /* glsl */`
      vec3 worldX = dFdx(vCityWorld), worldY = dFdy(vCityWorld);
      if (cityGrainShare > 0.0 && cityRhythm > 0.5) {
        int kind = int(cityRhythm + 0.5) - ${FIRST};
        if (cityRhythm < 253.5 && (kind < 0 || kind >= ${GRAINS.length})) kind = ${GRAINS.length - 1};   // paint is on asphalt
        float pixel = min(length(worldX.xz), length(worldY.xz));
        if (kind < ${GRAINS.length} && pixel < ${f(MOTTLE_GONE[1])}) {
          vec4 grain = GRAINS[kind];
          vec2 at = vCityWorld.xz, dx = worldX.xz, dy = worldY.xz;
          vec3 shade = vec3(0.0);
          if (pixel < ${f(GRIT_GONE[1])}) {
            // which part of the picture: a number that changes by one every few metres
            float part = floor(2.0 * (sin(dot(at, vec2(0.31, 0.17))) + sin(dot(at, vec2(-0.13, 0.37))) + sin(dot(at, vec2(0.23, -0.29)) + 1.0)));
            float grit = textureGrad(cityGrain, at / grain.x + sin(part * vec2(3.0, 7.0)), dx / grain.x, dy / grain.x).g - 0.5;
            shade += grain.y * (1.0 - smoothstep(${GRIT_GONE.map(f).join(', ')}, pixel)) * grit;
          }
          if (grain.z + grain.w > 0.0) {
            const mat2 one = ${turned(TURNED[0], MOTTLE[0])}, two = ${turned(TURNED[1], MOTTLE[1])};
            vec2 mottle = textureGrad(cityGrain, one * at, one * dx, one * dy).rb - 0.5
              + ${f(SECOND)} * (textureGrad(cityGrain, two * at, two * dx, two * dy).rb - 0.5);
            shade += (1.0 - smoothstep(${MOTTLE_GONE.map(f).join(', ')}, pixel)) * dot(mottle, grain.zw) * ${vec(TAN)};
          }
          // not on walls and steep steps, along which it would be drawn out
          vec3 face = cross(worldX, worldY);
          cityCover *= 1.0 + cityGrainShare * smoothstep(0.3, 0.6, abs(face.y) / max(length(face), 1e-9)) * shade;
        }
      }`,
    // Before a frame: true while the grain comes up, so that frames keep coming.
    update() {
      const before = uniforms.cityGrainShare.value;
      uniforms.cityGrainShare.value = since === null || !shown ? 0 : Math.min(1, (performance.now() - since) / REVEAL_MS);
      return revealing() || uniforms.cityGrainShare.value !== before;
    },
    // the plain colours instead (false), for comparing pictures and frame times
    show(on) { shown = on; invalidate(); },
    get loading() { return loading || revealing(); },
  };
}
