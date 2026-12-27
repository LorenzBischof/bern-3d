// The point of the scene that is drawn at a point of the picture, from the picture's depth, as Cesium
// and MapLibre find it. It takes in all that is drawn (trees and vehicles too) and reads one pixel;
// a ray through the millions of triangles of the tiles took a tenth of a second and more.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

export function createPick(renderer, camera, depthTexture) {
  const pixel = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const quad = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { depth: { value: depthTexture }, at: { value: new THREE.Vector2() } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    // the depth's 32-bit float as four bytes
    fragmentShader: `uniform highp sampler2D depth; uniform vec2 at;
      void main() {
        highp uint bits = floatBitsToUint(textureLod(depth, at, 0.0).r);
        gl_FragColor = vec4((uvec4(bits) >> uvec4(0u, 8u, 16u, 24u)) & 255u) / 255.0;
      }`,
    blending: THREE.NoBlending, depthTest: false, depthWrite: false, toneMapped: false,
  }));
  let asked = [];
  return {
    // `found` gets the point at `ndc` (-1 to 1, y up) some frames later, or null for the sky
    at(ndc, found) { asked.push({ ndc: ndc.clone(), found }); },
    get pending() { return asked.length > 0; },
    // after a frame is drawn with its depth resolved
    read() {
      const toScene = new THREE.Matrix4().multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      const now = asked;
      asked = [];
      for (const { ndc, found } of now) {
        if (renderer.getContext().isContextLost()) {   // three.js would never answer
          found(null);
          continue;
        }
        quad.material.uniforms.at.value.set((ndc.x + 1) / 2, (ndc.y + 1) / 2);
        renderer.setRenderTarget(pixel);
        quad.render(renderer);
        const bytes = new Uint8Array(4);
        renderer.readRenderTargetPixelsAsync(pixel, 0, 0, 1, 1, bytes).then(() => {
          const depth = new DataView(bytes.buffer).getFloat32(0, true);
          return depth < 1 ? new THREE.Vector3(ndc.x, ndc.y, 2 * depth - 1).applyMatrix4(toScene) : null;
        }).catch(() => null).then(found);
      }
    },
  };
}
