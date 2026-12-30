// Compares two pictures (PNGs, as Buffers) in a page's browser: shots.mjs --compare and gpu-check.mjs.
// In the page: how much of two pictures differs by more than a few levels, and a picture of where
// (the change's in grey, what differs in red).
const compare = async (a, b) => {
  const [before, after] = await Promise.all([a, b].map(async (data) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [image.width, image.height];
    const g = canvas.getContext('2d');
    g.drawImage(image, 0, 0);
    return { canvas, g, pixels: g.getImageData(0, 0, image.width, image.height) };
  }));
  const p = before.pixels.data, q = after.pixels.data;
  let n = 0;
  for (let i = 0; i < q.length; i += 4) {
    const off = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2])) > 8;
    if (off) n++;
    const grey = (q[i] + q[i + 1] + q[i + 2]) / 6;
    [q[i], q[i + 1], q[i + 2]] = off ? [255, 0, 0] : [grey, grey, grey];
  }
  after.g.putImageData(after.pixels, 0, 0);
  return { percent: 400 * n / q.length, png: after.canvas.toDataURL('image/png').split(',')[1] };
};

// { percent, png }: how much differs, and the picture of it. `evaluate` is an open page's (chrome.mjs).
export const difference = async (evaluate, before, after) => {
  const { percent, png } = await evaluate(`(${compare})('${before.toString('base64')}', '${after.toString('base64')}')`);
  return { percent, png: Buffer.from(png, 'base64') };
};
