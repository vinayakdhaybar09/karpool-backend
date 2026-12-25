import { describe, expect, it } from 'vitest';
import { addDays, localDate, offsetAt, weekdayOf, zonedTime } from '../src/lib/zoned.ts';

const iso = (zone: string, date: string, time: string) => zonedTime(zone, date, time).toISOString();

describe('local times in a time zone', () => {
  it('follows each US zone in winter and summer', () => {
    expect(iso('America/Los_Angeles', '2027-01-05', '08:00')).toBe('2027-01-05T16:00:00.000Z');
    expect(iso('America/Denver', '2027-01-05', '08:00')).toBe('2027-01-05T15:00:00.000Z');
    expect(iso('America/Chicago', '2027-01-05', '08:00')).toBe('2027-01-05T14:00:00.000Z');
    expect(iso('America/New_York', '2027-01-05', '08:00')).toBe('2027-01-05T13:00:00.000Z');
    expect(iso('America/Los_Angeles', '2027-07-05', '08:00')).toBe('2027-07-05T15:00:00.000Z');
    expect(iso('America/New_York', '2027-07-05', '08:00')).toBe('2027-07-05T12:00:00.000Z');
    // Arizona does not change its clocks.
    expect(iso('America/Phoenix', '2027-01-05', '08:00')).toBe('2027-01-05T15:00:00.000Z');
    expect(iso('America/Phoenix', '2027-07-05', '08:00')).toBe('2027-07-05T15:00:00.000Z');
    expect(iso('Pacific/Honolulu', '2027-07-05', '08:00')).toBe('2027-07-05T18:00:00.000Z');
  });

  it('is right on the day clocks go forward (2027-03-14), before and after the change', () => {
    expect(iso('America/New_York', '2027-03-13', '08:00')).toBe('2027-03-13T13:00:00.000Z');
    expect(iso('America/New_York', '2027-03-14', '08:00')).toBe('2027-03-14T12:00:00.000Z');
    expect(iso('America/New_York', '2027-03-14', '01:59')).toBe('2027-03-14T06:59:00.000Z');
    // 02:30 does not exist that day: it lands after the gap, as 03:30.
    expect(iso('America/New_York', '2027-03-14', '02:30')).toBe('2027-03-14T07:30:00.000Z');
    expect(iso('America/Los_Angeles', '2027-03-14', '02:30')).toBe('2027-03-14T10:30:00.000Z');
    expect(iso('America/Los_Angeles', '2027-03-14', '03:00')).toBe('2027-03-14T10:00:00.000Z');
  });

  it('is right on the day clocks go back (2027-11-07)', () => {
    expect(iso('America/New_York', '2027-11-06', '08:00')).toBe('2027-11-06T12:00:00.000Z');
    expect(iso('America/New_York', '2027-11-07', '08:00')).toBe('2027-11-07T13:00:00.000Z');
    // 01:30 happens twice that day: the first one is used.
    expect(iso('America/New_York', '2027-11-07', '01:30')).toBe('2027-11-07T05:30:00.000Z');
    expect(iso('America/Chicago', '2027-11-07', '01:30')).toBe('2027-11-07T06:30:00.000Z');
    expect(iso('America/New_York', '2027-11-07', '02:30')).toBe('2027-11-07T07:30:00.000Z');
  });

  it('works out the calendar date and weekday where the person is, not in UTC', () => {
    // 03:00 UTC on the 25th is still the evening of the 24th in California.
    expect(localDate('America/Los_Angeles', new Date('2026-12-25T03:00:00Z'))).toEqual({
      date: '2026-12-24',
      weekday: 'thu',
    });
    expect(localDate('America/New_York', new Date('2026-12-25T03:00:00Z'))).toEqual({
      date: '2026-12-24',
      weekday: 'thu',
    });
    expect(localDate('Asia/Kolkata', new Date('2026-12-25T03:00:00Z')).date).toBe('2026-12-25');
  });

  it('adds days to dates, across month ends, leap years and clock changes', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2028-02-28', 2)).toBe('2028-03-01');
    expect(addDays('2027-03-13', 1)).toBe('2027-03-14');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(weekdayOf('2026-12-22')).toBe('tue');
    expect(weekdayOf('2027-03-14')).toBe('sun');
  });

  it('knows the offset of a zone at a moment', () => {
    expect(offsetAt('America/New_York', new Date('2027-01-01T12:00:00Z'))).toBe(-5 * 3_600_000);
    expect(offsetAt('America/New_York', new Date('2027-07-01T12:00:00Z'))).toBe(-4 * 3_600_000);
  });
});
