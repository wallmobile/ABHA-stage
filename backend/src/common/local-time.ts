// Facility-local calendar helpers using Intl so no timezone database dependency is needed.

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export interface LocalParts {
  date: string; // YYYY-MM-DD
  dayOfWeek: number; // 0 = Sunday
  minuteOfDay: number;
}

export function localParts(instant: Date, tz: string): LocalParts {
  const p = Object.fromEntries(fmt(tz).formatToParts(instant).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    dayOfWeek: WEEKDAYS.indexOf(p.weekday),
    minuteOfDay: Number(p.hour) * 60 + Number(p.minute),
  };
}

/** Converts a facility-local date + minute-of-day to a UTC instant (handles zones with fixed or DST offsets). */
export function fromLocal(date: string, minuteOfDay: number, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, minuteOfDay);
  // Offset of the zone at the guessed instant, then correct once (sufficient except across a DST gap).
  const lp = localParts(new Date(guess), tz);
  const [ly, lm, ld] = lp.date.split('-').map(Number);
  const asLocal = Date.UTC(ly, lm - 1, ld, 0, lp.minuteOfDay);
  return new Date(guess - (asLocal - guess));
}

export const dayOfWeekOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
