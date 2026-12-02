/** How often a recurring expense is added. */
export type RecurrencePeriod = 'weekly' | 'fortnightly' | 'monthly';

export const RECURRENCE_PERIODS: { value: RecurrencePeriod; label: string }[] = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'fortnightly', label: 'Fortnightly' },
  { value: 'monthly', label: 'Monthly' },
];

/** Most occurrences added in one catch-up run; any more due are added the next time the app opens. */
export const MAX_CATCH_UP = 31;

export function isRecurrencePeriod(v: unknown): v is RecurrencePeriod {
  return v === 'weekly' || v === 'fortnightly' || v === 'monthly';
}

export function periodLabel(period: RecurrencePeriod): string {
  return RECURRENCE_PERIODS.find((p) => p.value === period)?.label ?? period;
}

// 'YYYY-MM-DD' arithmetic in UTC, so a time zone or daylight saving never shifts a day.
function parse(day: string): { y: number; m: number; d: number } {
  const [y, m, d] = day.split('-').map(Number);
  return { y, m, d };
}

function fmt(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * The date after `day` in this period. `anchorDay` is the day of the month the
 * recurrence started on: a monthly one clamps to a short month's end, then
 * returns to the anchor (31 Jan, 28 Feb, 31 Mar).
 */
export function addPeriod(day: string, period: RecurrencePeriod, anchorDay: number): string {
  const { y, m, d } = parse(day);
  if (period === 'monthly') {
    const ny = m === 12 ? y + 1 : y;
    const nm = m === 12 ? 1 : m + 1;
    const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
    return fmt(ny, nm, Math.min(anchorDay, last));
  }
  const t = new Date(Date.UTC(y, m - 1, d + (period === 'weekly' ? 7 : 14)));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/**
 * Every date from `nextDue` up to and including `today` (at most MAX_CATCH_UP),
 * and the next date still to come. Dates are 'YYYY-MM-DD'.
 */
export function dueOccurrences(
  nextDue: string,
  period: RecurrencePeriod,
  anchorDay: number,
  today: string,
): { dates: string[]; nextDue: string } {
  const dates: string[] = [];
  let next = nextDue;
  while (next <= today && dates.length < MAX_CATCH_UP) {
    dates.push(next);
    next = addPeriod(next, period, anchorDay);
  }
  return { dates, nextDue: next };
}
