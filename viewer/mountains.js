import * as THREE from 'three';

// The hills and mountains on the horizon (atmosphere.js draws and hazes with them), from the panorama mountain-relief.png
// (source/mountain_relief.py): for each direction and elevation the slope (east and north in red and
// green), rock or snow (blue) and how much of it is land (alpha). Drawn by direction alone. The
// uniforms: mountainRelief (the panorama), mountainsVisible, sunDir (to the sun, in the scene),
// horizonColor (the sky at the horizon, which they fade into), nightAmount 0..1, and hillEast and
// hillNorth, east and north as (x, z) in the scene.

const LOW = -0.065, HIGH = 0.16; // radians, as in source/mountain_relief.py

// Use the same relief in the backdrop and where the terrain fades into the sky.
export const mountainShader = /* glsl */`
  uniform sampler2D mountainRelief;
  uniform bool mountainsVisible;
  uniform vec3 sunDir, horizonColor;
  uniform float nightAmount;
  uniform vec2 hillEast, hillNorth;
  vec4 mountainColour(vec3 d) {
    if (!mountainsVisible || d.y < ${Math.sin(LOW).toFixed(6)} || d.y > ${Math.sin(HIGH).toFixed(6)}) return vec4(0.0);
    float elevation = asin(d.y);
    float bearing = atan(dot(d.xz, hillEast), dot(d.xz, hillNorth));
    vec4 slope = texture2D(mountainRelief, vec2(bearing / 6.2831853, (${HIGH} - elevation) / ${HIGH - LOW}));
    vec2 en = slope.rg * 2.0 - 1.0;
    vec2 xz = hillEast * en.x + hillNorth * en.y;
    vec3 normal = vec3(xz.x, sqrt(max(0.0, 1.0 - dot(en, en))), xz.y);
    float sunlit = max(dot(normal, sunDir), 0.0) * (1.0 - nightAmount);
    vec3 surface = horizonColor * mix(vec3(0.43, 0.53, 0.65), vec3(1.23, 1.24, 1.25), slope.b);
    vec3 colour = mix(horizonColor, surface * (0.63 + 0.55 * sunlit), slope.a);
    float foot = smoothstep(${LOW}, 0.0, elevation);
    return vec4(colour, foot * smoothstep(0.0, 0.42, slope.a));
  }
`;

// Draw the relief at screen resolution, as a narrow belt that passes depth testing only behind
// the scene.
export function makeMountainBackdrop(uniforms) {
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */`
      varying vec3 direction;
      void main() {
        direction = position;
        vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position = clip.xyww;
      }`,
    fragmentShader: /* glsl */`
      varying vec3 direction;
      ${mountainShader}
      void main() {
        gl_FragColor = mountainColour(normalize(direction));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, transparent: true, depthWrite: false,
  });
  const geometry = new THREE.SphereGeometry(1, 96, 2, 0, Math.PI * 2, Math.PI / 2 - HIGH, HIGH - LOW);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'far mountain backdrop';
  mesh.frustumCulled = false;
  mesh.renderOrder = -100;
  mesh.raycast = () => {};
  return mesh;
}
