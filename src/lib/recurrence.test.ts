import { describe, it, expect } from 'vitest';
import { addPeriod, dueOccurrences, MAX_CATCH_UP, periodLabel, isRecurrencePeriod } from './recurrence';

describe('addPeriod', () => {
  it('adds 7 days for weekly, across a month end', () => {
    expect(addPeriod('2026-01-28', 'weekly', 28)).toBe('2026-02-04');
  });
  it('adds 14 days for fortnightly, across a year end', () => {
    expect(addPeriod('2026-12-25', 'fortnightly', 25)).toBe('2027-01-08');
  });
  it('adds a month, keeping the day', () => {
    expect(addPeriod('2026-03-15', 'monthly', 15)).toBe('2026-04-15');
  });
  it('rolls December into January', () => {
    expect(addPeriod('2026-12-10', 'monthly', 10)).toBe('2027-01-10');
  });
  it('clamps to a short month, then returns to the anchor day', () => {
    const feb = addPeriod('2026-01-31', 'monthly', 31);
    expect(feb).toBe('2026-02-28');
    expect(addPeriod(feb, 'monthly', 31)).toBe('2026-03-31');
  });
  it('clamps to 29 February in a leap year', () => {
    expect(addPeriod('2028-01-30', 'monthly', 30)).toBe('2028-02-29');
  });
});

describe('dueOccurrences', () => {
  it('has nothing due before the next date', () => {
    expect(dueOccurrences('2026-06-10', 'weekly', 10, '2026-06-09')).toEqual({ dates: [], nextDue: '2026-06-10' });
  });
  it('is due on the day itself', () => {
    expect(dueOccurrences('2026-06-10', 'weekly', 10, '2026-06-10')).toEqual({
      dates: ['2026-06-10'],
      nextDue: '2026-06-17',
    });
  });
  it('catches up every missed date', () => {
    expect(dueOccurrences('2026-06-01', 'weekly', 1, '2026-06-20')).toEqual({
      dates: ['2026-06-01', '2026-06-08', '2026-06-15'],
      nextDue: '2026-06-22',
    });
  });
  it('catches up monthly dates from a short month', () => {
    expect(dueOccurrences('2026-01-31', 'monthly', 31, '2026-03-31').dates).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ]);
  });
  it('stops at the catch-up limit and leaves the rest for the next run', () => {
    const r = dueOccurrences('2020-01-01', 'weekly', 1, '2026-01-01');
    expect(r.dates).toHaveLength(MAX_CATCH_UP);
    expect(r.nextDue).toBe(addPeriod(r.dates[MAX_CATCH_UP - 1], 'weekly', 1));
    expect(r.nextDue <= '2026-01-01').toBe(true);
  });
});

describe('labels and guards', () => {
  it('labels each period', () => {
    expect(periodLabel('weekly')).toBe('Weekly');
    expect(periodLabel('fortnightly')).toBe('Fortnightly');
    expect(periodLabel('monthly')).toBe('Monthly');
  });
  it('recognises only the three periods', () => {
    expect(isRecurrencePeriod('weekly')).toBe(true);
    expect(isRecurrencePeriod('yearly')).toBe(false);
    expect(isRecurrencePeriod(undefined)).toBe(false);
  });
});
