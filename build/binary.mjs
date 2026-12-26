// The tiles' binary files (rails.bin, transit.bin): a magic, a version, the length of a JSON head
// and the head, padded to 4 bytes, then arrays.

// A file's head (JSON, padded to 4 bytes) after its magic and version.
export function readHead(buffer, magic, version, origin) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (buffer.subarray(0, 4).toString() !== magic || view.getUint32(4, true) !== version) throw new Error(`not a ${magic} file of version ${version}`);
  const length = view.getUint32(8, true), head = JSON.parse(buffer.subarray(12, 12 + length).toString());
  if (head.origin[0] !== origin[0] || head.origin[1] !== origin[1]) throw new Error(`a ${magic} file from another origin than the city's`);
  return { head, at: 12 + length };
}

export function writeHead(magic, version, head) {
  const json = Buffer.from(JSON.stringify(head)), text = Buffer.concat([json, Buffer.alloc(-json.length & 3, ' ')]);
  const start = Buffer.alloc(12);
  start.write(magic, 0);
  start.writeUInt32LE(version, 4);
  start.writeUInt32LE(text.length, 8);
  return Buffer.concat([start, text]);
}

export const copy = (Type, buffer, at, n) => new Type(buffer.buffer.slice(buffer.byteOffset + at, buffer.byteOffset + at + n * Type.BYTES_PER_ELEMENT));
