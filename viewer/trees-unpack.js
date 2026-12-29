// A file of trees (build/trees.mjs) unpacked for trees.js, in a worker of its own: some 3 s of
// work on a slow phone for all of them, which would freeze the page while the city loads. Plain arrays in, plain
// arrays out.
//
// In: { buffer, squares, count, first (the number of its first tree in the city), frame (the 16 elements of
// the matrix, column by column), kinds: [{ centre, radius, halfExt, leafMinY, modelRadius }], cell, thinWidest, packed: the `steps` a metre }.
// Out: each tree's foot, size, worldCentre, boundRadius, outerRadius, crownBaseY, kindOf, chunkOf, impostorOf;
// the grid of cells near the camera looks in, with the trees numbered as in the city
// ({ min, w, h, start, ids, radius, tallest, maxHeight, maxTopY }); and the impostors' chunks, one a
// kind: { kind, foot, packed, rank, tallest, min, max }, `packed` the crown's scale and height in steps of 1/`steps` m, the turn
// and the rank as shares of 65535.
export function unpack({ buffer, squares, count, first, frame: e, kinds, cell, thinWidest, packed: steps }) {
  const u16 = new Uint16Array(buffer, 0, 6 * count), u8 = new Uint8Array(buffer, 0, 12 * count);
  const foot = new Float32Array(3 * count), size = new Float32Array(3 * count), worldCentre = new Float32Array(3 * count);
  const boundRadius = new Float32Array(count), outerRadius = new Float32Array(count), crownBaseY = new Float32Array(count);
  const kindOf = new Uint8Array(count);
  const chunkOf = new Uint16Array(count), impostorOf = new Uint32Array(count);
  const rank = new Float32Array(count), radiusOf = new Float32Array(count);
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, i = 0, maxHeight = 0, maxTopY = -Infinity;
  const byKind = kinds.map(() => []);
  for (const [se, sn, base, n] of squares) {
    for (let s = 0; s < n; s++, i++) {
      // the frame is a turn and a shift, so the model's up stays up; in double precision before
      // the scene's float32 (as THREE.Vector3.applyMatrix4)
      const ex = se * 1000 + u16[6 * i] / 10, ey = sn * 1000 + u16[6 * i + 1] / 10, ez = base + u16[6 * i + 2] / 100;
      const w = 1 / (e[3] * ex + e[7] * ey + e[11] * ez + e[15]);
      const px = (e[0] * ex + e[4] * ey + e[8] * ez + e[12]) * w;
      const py = (e[1] * ex + e[5] * ey + e[9] * ez + e[13]) * w;
      const pz = (e[2] * ex + e[6] * ey + e[10] * ez + e[14]) * w;
      foot[3 * i] = px; foot[3 * i + 1] = py; foot[3 * i + 2] = pz;
      if (px < x0) x0 = px; if (px > x1) x1 = px;
      if (pz < z0) z0 = pz; if (pz > z1) z1 = pz;
      const h = u16[6 * i + 3] / 100, r = u8[12 * i + 8] / 10;
      const k = u8[12 * i + 9], v = u8[12 * i + 10];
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
      radiusOf[i] = Math.max(r, outerRadius[i]);
      rank[i] = s / n;
      if (h > maxHeight) maxHeight = h;
      if (py + h > maxTopY) maxTopY = py + h;
      byKind[k].push(i);
    }
  }
  // the grid of cells over the scene's x and z
  const gridW = Math.floor((x1 - x0) / cell) + 1, gridH = Math.floor((z1 - z0) / cell) + 1;
  const cellOf = (idx) => Math.floor((foot[3 * idx + 2] - z0) / cell) * gridW + Math.floor((foot[3 * idx] - x0) / cell);
  const start = new Uint32Array(gridW * gridH + 1);
  for (let idx = 0; idx < count; idx++) start[cellOf(idx) + 1]++;
  for (let c = 0; c < gridW * gridH; c++) start[c + 1] += start[c];
  const filled = start.slice(0, -1), ids = new Uint32Array(count);
  for (let idx = 0; idx < count; idx++) ids[filled[cellOf(idx)]++] = idx;

  // A sphere enclosing the crown centres in each cell, and its tallest tree.
  // Use the first centre as the anchor so no second pass is needed for the radius.
  const radius = new Float64Array(gridW * gridH), tallest = new Float32Array(gridW * gridH);
  for (let c = 0; c < tallest.length; c++) {
    const a = 3 * ids[start[c]];
    for (let j = start[c]; j < start[c + 1]; j++) {
      const b = 3 * ids[j];
      const dx = worldCentre[b] - worldCentre[a], dy = worldCentre[b + 1] - worldCentre[a + 1], dz = worldCentre[b + 2] - worldCentre[a + 2];
      radius[c] = Math.max(radius[c], dx * dx + dy * dy + dz * dz);
      tallest[c] = Math.max(tallest[c], size[b + 1]);
    }
    radius[c] = Math.sqrt(radius[c]);
  }

  // the impostors' chunks, each sorted by rank, with the box round their trees
  const chunks = [];
  for (let k = 0; k < kinds.length; k++) {
    const mine = byKind[k];
    if (!mine.length) continue;
    mine.sort((a, b) => rank[a] - rank[b]);
    const chunkIdx = chunks.length, m = mine.length;
    const tf = new Float32Array(3 * m), packed = new Uint16Array(4 * m), tr = new Float32Array(m);
    let highest = 0;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let j = 0; j < m; j++) {
      const idx = mine[j];
      chunkOf[idx] = chunkIdx;
      impostorOf[idx] = j;
      const s3 = 3 * idx, d3 = 3 * j;
      const fx = foot[s3], fy = foot[s3 + 1], fz = foot[s3 + 2];
      tf[d3] = fx; tf[d3 + 1] = fy; tf[d3 + 2] = fz;
      highest = Math.max(highest, size[s3 + 1]);
      packed[4 * j] = Math.min(Math.round(size[s3] * steps), 65535); packed[4 * j + 1] = Math.min(Math.round(size[s3 + 1] * steps), 65535);
      packed[4 * j + 2] = Math.round(size[s3 + 2] / (2 * Math.PI) * 65535); packed[4 * j + 3] = Math.round(rank[idx] * 65535);
      tr[j] = rank[idx];
      const r = Math.max(size[s3 + 1], radiusOf[idx] * thinWidest);
      if (fx - r < min[0]) min[0] = fx - r; if (fy < min[1]) min[1] = fy; if (fz - r < min[2]) min[2] = fz - r;
      if (fx + r > max[0]) max[0] = fx + r; if (fy + size[s3 + 1] > max[1]) max[1] = fy + size[s3 + 1]; if (fz + r > max[2]) max[2] = fz + r;
    }
    chunks.push({ kind: k, foot: tf, packed, rank: tr, tallest: highest, min, max });
  }
  for (let j = 0; j < count; j++) ids[j] += first;
  return { foot, size, worldCentre, boundRadius, outerRadius, crownBaseY, kindOf, chunkOf, impostorOf, chunks,
    grid: { min: [x0, z0], w: gridW, h: gridH, start, ids, radius, tallest, maxHeight, maxTopY } };
}

// as a worker: a message once it runs, then the input as the message, the result back with its arrays handed over
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => {
    try {
      const out = unpack(data);
      const arrays = [...Object.values(out), ...Object.values(out.grid)].filter(ArrayBuffer.isView)
        .concat(out.chunks.flatMap((c) => [c.foot, c.packed, c.rank]));
      self.postMessage({ out }, arrays.map((a) => a.buffer));
    } catch (err) {
      self.postMessage({ error: err.message });
    }
  };
  self.postMessage('ready');
}
