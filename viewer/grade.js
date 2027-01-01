// Subtle photographic look inside three.js's AgX tone mapping: gentle midtone S-curve (which adds
// sunlit/shaded separation without crushing dusk skies or night shadows) and modest saturation recovery
// for AgX's neutral base. Zero extra passes, and still.js vehicles receive the same curve.
import * as THREE from 'three';

const place = 'color = AgXOutsetMatrix * color;', chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
if (!chunk.includes(place)) throw new Error("three.js's AgX has changed: no place for the grade (viewer/grade.js)");
THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(place, `
  vec3 graded = clamp( color, 0.0, 1.0 );
  // Deepen midtones & keep overcast skies/rain mist grounded without lifting highlights or crushing dusk/night darks
  color = mix( graded, pow( max( graded, 1e-5 ), vec3( 1.15 ) ), smoothstep( 0.08, 0.35, graded ) );
  color = mix( vec3( dot( color, vec3( 0.2126, 0.7152, 0.0722 ) ) ), color, 1.14 );
  ${place}`);
