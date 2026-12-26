// A switch as viewer/switches.js works it out: a side track that leaves a straight one to the right, 1 in 9.
import assert from 'node:assert/strict';
import test from 'node:test';
import { runOf, switches, tie } from '../viewer/switches.js';

const layout = () => ({ rails: [-0.7535, 0.7535], scale: 1 });
const track = (points, line) => ({ ...runOf(points), gauge: 0, rank: 0, line });
const made = (turned) => {
  const main = [[0, 0, 5], [0, 60, 5]], side = [[0, 0, 5], [60 / 9, 60, 5]];
  const runs = [track([[0, -40, 5], [0, 0, 5]], 0), track(turned ? main.reverse() : main, 1), track(turned ? side.reverse() : side, 2)];
  return { runs, extra: switches(runs, layout, () => true) };
};

test('a switch has blades, a frog, wing and check rails', () => {
  for (const turned of [false, true]) {
    const { runs: [stem, main, side], extra } = made(turned);
    assert.equal(stem.rails, undefined);
    // the outer rails whole, the inner ones from a blade's point on, with a gap at the frog
    const [left, right] = turned ? [1, 0] : [0, 1];
    assert.deepEqual([main.rails[left].length, main.rails[right].length, side.rails[left].length, side.rails[right].length], [1, 2, 2, 1]);
    const at = (d) => (turned ? 60 - d : d), gap = main.rails[right].map(([a, b]) => [at(a), at(b)].sort((p, q) => p - q)).sort((p, q) => p[0] - q[0]);
    assert.ok(gap[0][0] > 0 && gap[0][0] < 1, `the blade starts at ${gap[0][0]}`);
    const crossing = 2 * 0.7535 * 9;
    assert.ok(gap[0][1] < crossing && gap[0][1] > crossing - 1.6 && gap[1][0] > crossing && gap[1][0] < crossing + 0.6, `the gap ${gap}, the crossing at ${crossing}`);
    assert.equal(extra.length, 4);
    // no rail beside another closer than a wheel's flange needs
    for (const x of extra) assert.ok(x.dist.at(-1) > 1.5);
    // one set of sleepers, longer to the right, until the tracks are apart
    const reach = tie(main, turned ? 50 : 10) * (turned ? -1 : 1);
    assert.ok(Math.abs(reach - 10 / 9) < 0.1, `${reach}`);
    assert.equal(tie(side, turned ? side.dist.at(-1) - 10 : 10), null);
    assert.equal(tie(side, turned ? 5 : side.dist.at(-1) - 5), 0);
  }
});
