// A tool's command line, read by its usage text: what that shows as --NAME is a switch, --NAME=…
// takes a value, and anything else is refused (a mistyped --gpu would draw in software and say so
// nowhere). Returns the switches and values by name, the other arguments as `files`, and `fail`,
// which prints why and the usage and exits.
export function options(usage, args = process.argv.slice(2)) {
  const takesValue = new Map([...usage.matchAll(/--([a-z]+)(=?)/g)].map(([, name, equals]) => [name, !!equals]));
  const fail = (why) => {
    console.error(`${why}\nusage: ${usage}`);
    process.exit(2);
  };
  const given = { files: [], fail };
  for (const a of args) {
    if (!a.startsWith('--')) { given.files.push(a); continue; }
    const [, name, value] = a.match(/^--([a-z]+)(?:=(.+))?$/s) ?? [];
    if (takesValue.get(name) !== (value !== undefined)) return fail(`not an option: ${a}`);
    given[name] = value ?? true;
  }
  return given;
}

// A viewport from --size=WxH.
export function viewport(size = '1280x720') {
  const [width, height] = size.split('x').map(Number);
  if (!(width > 0 && height > 0)) throw new Error(`--size is WIDTHxHEIGHT, not ${size}`);
  return { width, height };
}
