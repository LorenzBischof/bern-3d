// A file of trees (build/trees.mjs) unpacked for trees.js, in a worker of its own: some 3 s of
// work on a slow phone for all of them, which would freeze the page while the city loads. Plain arrays in, plain
// arrays out.
//
// In: { buffer, squares, count, first (the number of its first tree in the city), frame (the 16 elements of
// the matrix, column by column), kinds: [{ centre, radius, halfExt, leafMinY, modelRadius }], cell, thinWidest, packed: the `steps` a metre }.
// Out, the trees in the order of their rank: each one's foot, size, worldCentre, boundRadius, outerRadius, crownBaseY,
// kindOf and packed (the crown's scale and height in steps of 1/`steps` m, the turn and the rank as shares of 65535);
// the box round them ({ min, max }); and the grid of cells near the camera looks in, with the trees numbered as in the city
// ({ min, w, h, start, ids, radius, tallest, maxHeight, maxTopY }).
export function unpack({ buffer, squares, count, first, frame: e, kinds, cell, thinWidest, packed: steps, bands = 16, tierHeights = [20, Infinity] }) {
  const u16 = new Uint16Array(buffer, 0, 6 * count), u8 = new Uint8Array(buffer, 0, 12 * count);
  const foot = new Float32Array(3 * count), size = new Float32Array(3 * count), worldCentre = new Float32Array(3 * count);
  const boundRadius = new Float32Array(count), outerRadius = new Float32Array(count), crownBaseY = new Float32Array(count);
  const kindOf = new Uint8Array(count);
  const packed = new Uint16Array(4 * count);
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, maxHeight = 0, maxTopY = -Infinity;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  // Partition trees by height tier (so short/medium trees drop to the lean 1-view far shader
  // without a single tall tree holding the whole 2 km file on the 3-view shader), then by
  // quadratic rank band (for high-altitude thinning) and species kind (for GPU L1 coherence).
  const squareOf = new Uint8Array(count), rankOf = new Float32Array(count), tierOf = new Uint8Array(count);
  const numTiers = tierHeights.length, numKinds = kinds.length, perTier = bands * numKinds, buckets = numTiers * perTier;
  const bandOf = (rk) => Math.min(bands - 1, Math.floor(Math.sqrt(rk) * bands));
  const counts = new Uint32Array(buckets + 1);
  let read = 0;
  squares.forEach(([, , , n], q) => {
    for (let s = 0; s < n; s++, read++) {
      const rk = s / n, h = u16[6 * read + 3] / 100;
      let tr = numTiers - 1;
      for (let ti = 0; ti < numTiers - 1; ti++) if (h <= tierHeights[ti]) { tr = ti; break; }
      squareOf[read] = q;
      rankOf[read] = rk;
      tierOf[read] = tr;
      counts[tr * perTier + bandOf(rk) * numKinds + u8[12 * read + 9] + 1]++;
    }
  });
  for (let b = 0; b < buckets; b++) counts[b + 1] += counts[b];
  const tiers = [];
  for (let ti = 0; ti < numTiers; ti++) {
    const start = counts[ti * perTier], end = counts[(ti + 1) * perTier];
    const bandEnd = new Uint32Array(bands);
    for (let b = 0; b < bands; b++) bandEnd[b] = counts[ti * perTier + (b + 1) * numKinds] - start;
    tiers.push({ start, n: end - start, maxHeight: 0, bandEnd, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
  }
  const pos = counts.slice(0, buckets), order = new Uint32Array(count);
  for (let t = 0; t < count; t++) {
    order[pos[tierOf[t] * perTier + bandOf(rankOf[t]) * numKinds + u8[12 * t + 9]]++] = t;
  }
  const rank = Float32Array.from(order, (t) => rankOf[t]);
  for (let i = 0; i < count; i++) {
    const t = order[i], [se, sn, base] = squares[squareOf[t]];
    // the frame is a turn and a shift, so the model's up stays up; in double precision before
    // the scene's float32 (as THREE.Vector3.applyMatrix4)
    const ex = se * 1000 + u16[6 * t] / 10, ey = sn * 1000 + u16[6 * t + 1] / 10, ez = base + u16[6 * t + 2] / 100;
    const w = 1 / (e[3] * ex + e[7] * ey + e[11] * ez + e[15]);
    const px = (e[0] * ex + e[4] * ey + e[8] * ez + e[12]) * w;
    const py = (e[1] * ex + e[5] * ey + e[9] * ez + e[13]) * w;
    const pz = (e[2] * ex + e[6] * ey + e[10] * ez + e[14]) * w;
    foot[3 * i] = px; foot[3 * i + 1] = py; foot[3 * i + 2] = pz;
    if (px < x0) x0 = px; if (px > x1) x1 = px;
    if (pz < z0) z0 = pz; if (pz > z1) z1 = pz;
    const h = u16[6 * t + 3] / 100, r = u8[12 * t + 8] / 10;
    const k = u8[12 * t + 9], v = u8[12 * t + 10];
    const kind = kinds[k];
    // the crown as wide as measured (build.mjs caps crowns near houses so we allow slim trees down to 0.25*h)
    const across = Math.min(Math.max(r / kind.modelRadius, 0.25 * h), 1.4 * h);
    const turn = (v * 2.399963) % (2 * Math.PI);
    size[3 * i] = across; size[3 * i + 1] = h; size[3 * i + 2] = turn;
    kindOf[i] = k;
    // exact world-space bounding sphere centre and radius (matches shader's treeTurn)
    const co = Math.cos(turn), si = Math.sin(turn);
    const cx = kind.centre[0] * across, cy = kind.centre[1] * h, cz = kind.centre[2] * across;
    worldCentre[3 * i] = px + co * cx + si * cz;
    worldCentre[3 * i + 1] = py + cy;
    worldCentre[3 * i + 2] = pz - si * cx + co * cz;
    boundRadius[i] = kind.radius * Math.max(across, h) * 1.05;
    outerRadius[i] = kind.halfExt[0] * kind.radius * across;
    crownBaseY[i] = py + kind.leafMinY * h;
    packed[4 * i] = Math.min(Math.round(size[3 * i] * steps), 65535); packed[4 * i + 1] = Math.min(Math.round(size[3 * i + 1] * steps), 65535);
    packed[4 * i + 2] = Math.round(size[3 * i + 2] / (2 * Math.PI) * 65535); packed[4 * i + 3] = Math.round(rank[i] * 65535);
    const reach = Math.max(h, Math.max(r, outerRadius[i]) * thinWidest);
    min[0] = Math.min(min[0], px - reach); min[1] = Math.min(min[1], py); min[2] = Math.min(min[2], pz - reach);
    max[0] = Math.max(max[0], px + reach); max[1] = Math.max(max[1], py + h); max[2] = Math.max(max[2], pz + reach);
    if (h > maxHeight) maxHeight = h;
    if (py + h > maxTopY) maxTopY = py + h;
    const tr = tiers[tierOf[t]];
    if (h > tr.maxHeight) tr.maxHeight = h;
    if (px - reach < tr.min[0]) tr.min[0] = px - reach;
    if (py < tr.min[1]) tr.min[1] = py;
    if (pz - reach < tr.min[2]) tr.min[2] = pz - reach;
    if (px + reach > tr.max[0]) tr.max[0] = px + reach;
    if (py + h > tr.max[1]) tr.max[1] = py + h;
    if (pz + reach > tr.max[2]) tr.max[2] = pz + reach;
  }
  // the grid of cells over the scene's x and z
  const gridW = Math.floor((x1 - x0) / cell) + 1, gridH = Math.floor((z1 - z0) / cell) + 1;
  const cellOf = (idx) => Math.floor((foot[3 * idx + 2] - z0) / cell) * gridW + Math.floor((foot[3 * idx] - x0) / cell);
  const start = new Uint32Array(gridW * gridH + 1);
  for (let idx = 0; idx < count; idx++) start[cellOf(idx) + 1]++;
  for (let c = 0; c < gridW * gridH; c++) start[c + 1] += start[c];
  const filled = start.slice(0, -1), ids = new Uint32Array(count);
  for (let idx = 0; idx < count; idx++) ids[filled[cellOf(idx)]++] = idx;

  // Sort each cell's trees by height descending so fill() can break early once capQ * h < cellMinDist.
  // A sphere enclosing the crown centres in each cell, and its tallest tree.
  // Use the first centre as the anchor so no second pass is needed for the radius.
  const radius = new Float64Array(gridW * gridH), tallest = new Float32Array(gridW * gridH);
  for (let c = 0; c < tallest.length; c++) {
    const s0 = start[c], s1 = start[c + 1];
    if (s0 === s1) continue;
    // Insertion sort is fast for small cells (~10-80 trees) and allocates nothing.
    for (let j = s0 + 1; j < s1; j++) {
      const id = ids[j], hj = size[3 * id + 1];
      let k = j - 1;
      while (k >= s0 && size[3 * ids[k] + 1] < hj) { ids[k + 1] = ids[k]; k--; }
      ids[k + 1] = id;
    }
    tallest[c] = size[3 * ids[s0] + 1];
    const a = 3 * ids[s0];
    for (let j = s0 + 1; j < s1; j++) {
      const b = 3 * ids[j];
      const dx = worldCentre[b] - worldCentre[a], dy = worldCentre[b + 1] - worldCentre[a + 1], dz = worldCentre[b + 2] - worldCentre[a + 2];
      radius[c] = Math.max(radius[c], dx * dx + dy * dy + dz * dz);
    }
    radius[c] = Math.sqrt(radius[c]);
  }

  for (let j = 0; j < count; j++) ids[j] += first;
  return { foot, size, worldCentre, boundRadius, outerRadius, crownBaseY, kindOf, packed,
    tiers: tiers.filter((tr) => tr.n > 0).map(({ start, n, maxHeight, bandEnd, min: tmin, max: tmax }) => ({ start, n, maxHeight, bandEnd, box: { min: tmin, max: tmax } })),
    box: { min, max },
    grid: { min: [x0, z0], w: gridW, h: gridH, start, ids, radius, tallest, maxHeight, maxTopY } };
}

// as a worker: a message once it runs, then the input as the message, the result back with its arrays handed over
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => {
    try {
      const out = unpack(data);
      const arrays = [...Object.values(out), ...Object.values(out.grid)].filter(ArrayBuffer.isView);
      self.postMessage({ out }, arrays.map((a) => a.buffer));
    } catch (err) {
      self.postMessage({ error: err.message });
    }
  };
  self.postMessage('ready');
}
