const GIVE_UP = 2;   // tries in a row after which what still fails no longer counts as loading

export function retryFailedTiles(tiles, invalidate) {
  // What still fails after the HTTP retries (fetch.js; the network gone, a tile that really isn't there, as when the site was
  // deployed again since the tileset came) is tried again after a few seconds, twice as long each
  // time up to two minutes. resetFailedTiles() of 3DTilesRendererJS 0.5.4 leaves a failed tile in
  // its cache, where it is never asked for again: taken out of the cache, it is unloaded and asked
  // for at the next update.
  let retrying = null, retryIn = 5000, tries = 0;
  tiles.addEventListener('load-error', () => {
    if (retrying) return;
    retrying = setTimeout(() => {
      retrying = null;
      tries++;
      if (tiles.rootLoadingState === -1) tiles.rootLoadingState = 0;
      // (tiles not yet looked into have no internal yet, and none of them failed)
      tiles.traverse((tile) => {
        if (tile.internal?.loadingState !== -1) return;
        tiles.lruCache.remove(tile);
      }, null, false);
      // not counted down in there: a failed tile the cache has dropped by itself is no longer found
      tiles.stats.failed = 0;
      invalidate();
    }, retryIn);
    retryIn = Math.min(2 * retryIn, 120000);
  });
  tiles.addEventListener('tiles-load-end', () => { if (!tiles.stats.failed) { retryIn = 5000; tries = 0; } });
  return {
    // whether tiles failed that may yet come soon
    get pending() { return tiles.stats.failed > 0 && tries < GIVE_UP; },
  };
}
