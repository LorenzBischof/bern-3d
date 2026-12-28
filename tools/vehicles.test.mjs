// The vehicles' models: that all of them fit in the batch viewer/transit.js draws them from (without that there
// is none), and that nothing in them is broken.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MODELS, vehicle } from '../viewer/vehicles.js';

const LIVERIES = { tramlink: ['bernmobil'], combino: ['bernmobil'], 'citaro-g': ['postauto', 'rbs', 'white'],
  worbla: ['rbs'], mutz: ['bls'], mika: ['bls'], nina: ['bls'], 'fv-dosto': ['sbb'], ic2000: ['sbb'] };

test('all vehicles fit in the batch', () => {
  const made = new Map();
  for (const name of Object.keys(MODELS)) {
    const own = LIVERIES[name] ?? [MODELS[name].mode === 'bus' ? 'bernmobil' : name.startsWith('gurtenbahn') ? 'gurtenbahn' : name.startsWith('dmb') ? 'dmb' : 'park'];
    for (const livery of own) vehicle(`${name} ${livery} 1`, (key, make) => { if (!made.has(key)) made.set(key, make()); return key; });
  }
  let vertices = 0;
  for (const [key, g] of made) {
    vertices += g.attributes.position.count;
    assert.ok(g.attributes.position.array.every(Number.isFinite), key);
    assert.deepEqual(Object.keys(g.attributes).sort(), ['color', 'lit', 'part', 'position', 'soft'], key);   // or the batch takes none
  }
  const room = Number(readFileSync(new URL('../viewer/transit.js', import.meta.url), 'utf8').match(/MAX_VERTICES = (\d+)/)[1]);
  assert.ok(vertices <= room, `${vertices} vertices, room for ${room}`);
  assert.ok(vertices > 0.8 * room, `room for ${room}, only ${vertices} used`);
});
