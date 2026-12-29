// The vehicles' models: that all of them fit in the batch viewer/transit.js draws them from (without that there
// is none), and that nothing in them is broken.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MODELS, vehicle } from '../viewer/vehicles.js';

const LIVERIES = { 'citaro-g': ['postauto', 'rbs', 'white'] };

test('all vehicles fit in the batch', () => {
  const made = new Map(), fineIds = new Set(), coarseIds = new Set();
  for (const name of Object.keys(MODELS)) {
    const own = LIVERIES[name] ?? [name.startsWith('gurtenbahn') ? 'gurtenbahn' : name.startsWith('park') ? 'park' : 'bernmobil'];
    for (const livery of own) {
      const spec = vehicle(`${name} ${livery} 1`, (key, make) => { if (!made.has(key)) made.set(key, make()); return key; });
      for (const body of spec.bodies) {
        assert.ok(body.coarseId && body.coarseId !== body.id, `${name} ${livery} coarseId`);
        fineIds.add(body.id);
        coarseIds.add(body.coarseId);
        const fineTris = made.get(body.id).index.count / 3;
        const coarseTris = made.get(body.coarseId).index.count / 3;
        assert.ok(coarseTris > 0 && coarseTris < fineTris, `${body.coarseId}: ${coarseTris} vs fine ${fineTris}`);
      }
    }
  }
  const used = { MAX_VERTICES: 0, MAX_INDICES: 0 };
  let fineVerts = 0, coarseVerts = 0;
  for (const [key, g] of made) {
    used.MAX_VERTICES += g.attributes.position.count;
    used.MAX_INDICES += g.index.count;
    if (fineIds.has(key)) fineVerts += g.attributes.position.count;
    if (coarseIds.has(key)) coarseVerts += g.attributes.position.count;
    assert.ok(g.attributes.position.array.every(Number.isFinite), key);
    assert.ok(g.index.array.every((i) => i < g.attributes.position.count), key);
    assert.deepEqual(Object.keys(g.attributes).sort(), ['color', 'lit', 'part', 'position', 'soft'], key);   // or the batch takes none
  }
  assert.ok(coarseVerts < 0.2 * fineVerts, `coarse ${coarseVerts} >= 20% of fine ${fineVerts}`);
  const source = readFileSync(new URL('../viewer/transit.js', import.meta.url), 'utf8');
  for (const [name, count] of Object.entries(used)) {
    const room = Number(source.match(`${name} = (\\d+)`)[1]);
    assert.ok(count <= room, `${name}: ${count}, room for ${room}`);
    assert.ok(count > 0.8 * room, `${name}: room for ${room}, only ${count} used`);
  }
});

test("the timetable's vehicles are models there are", () => {
  const source = readFileSync(new URL('../source/transit_vehicles.py', import.meta.url), 'utf8');
  const named = [...source.matchAll(/'([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?: [a-z]+ \d)?'/g)].map((m) => m[1]).filter((name) => /-|^(mutz|mika|nina|flirt|next|worbla|seconda|astoro|loetschberger|ice4|ic2000|ew4|ir16|combino|tramlink)$/.test(name));
  assert.ok(named.length > 40);
  for (const name of named) assert.ok(MODELS[name] || name === 'gurtenbahn', name);
});

test('a train is as long as published, and its cars and bogies follow each other', () => {
  const LONG = { tramlink: 42.5, 'tramlink-1': 42.5, combino: 41.45, 'combino-7': 41.29, 'combino-5': 31.48, worbla: 60, next: 60, seconda: 60, mika: 104.9, 'mika-re': 104.9, mutz: 102.6,
    nina: 47.74, loetschberger: 62.71, flirt: 74.08, 'flirt-tpf': 74.08, 'fv-dosto': 200.6, 'ir-dosto': 151.88, astoro: 187.4, ice4: 374.45, ic2000: 18.5 + 9 * 26.8 - 0.4 };
  for (const [name, long] of Object.entries(LONG)) {
    const v = vehicle(`${name} bernmobil 1`, () => 0);
    assert.ok(Math.abs(v.length - long) < 0.01, `${name}: ${v.length}`);
    let last = 0;
    for (const b of v.bodies) for (const x of b.pivots) {
      const at = b.front + b.length / 2 - x;
      assert.ok(at > last - 0.7, `${name}: a bogie at ${at} after ${last}`);
      last = at;
    }
  }
});

test('the skirts are open over every bogie, on both cars at a joint with one under it', () => {
  for (const name of ['mika', 'nina', 'worbla', 'mutz', 'ic2000']) {
    const made = [], v = vehicle(`${name} bernmobil 1`, (key, make) => made.push(make()) - 1);
    const at = v.bodies.flatMap((b) => b.pivots.map((x) => b.front + b.length / 2 - x));
    for (const b of v.bodies) {
      const { index, attributes: { position } } = made[b.id], wide = Math.max(...position.array.filter((_, i) => i % 3 === 1));
      for (let i = 0; i < index.count; i += 3) {
        const corners = [0, 1, 2].map((k) => index.getX(i + k)), xs = corners.map((c) => b.front + b.length / 2 - position.getX(c));
        // only what is low on the side's skin
        if (corners.some((c) => position.getY(c) < wide - 0.2) || corners.every((c) => position.getZ(c) > 0.7)) continue;
        for (const x of at) assert.ok(Math.min(...xs) > x + 0.8 || Math.max(...xs) < x - 0.8, `${name}: skirt over the bogie at ${x}`);
      }
    }
  }
});
