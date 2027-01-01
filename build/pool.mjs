// Makes tiles in worker threads (build.mjs, --jobs). The build prepares the whole city once, as its bridges, tunnels
// and walls cross the squares, and a worker gets only what is in the tiles it is to make.
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { cityTile, landTile } from './content.mjs';
import { inSquares } from './grid.mjs';
import { readRegion } from './land.mjs';

// The jobs a worker has when room() waits: a second to go on with, as the build is busy with tiles of its own meanwhile
const AHEAD = 2;

// A worker that fails stops the build, as nothing here listens for its error.
export class TilePool {
  // `data` is what every worker gets at its start: { regionDir, squares }. `url` is the worker's module, another one for the tests.
  constructor(size, data, url = import.meta.url) {
    this.workers = Array.from({ length: size }, () => {
      const worker = new Worker(new URL(url), { workerData: { tilePool: data } });
      worker.jobs = [];
      worker.on('message', (tiles) => worker.jobs.shift().resolve(tiles));
      worker.on('exit', (code) => {
        worker.exited = code;
        for (const job of worker.jobs.splice(0)) job.reject(new Error(`worker exited with code ${code}`));
      });
      return worker;
    });
  }

  get idlest() {
    return this.workers.reduce((a, b) => (b.jobs.length < a.jobs.length ? b : a));
  }

  // Waits until a worker can do with more. To call before each large job, as what is sent is a copy.
  async room() {
    while (this.idlest.jobs.length >= AHEAD) await Promise.race(this.workers.map((w) => w.jobs[0].promise));
  }

  // What `kind` (MAKE) gives for each of `inputs`, made by one worker. What several of them hold is copied once.
  make(kind, inputs) {
    const worker = this.idlest;
    if (worker.exited !== undefined) return Promise.reject(new Error(`worker exited with code ${worker.exited}`));
    const job = Promise.withResolvers();
    worker.jobs.push(job);
    worker.postMessage([kind, inputs]);
    return job.promise;
  }

  close() {
    return Promise.all(this.workers.map((w) => w.terminate()));
  }
}

if (workerData?.tilePool) {
  const { regionDir, squares } = workerData.tilePool, inCity = inSquares(new Set(squares));
  let region = null;
  const MAKE = {
    city: cityTile,
    land: (input) => landTile({ ...input, region: region ??= readRegion(regionDir), inCity }),
  };
  await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready]);
  parentPort.on('message', ([kind, inputs]) => parentPort.postMessage(inputs.map(MAKE[kind])));
}
