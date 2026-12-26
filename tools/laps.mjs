// Whether a page holds on to what it no longer needs: the camera goes round the same places three
// times, and what is held after each lap is counted. gpu-check.mjs runs it.
import { waitLoaded } from './readiness.mjs';

// In the page: from each of the views (eye, then the point looked at) to the next and back to the
// first, `steps` frames each.
const lap = async (views, steps) => {
  const { camera, controls, invalidate } = bern3d;
  for (let k = 0; k < views.length; k++) {
    const from = views[k], to = views[(k + 1) % views.length];
    for (let i = 1; i <= steps; i++) {
      const v = from.map((x, j) => x + (to[j] - x) * i / steps);
      camera.position.fromArray(v, 0);
      controls.target.fromArray(v, 3);
      controls.update();
      invalidate();
      await new Promise(requestAnimationFrame);
    }
  }
};
const held = `(({ renderer: { info }, city: { tiles } }) => ({ geometries: info.memory.geometries, textures: info.memory.textures,
  shaders: info.programs.length, tiles: tiles.lruCache.itemList.length }))(bern3d)`;

export async function laps(page, views, steps = 240) {
  const after = [];
  for (let n = 1; n <= 3; n++) {
    await page.evaluate(`(${lap})(${JSON.stringify(views)}, ${steps})`);
    if (!await waitLoaded(page, 300000, 4, 250)) throw new Error(`still loading after lap ${n}`);
    after.push(await page.evaluate(held));
  }
  return after;
}

// The first lap fills the caches; the second may still add to them. What leaks grows with each.
export const grows = ([first, second, third]) => second > first && third > second;
