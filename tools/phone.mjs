// Shared Android phone helpers over USB debugging (adb) for power.mjs and profile.mjs:
// browser auto-detection (Chrome or GrapheneOS Vanadium), battery/thermal/memory checks,
// and single-tab lifecycle so repeated loads never fill the phone's back-button cache.
import { execFileSync, spawnSync } from 'node:child_process';
import { connect, serve, sleep } from './chrome.mjs';

const MEMORY = 250;                     // MB of MemAvailable that must stay free so Android doesn't kill apps
const TOO_HOT = 3;                      // Android thermal status "severe"
const BROWSERS = ['com.android.chrome', 'app.vanadium.browser', 'org.chromium.chrome'];

export function adb(...args) {
  try {
    return execFileSync('adb', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('adb not found in PATH (try: nix shell nixpkgs#android-tools -c ...)');
    throw new Error(`adb ${args.join(' ')} failed: ${(e.stderr || e.message).trim()}`);
  }
}

export const adbShell = (command) => adb('shell', command);

// Uses `preferred` when given, else the first installed Chromium-based browser on the phone.
export function detectBrowser(preferred) {
  if (preferred) return preferred;
  const installed = adbShell('pm list packages');
  for (const pkg of BROWSERS) {
    if (installed.includes(`package:${pkg}`)) return pkg;
  }
  throw new Error(`no supported browser found on the phone (${BROWSERS.join(', ')}): pass --browser=PACKAGE`);
}

export function phoneStatus() {
  const read = (text, pattern) => Number(text.match(pattern)?.[1]);
  const memory = adbShell('cat /proc/meminfo');
  return {
    battery: read(adbShell('dumpsys battery'), /temperature: (\d+)/) / 10,
    thermal: read(adbShell('dumpsys thermalservice'), /Thermal Status: (\d)/),
    memory: Math.round(read(memory, /MemAvailable:\s+(\d+)/) / 1024),
    swap: Math.round(read(memory, /SwapFree:\s+(\d+)/) / 1024),
  };
}

export function checkPhone(minMemory = MEMORY) {
  const now = phoneStatus();
  if (now.memory < minMemory) {
    throw new Error(`${now.memory} MB of memory and ${now.swap} MB of swap left on the phone`);
  }
  if (now.thermal >= TOO_HOT) {
    throw new Error(`the phone is too hot (thermal status ${now.thermal}, battery ${now.battery} °C)`);
  }
  return now;
}

// Opens a fresh tab on the phone, serving `site` over USB when given, and connects DevTools.
// Pass `servedUrl` to reuse an already-running local server across views.
// Returns { page, base, browser, close() }.
export async function openPhone({ site, servedUrl, url, hash = '', browser: preferred, warm = 36, devtoolsPort = 9333, sitePort = 8120 + (process.pid % 400) }) {
  const { battery } = phoneStatus();
  if (battery > Number(warm)) {
    throw new Error(`the phone's battery is at ${battery} °C: let it cool to ${warm} first (--warm)`);
  }
  const browser = detectBrowser(preferred);
  let base = url;
  const localUrl = servedUrl ?? (site ? await serve(site) : null);
  if (localUrl) {
    adb('reverse', `tcp:${sitePort}`, `tcp:${new URL(localUrl).port}`);
    base = `http://127.0.0.1:${sitePort}/`;
  }
  const address = new URL(`?bench=${Date.now()}`, base).href;
  const target = hash ? `${address}#${hash}` : address;
  let page = null;
  const cleanup = async () => {
    await page?.send('Page.close', {}, 3000).catch(() => {});
    page = null;
    spawnSync('adb', ['forward', '--remove', `tcp:${devtoolsPort}`]);
    if (localUrl) spawnSync('adb', ['reverse', '--remove', `tcp:${sitePort}`]);
  };
  try {
    adbShell(`am start -a android.intent.action.VIEW -d '${target}' ${browser}`);
    await sleep(4000);
    adb('forward', `tcp:${devtoolsPort}`, 'localabstract:chrome_devtools_remote');
    let opened = null;
    for (let i = 0; i < 10 && !opened; i++) {
      try {
        opened = await connect(`http://localhost:${devtoolsPort}`, address);
      } catch {
        await sleep(600);
      }
    }
    if (!opened) throw new Error(`could not connect to ${browser} DevTools: is the phone unlocked?`);
    if (!(await opened.evaluate('location.href')).startsWith(address)) {
      await opened.send('Page.close', {}, 3000).catch(() => {});
      throw new Error(`${browser} doesn't show the page: is the phone unlocked?`);
    }
    page = opened;
    return { page, base, browser, close: cleanup };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
