// The height of the ground at a place, or of the bridge's deck over it, from the tiles drawn: their corners are only on
// the GPU, so one pixel of them is drawn from straight above and read back. It needs no view of the place, as pick.js
// does, nor does it stop at the roofs and trees in front of it.
import * as THREE from 'three';

const HIGH = 10000, WIDE = 0.1;   // m: the camera's height, and the pixel's side

export function createHeights(renderer, city) {
  const camera = new THREE.OrthographicCamera(-WIDE / 2, WIDE / 2, WIDE / 2, -WIDE / 2, 1, 2 * HIGH);
  camera.rotation.x = -Math.PI / 2;
  const pixel = new THREE.WebGLRenderTarget(1, 1), scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  const material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, blending: THREE.NoBlending, toneMapped: false,
    vertexShader: `varying highp float height;
      void main() {
        vec4 at = modelMatrix * vec4(position, 1.0);
        height = at.y + ${HIGH}.0;   // never 0, which is the empty pixel
        gl_Position = projectionMatrix * viewMatrix * at;
      }`,
    // the 32-bit float as four bytes, as in pick.js
    fragmentShader: `varying highp float height;
      void main() {
        highp uint bits = floatBitsToUint(height);
        gl_FragColor = vec4((uvec4(bits) >> uvec4(0u, 8u, 16u, 24u)) & 255u) / 255.0;
      }`,
  });
  const box = new THREE.Box3(), clear = new THREE.Color();
  function add({ geometry, matrixWorld }, start = 0, count = Infinity) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.matrixWorld = matrixWorld;
    mesh.matrixWorldAutoUpdate = mesh.frustumCulled = false;
    mesh.onBeforeRender = () => geometry.setDrawRange(start, count);
    mesh.onAfterRender = () => geometry.setDrawRange(0, Infinity);
    scene.add(mesh);
  }
  // `found` gets the height at x, z in the scene some frames later, or null where no tile is drawn
  return (x, z, found) => {
    city.tiles.group.traverseVisible((o) => {
      const { layer, egid, first } = o.userData;
      if (!o.isMesh || (layer !== 'ground' && layer !== 'buildings')) return;
      const { min, max } = box.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
      if (x < min.x || x > max.x || z < min.z || z > max.z) return;
      if (layer === 'ground') { add(o); return; }
      // what a bridge has over its deck is among the buildings, without a building's number, as are low things such as benches
      for (let b = 0; b < egid.length; b++) {
        if (egid[b]) continue;
        const start = b;
        while (b + 1 < egid.length && !egid[b + 1]) b++;
        add(o, 3 * first[start], b + 1 < egid.length ? 3 * (first[b + 1] - first[start]) : Infinity);
      }
    });
    // without its context three.js would never answer
    if (!scene.children.length || renderer.getContext().isContextLost()) { scene.clear(); found(null); return; }
    camera.position.set(x, HIGH, z);
    camera.updateMatrixWorld();
    const target = renderer.getRenderTarget(), alpha = renderer.getClearAlpha();
    renderer.getClearColor(clear);
    renderer.setClearColor(0, 0);
    renderer.setRenderTarget(pixel);
    renderer.render(scene, camera);
    renderer.setRenderTarget(target);
    renderer.setClearColor(clear, alpha);
    scene.clear();
    const bytes = new Uint8Array(4);
    renderer.readRenderTargetPixelsAsync(pixel, 0, 0, 1, 1, bytes)
      .then(() => {
        const height = new DataView(bytes.buffer).getFloat32(0, true);
        return height ? height - HIGH : null;
      }).catch(() => null).then(found);
  };
}
