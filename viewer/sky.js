// Where the sun stands over Bern, how light it is and the colour of the sky, without three.js, so that
// a page can colour itself before three.js has arrived, and Node can use it too.

// Where the sun is worked out for: the middle of the squares of 1 km the municipality of Bern
// touches (LV95 2 597 000 / 1 200 500, the centre in tiles/index.json, from which the mountains are
// seen too); a few km either way move it by less than its own width. timeZone is Bern's clock.
export const SITE = { latitude: 46.9556, longitude: 7.3992, timeZone: 'Europe/Zurich' };

// Where the sun stands at time ms (epoch milliseconds) seen from lat/lon in degrees: altitude
// above the horizon and azimuth clockwise from north, both in radians. The low-precision
// formulas of the Astronomical Almanac, good to a fraction of a degree.
export function sunPosition(ms, lat, lon) {
  const rad = Math.PI / 180, n = ms / 86400000 - 10957.5;   // days since J2000.0
  const M = rad * (357.5291 + 0.98560028 * n);               // mean anomaly
  const L = M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M))
    + rad * 102.9372 + Math.PI;                              // ecliptic longitude
  const e = rad * 23.4397;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = rad * (280.16 + 360.9856235 * n + lon) - ra;    // hour angle
  const phi = rad * lat;
  const altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const azimuth = Math.PI + Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  return { altitude, azimuth };
}

// The direction to the sun at time ms over site in a scene with y up and north towards -z, as
// [x, y, z], and its altitude in degrees. site.northAngle, if given, turns a scene whose north is
// elsewhere: degrees clockwise, seen from above, from -z to true north.
export function sunDirection(ms, site) {
  const { altitude, azimuth } = sunPosition(ms, site.latitude, site.longitude);
  const bearing = azimuth + (site.northAngle ?? 0) * Math.PI / 180;
  return { dir: [Math.cos(altitude) * Math.sin(bearing), Math.sin(altitude), -Math.cos(altitude) * Math.cos(bearing)],
    deg: altitude * 180 / Math.PI };
}

// t between 0 at a and 1 at b, smoothly.
export const smoothstep = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

// How much of the daylight there is with the sun deg degrees above the horizon, from 0 at night
// to 1 by day: it fades from a little before sunrise and after sunset through twilight, which
// ends with the sun 12° below the horizon.
export const daylight = (deg) => smoothstep(-12, 8, deg);

// ewb switches circuits in stages using brightness sensors. Approximate the citywide
// transition over civil twilight, without modelling individual circuits or sensor readings.
export const streetLighting = (deg) => smoothstep(0, -6, deg);

// The background with the sun deg degrees above the horizon, as '#rrggbb': from day to a dark
// night blue, warm around sunrise and sunset. Mixed in linear light, as three.js mixes colours.
const DAY = '#eceae6', DUSK = '#d9a57f', NIGHT = '#141a26';
export function skyColor(deg) {
  const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const toSRGB = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
  const rgb = (hex) => [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const dusk = 1 - Math.abs(2 * smoothstep(-8, 4, deg) - 1);   // 1 with the sun 2° below the horizon
  const c = mix(mix(rgb(NIGHT), rgb(DAY), daylight(deg)), rgb(DUSK), 0.5 * dusk);
  return '#' + c.map((v) => Math.round(toSRGB(v) * 255).toString(16).padStart(2, '0')).join('');
}
