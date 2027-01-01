// More contrast and colour than AgX gives, which is made to be graded after. It goes where AgX leaves room for a look, so that it costs no
// pass of its own and the vehicles drawn over a still city (still.js) have it too. Only main.js imports this, as it changes three.js's AgX
// for the whole page: a page with the city in a scene of its own may not want that.
import * as THREE from 'three';

const place = 'color = AgXOutsetMatrix * color;', chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
if (!chunk.includes(place)) throw new Error("three.js's AgX has changed: no place for the grade (viewer/grade.js)");
THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(place, `
  color = pow( 0.97 * max( color, 0.0 ), vec3( 1.22 ) );   // AgX's curve is a little below 0 in the dark
  color = mix( vec3( dot( color, vec3( 0.2126, 0.7152, 0.0722 ) ) ), color, 1.28 );
  ${place}`);
