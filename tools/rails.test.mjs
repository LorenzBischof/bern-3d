// build/rails.mjs keeps the ground under the beds that viewer/rails.js draws, so both have the bed's
// sizes. The build has no three.js to import the viewer's with, so they are compared as written.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const [build, viewer] = ['build', 'viewer'].map((folder) =>
  readFileSync(new URL(`../${folder}/rails.${folder === 'build' ? 'mjs' : 'js'}`, import.meta.url), 'utf8'));
const constant = (source, name) => source.match(new RegExp(`^const ${name} = (.+?);`, 'm'))?.[1];

test("the tracks' beds are the same in the build and in the viewer", () => {
  for (const name of ['BALLAST', 'SIDE', 'STREET']) {
    assert.ok(constant(build, name), `${name} in build/rails.mjs`);
    assert.equal(constant(viewer, name), constant(build, name), name);
  }
  const beds = (text) => [...text.matchAll(/(\d+): (?:{[^}]*bed: )?([\d.]+)/g)].map(([, gauge, half]) => [gauge, half]);
  assert.equal(beds(constant(build, 'BED')).length, 2);
  assert.deepEqual(beds(constant(viewer, 'GAUGE')), beds(constant(build, 'BED')));
});
