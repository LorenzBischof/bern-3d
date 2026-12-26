// What falls at a place at any hour, and the wind, from Open-Meteo (open-meteo.com, data
// CC BY 4.0, "Weather data by Open-Meteo.com"): its forecast from 92 days back to 15 ahead, its
// archived forecasts before that, the historical forecasts from 2022 and the archive before. For
// the rain and snow over the picture (rain.js). Without three.js.

const HOURLY = ['precipitation', 'snowfall', 'wind_speed_10m', 'wind_direction_10m'];
const DAY = 86400000, HOUR = 3600000;
const FORECAST_PAST = 92, FORECAST_AHEAD = 15;   // days the forecast endpoint takes from today
const STALE = HOUR;                              // ms before today or a later day is asked again

// Fixed weather for links and checks, as the live one gives it.
const NONE = { precipitation: 0, snowfall: 0, wind: 0, windDir: 0 };
export const PRESETS = {
  none: NONE,
  rain: { precipitation: 3, snowfall: 0, wind: 15, windDir: 240 },
  snow: { precipitation: 2.1, snowfall: 1.5, wind: 8, windDir: 240 },
};

// What falls in weather w: ['rain' | 'snow', mm/h of rain or cm/h of snow], or [null, 0].
// Open-Meteo has 7 cm of snow for 10 mm of water, and counts that water in the precipitation.
export function falling(w) {
  const snow = w.snowfall / 0.7, rain = w.precipitation - snow;
  if (w.precipitation < 0.05) return [null, 0];
  return snow >= rain ? ['snow', w.snowfall] : ['rain', rain];
}

// onChange() is called whenever weather for a day asked for arrives.
export function createWeather(site, onChange) {
  const days = new Map();   // 'YYYY-MM-DD' -> { hourly, fetched } | { pending } | { retryAt }
  const iso = (t) => new Date(t).toISOString().slice(0, 10);

  const url = (date, today) => {
    const ahead = Math.round((Date.parse(date) - Date.parse(today)) / DAY);
    if (ahead > FORECAST_AHEAD) return null;
    const host = ahead >= -FORECAST_PAST ? 'api.open-meteo.com/v1/forecast'
      : date >= '2022-01-01' ? 'historical-forecast-api.open-meteo.com/v1/forecast' : 'archive-api.open-meteo.com/v1/archive';
    const p = new URLSearchParams({ latitude: site.latitude, longitude: site.longitude, hourly: HOURLY.join(','),
      timezone: 'UTC', start_date: date, end_date: date, timeformat: 'unixtime' });
    return `https://${host}?${p}`;
  };

  // Ask for the UTC day `date` unless it is there or on its way.
  function load(date, today) {
    const have = days.get(date);
    if (have?.pending || have?.retryAt > Date.now()) return;
    if (have?.hourly && !(date >= today && Date.now() - have.fetched > STALE)) return;
    const u = url(date, today);
    if (!u) { days.set(date, { retryAt: Date.now() + HOUR }); return; }
    days.set(date, { ...have, pending: true });
    fetch(u).then((r) => (r.ok ? r.json() : r.json().then((e) => Promise.reject(new Error(e.reason ?? r.status)))))
      .then(({ hourly }) => (hourly?.time ? hourly : Promise.reject(new Error('no hourly values'))))
      .then((hourly) => {
        days.set(date, { hourly, fetched: Date.now() });
        // what fails in there is not the weather's fault, which stays
        try { onChange(); } catch (e) { console.error(e); }
      }, (e) => {
        console.warn(`weather for ${date}: ${e.message}`);
        days.set(date, { ...have, retryAt: Date.now() + 60000 });
      });
  }

  // The weather at time ms, or null while it loads or when there is none. The sums over an hour
  // (precipitation, snowfall) are for the hour before their time stamp, so they hold for the
  // whole hour; the wind is the nearest hour's.
  function at(ms) {
    const today = iso(Date.now()), end = Math.floor(ms / HOUR) * HOUR + HOUR, near = Math.round(ms / HOUR) * HOUR;
    for (const d of new Set([iso(end), iso(near)])) load(d, today);
    const sample = (key, t) => {
      const day = days.get(iso(t))?.hourly;
      const i = day ? day.time.indexOf(t / 1000) : -1;
      return i < 0 ? undefined : day[key][i] ?? undefined;
    };
    const precipitation = sample('precipitation', end);
    if (precipitation === undefined) return null;
    return {
      precipitation,
      snowfall: sample('snowfall', end) ?? 0,
      wind: sample('wind_speed_10m', near) ?? 0,
      windDir: sample('wind_direction_10m', near) ?? 0,
    };
  }

  return { at };
}
