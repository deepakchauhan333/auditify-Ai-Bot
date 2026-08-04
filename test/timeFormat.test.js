import { describe, it, expect } from 'vitest';
import { parseTime, fmt } from '../public/js/util.js';

/**
 * SQLite writes `datetime('now')` as `YYYY-MM-DD HH:MM:SS` in UTC with no zone
 * marker, and browsers parse that shape as *local* time. Every scan's created_at
 * therefore read as the timezone offset older than it was — five and a half
 * hours where this was reported from, which files a 04:00 scan under yesterday.
 * Day grouping makes that visible, so this pins the parse.
 */
describe('parseTime', () => {
  it('reads a bare SQLite timestamp as UTC, not as local time', () => {
    expect(parseTime('2026-08-04 12:00:00').toISOString()).toBe('2026-08-04T12:00:00.000Z');
    expect(parseTime('2026-08-04 12:00').toISOString()).toBe('2026-08-04T12:00:00.000Z');
  });

  it('leaves an explicit zone alone', () => {
    // started_at and finished_at are written by JS as full ISO strings.
    expect(parseTime('2026-08-04T12:00:00.000Z').toISOString()).toBe('2026-08-04T12:00:00.000Z');
    expect(parseTime('2026-08-04T12:00:00+05:30').toISOString()).toBe('2026-08-04T06:30:00.000Z');
  });

  it('returns null for anything unparseable rather than an Invalid Date', () => {
    for (const value of [null, undefined, '', 'not a date']) expect(parseTime(value)).toBeNull();
  });
});

describe('day grouping', () => {
  const iso = date => date.toISOString();
  const daysAgo = count => new Date(Date.now() - count * 86400000);

  it('labels today and yesterday by name', () => {
    expect(fmt.dayLabel(iso(new Date()))).toBe('Today');
    expect(fmt.dayLabel(iso(daysAgo(1)))).toBe('Yesterday');
  });

  it('gives two scans in the same local day the same key', () => {
    const day = new Date();
    day.setHours(9, 15, 0, 0);
    const later = new Date(day);
    later.setHours(21, 45, 0, 0);
    expect(fmt.dayKey(iso(day))).toBe(fmt.dayKey(iso(later)));
    expect(fmt.time(iso(day))).toBe('09:15');
    expect(fmt.time(iso(later))).toBe('21:45');
  });

  it('keys off the local day, so a UTC timestamp is not filed under the wrong date', () => {
    const local = new Date();
    local.setHours(2, 30, 0, 0);
    const expected = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
    // The same instant, written the way SQLite stores it.
    const sqlite = local.toISOString().replace('T', ' ').slice(0, 19);
    expect(fmt.dayKey(sqlite)).toBe(expected);
  });

  it('says so rather than guessing when there is no timestamp', () => {
    expect(fmt.dayLabel(null)).toBe('Unknown date');
    expect(fmt.dayKey(null)).toBe('unknown');
    expect(fmt.time(null)).toBe('—');
    expect(fmt.relative(null)).toBe('—');
    expect(fmt.date(null)).toBe('—');
  });
});
