// Long work on the main thread in slices: `await slice()` between its steps gives the main thread
// back to the browser, for a frame or a touch, once SLICE_MS have gone since it last had it. In one
// go, building the tracks or the vehicles would freeze the page for a second or more on a slow phone.
const SLICE_MS = 30;
let since = performance.now();
export async function slice() {
  if (performance.now() - since < SLICE_MS) return;
  await (globalThis.scheduler?.yield?.() ?? new Promise((done) => setTimeout(done, 0)));
  since = performance.now();
}
