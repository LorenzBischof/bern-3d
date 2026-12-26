// The downloads of the tiles and the layers, asked for again when they fail in passing. Without three.js.

// A static host answers with 429 when one visitor asks for too much at once, which a start and a
// few pans can do (a start loads some 150 tiles). What it refused is asked for again later, and all
// other requests wait with it, as each request while blocked counts too: 5 s, and twice as long each
// time it is still blocked, up to a minute. After six tries (2¼ minutes) it fails.
const BLOCKED_TRIES = 6, PAUSE = 5000, PAUSE_MAX = 60000;
// A connection that dropped or a server in trouble (5xx) concerns that request alone: asked for again
// after 1 s, and twice as long each time up to 30 s. After eight tries (1½ minutes) it fails.
const DROPPED_TRIES = 8, DROPPED = 1000, DROPPED_MAX = 30000;

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
let pausedUntil = 0, pause = PAUSE;

// fetch(url, options), giving what `read` makes of the response: a connection that drops while
// `read` takes the body in counts as well. What the server says for good, such as a 404, is given to
// `read` at once; an aborted request rejects at once. onRetry() is called before each wait.
export async function fetchAgain(url, options, read = (response) => response, onRetry) {
  for (let blocked = 0, dropped = 0; ;) {
    while (performance.now() < pausedUntil) await wait(pausedUntil - performance.now());
    let response, value;
    try {
      response = await fetch(url, options);
      if (response.status !== 429) pause = PAUSE;
      if (response.status < 500 && response.status !== 429) value = await read(response);
    } catch (error) {
      if (options?.signal?.aborted || error.name === 'AbortError' || ++dropped === DROPPED_TRIES) throw error;
      onRetry?.();
      await wait(Math.min(DROPPED * 2 ** (dropped - 1), DROPPED_MAX));
      continue;
    }
    if (response.status === 429) {
      if (++blocked === BLOCKED_TRIES) return read(response);
      onRetry?.();
      // the first of the requests sent together to come back sets the next pause
      if (performance.now() >= pausedUntil) {
        pausedUntil = performance.now() + pause;
        pause = Math.min(2 * pause, PAUSE_MAX);
      }
    } else if (response.status >= 500) {
      if (++dropped === DROPPED_TRIES) return read(response);
      onRetry?.();
      await wait(Math.min(DROPPED * 2 ** (dropped - 1), DROPPED_MAX));
    } else return value;
  }
}
