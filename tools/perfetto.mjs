// The power a Pixel's meters recorded in a Perfetto trace (tools/power.mjs), read from its protobuf:
// https://github.com/google/perfetto/blob/main/protos/perfetto/trace/power/power_rails.proto

// the fields of a protobuf message: [number, a number or the bytes]
export function* fields(bytes) {
  let at = 0;
  const varint = () => {
    let value = 0, scale = 1, byte;
    do { byte = bytes[at++]; value += (byte & 127) * scale; scale *= 128; } while (byte > 127);
    return value;
  };
  while (at < bytes.length) {
    const key = varint(), type = key % 8, number = Math.floor(key / 8);
    if (type === 0) yield [number, varint()];
    else {
      const length = type === 2 ? varint() : type === 1 ? 8 : 4;
      yield [number, bytes.subarray(at, at += length)];
    }
  }
}

const TRACE_PACKET = 1, POWER_RAILS = 40, DESCRIPTOR = 1, ENERGY = 2;   // their field numbers
// what a rail's subsystem counts as, by its name on a Pixel 9a
const PARTS = [[/^CPU/, 'CPU'], [/^GPU$/, 'GPU'], [/^(DDR|MIF)$/, 'memory']];

// The mean power in mW of the CPU, the GPU and the memory over a trace: { CPU, GPU, memory }.
export function meanPower(trace) {
  const parts = new Map(), first = new Map(), last = new Map(), text = new TextDecoder();
  for (const [packet, inside] of fields(trace)) {
    if (packet !== TRACE_PACKET || typeof inside === 'number') continue;
    for (const [kind, rails] of fields(inside)) {
      if (kind !== POWER_RAILS) continue;
      for (const [what, message] of fields(rails)) {
        if (what !== DESCRIPTOR && what !== ENERGY) continue;
        const m = Object.fromEntries(fields(message)), rail = m[1] ?? 0;
        if (what === DESCRIPTOR) {
          const subsystem = text.decode(m[3] ?? new Uint8Array());
          parts.set(rail, PARTS.find(([name]) => name.test(subsystem))?.[1]);
        } else {
          const reading = { ms: m[2] ?? 0, uWs: m[3] ?? 0 };
          if (!first.has(rail)) first.set(rail, reading);
          last.set(rail, reading);
        }
      }
    }
  }
  const power = { CPU: 0, GPU: 0, memory: 0 };
  let read = 0;
  for (const [rail, part] of parts) {
    const ms = part && first.has(rail) ? last.get(rail).ms - first.get(rail).ms : 0;
    if (ms > 0) { power[part] += (last.get(rail).uWs - first.get(rail).uWs) / ms; read++; }
  }
  if (!read) throw new Error('no power meters in the trace: the phone may have none (a Pixel 9a has)');
  return power;
}
