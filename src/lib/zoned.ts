/** Local calendar time in an IANA zone, without a date library. */

const formatters = new Map<string, Intl.DateTimeFormat>();

function parts(zone: string, at: Date) {
  let format = formatters.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
    });
    formatters.set(zone, format);
  }
  const found = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
  return {
    year: Number(found.year),
    month: Number(found.month),
    day: Number(found.day),
    hour: Number(found.hour),
    minute: Number(found.minute),
    second: Number(found.second),
    weekday: String(found.weekday),
  };
}

/** How far the zone is ahead of UTC at this moment, in milliseconds. */
export function offsetAt(zone: string, at: Date): number {
  const p = parts(zone, at);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** The calendar date in the zone, `YYYY-MM-DD`, and the weekday there. */
export function localDate(zone: string, at: Date) {
  const p = parts(zone, at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${p.year}-${pad(p.month)}-${pad(p.day)}`,
    weekday: p.weekday.slice(0, 3).toLowerCase() as Weekday,
  };
}

/** Adds whole calendar days to a `YYYY-MM-DD` date. Days are not 24 hours long, so this works on dates only. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The weekday of a calendar date. */
export function weekdayOf(date: string): Weekday {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
}

/**
 * The moment a wall clock shows `HH:mm` on `date` in the zone.
 * Clocks going back make some times happen twice: the first one is used.
 * Clocks going forward skip some times: those land just after the gap, so 02:30 becomes 03:30.
 */
export function zonedTime(zone: string, date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [h, min] = time.split(':').map(Number) as [number, number];
  const local = Date.UTC(y, m - 1, d, h, min);
  const day = 24 * 3_600_000;
  const before = offsetAt(zone, new Date(local - day));
  const after = offsetAt(zone, new Date(local + day));
  const fits = [before, after]
    .map((offset) => local - offset)
    .filter((utc) => offsetAt(zone, new Date(utc)) === local - utc)
    .sort((a, b) => a - b);
  // In a gap neither guess fits. The earlier offset puts the time after the gap.
  return new Date(fits[0] ?? local - before);
}
