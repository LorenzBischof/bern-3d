import { SITE } from './sky.js';

// Bern's date and time, the timetable's clock
const parts = new Intl.DateTimeFormat('en-CA', { timeZone: SITE.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export function bern(date) {
  const p = Object.fromEntries(parts.formatToParts(date).map(({ type, value }) => [type, value]));
  return { date: `${p.year}-${p.month}-${p.day}`, seconds: +p.hour * 3600 + +p.minute * 60 + +p.second + date.getMilliseconds() / 1000 };
}

// When a link starts the clock: at its time and date in Bern, each today's or the present one where the link has none.
// A change of UTC offset between now and the requested time needs a second pass.
// In the spring gap shift forward past the missing hour.
export function startTime(opened, time, date) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(time);
  // noon UTC, which is the same day in Bern
  const noon = /^\d{4}-\d\d-\d\d$/.test(date) ? Date.parse(`${date}T12:00Z`) : NaN;
  if (!match && Number.isNaN(noon)) return opened;
  const seconds = match ? match[1] * 3600 + match[2] * 60 + +(match[3] ?? 0) : Math.floor(bern(new Date(opened)).seconds);
  if (!Number.isNaN(noon)) opened = noon;
  const today = bern(new Date(opened));
  const estimate = opened + Math.round((seconds - today.seconds) * 1000);
  const first = bern(new Date(estimate));
  const day = Date.parse(today.date) - Date.parse(first.date);
  const corrected = estimate + day + (seconds - first.seconds) * 1000;
  if (first.seconds === seconds || bern(new Date(corrected)).seconds === seconds) return corrected;
  return Math.max(estimate, corrected);
}
