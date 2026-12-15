import { describe, expect, it } from 'vitest';
import { clock, when } from './format.ts';

// Local times, so that the day boundaries match the time zone the tests run in.
const now = new Date(2026, 11, 16, 9, 0).getTime(); // Wednesday, December 16, 2026

describe('when', () => {
  it('shows only the time for a time earlier today', () => {
    const at = new Date(2026, 11, 16, 0, 5).getTime();
    expect(when(at, now)).toBe(clock(at));
  });

  it('adds the weekday for a time in the last six days', () => {
    const yesterday = new Date(2026, 11, 15, 20, 37).getTime();
    expect(when(yesterday, now)).toBe(`Tue ${clock(yesterday)}`);
    const sixDays = new Date(2026, 11, 10, 8, 0).getTime();
    expect(when(sixDays, now)).toBe(`Thu ${clock(sixDays)}`);
  });

  it('adds the weekday, month and day for a time a week ago or more', () => {
    const week = new Date(2026, 11, 9, 23, 59).getTime();
    expect(when(week, now)).toBe(`Wed Dec 9th ${clock(week)}`);
    const october = new Date(2026, 9, 8, 20, 37).getTime();
    expect(when(october, now)).toBe(`Thu Oct 8th ${clock(october)}`);
  });

  it('uses the right ordinal for each day of the month', () => {
    const day = (date: number) => when(new Date(2026, 9, date, 12, 0).getTime(), now).split(' ')[2];
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(day)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '31st',
    ]);
  });

  it('adds the year for a time in another year', () => {
    const last = new Date(2025, 9, 8, 20, 37).getTime();
    expect(when(last, now)).toBe(`Wed Oct 8th 2025 ${clock(last)}`);
  });

  it('treats a time later than now, as from a clock that is ahead, as today', () => {
    const ahead = new Date(2026, 11, 16, 9, 2).getTime();
    expect(when(ahead, now)).toBe(clock(ahead));
  });
});
