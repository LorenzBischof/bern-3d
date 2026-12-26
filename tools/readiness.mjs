import { unlessLost } from './chrome.mjs';

// How far a page with the city has come: this page, or one that places the city in a scene of its
// own (docs/embedding.md) and gives the tools the same window.bern3d, { city, loading }.
// Also run in the page itself (startup.mjs). A visible tile is a preview; weather and animation can
// keep drawing long after loading ends.
export function readiness({ bern3d }) {
  const city = bern3d?.city;
  return {
    city: !!city,
    tileset: !!city?.tiles.root,
    preview: !!city?.tiles.visibleTiles.size,
    loaded: !!city?.tiles.root && !bern3d.loading,
    vehicles: !bern3d?.transit?.loading,
  };
}

export const state = '(' + readiness + ')(window)';

const NO_CITY = 60000;   // ms after which a page that has logged errors and has no city won't get one

// Waits until every tile of the view and the vehicles have been in for `checks` samples, `interval`
// ms apart: whether they are within `timeout` ms. Throws when there is no city to wait for, with
// what the page logged. `page` is chrome.mjs's.
export async function waitLoaded({ evaluate, errors }, timeout, checks = 5, interval = 1000) {
  const start = Date.now(), left = () => start + timeout - Date.now();
  let quiet = 0, city = false;
  while (left() > 0) {
    await new Promise(resolve => setTimeout(resolve, interval));
    const sample = await evaluate(state, Math.max(1, left())).catch(unlessLost(null));
    city ||= !!sample?.city;
    if (!city && errors.length && Date.now() - start > NO_CITY) break;
    quiet = sample?.loaded && sample.vehicles ? quiet + 1 : 0;
    if (quiet >= checks) return true;
  }
  if (city) return false;
  throw new Error(`No city after ${Math.round((Date.now() - start) / 1000)} s${errors.length ? `, the first error: ${errors[0]}` : ''}`);
}
