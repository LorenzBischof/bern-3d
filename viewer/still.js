// The city as a finished picture, and what moves on a layer of its own over it. With the view still only the vehicles
// move, a few small things, but the whole city was drawn again for each step they took. So it is drawn once
// without them, and then each frame has that picture, its depth, and the vehicles alone, which the depth
// hides behind what stands in front of them. They have the canvas's antialiasing.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const LAYER = 1;   // three.js's layer of the lights and the vehicles, for drawing them without the rest

// `picture` is the target the city is drawn into, with a depth texture; `group` what moves; `light` what lights it.
export function createStill({ renderer, scene, camera, picture, group, light }) {
  light.layers.enable(LAYER);
  const depth = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { tDepth: { value: picture.depthTexture } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      uniform sampler2D tDepth;
      void main() { gl_FragDepth = texelFetch(tDepth, ivec2(gl_FragCoord.xy), 0).r; }`,
    colorWrite: false, depthFunc: THREE.AlwaysDepth, toneMapped: false,
  }));
  let ready = false;
  return {
    // Whether its shaders are compiled: nothing is to be drawn before.
    get ready() { return ready; },
    // The vehicles' shader for the screen, where the driver can compile it alongside, once they are loaded.
    async compile() {
      group.traverse((o) => o.layers.enable(LAYER));
      const target = renderer.getRenderTarget();
      renderer.setRenderTarget(null);
      const done = renderer.compileAsync(group, camera, scene);
      renderer.setRenderTarget(target);
      await done;
      ready = true;
    },
    // The city without what moves, into the picture.
    take() {
      const shown = group.visible;
      group.visible = false;
      picture.resolveDepthBuffer = true;
      renderer.setRenderTarget(picture);
      renderer.render(scene, camera);
      group.visible = shown;
    },
    // What moves, over that picture on the screen.
    over() {
      const { background, matrixWorldAutoUpdate } = scene, { mask } = camera.layers, { autoClear } = renderer;
      renderer.setRenderTarget(null);
      renderer.autoClear = false;
      depth.render(renderer);
      scene.background = null;
      scene.matrixWorldAutoUpdate = false;
      camera.layers.set(LAYER);
      renderer.render(scene, camera);
      camera.layers.mask = mask;
      Object.assign(scene, { background, matrixWorldAutoUpdate });
      renderer.autoClear = autoClear;
    },
  };
}
