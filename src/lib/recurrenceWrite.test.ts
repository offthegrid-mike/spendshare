import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RecurringDoc } from '../types/models';

// A fake transaction over one recurrence doc that the test can change between reads.
const h = vi.hoisted(() => ({
  current: null as unknown,
  txSet: vi.fn(),
  txUpdate: vi.fn(),
  fail: null as null | Error,
  // A transaction that never answers, like a stalled connection.
  hang: false,
  deleteDoc: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('firebase/firestore', () => ({
  runTransaction: async (_db: unknown, fn: (tx: unknown) => Promise<unknown>) => {
    if (h.fail) throw h.fail;
    if (h.hang) return new Promise(() => {});
    return fn({
      get: async () => ({ exists: () => h.current !== null, data: () => h.current }),
      set: h.txSet,
      update: (ref: unknown, data: Record<string, unknown>) => {
        h.txUpdate(ref, data);
        // The write lands, so the next transaction sees the new next date.
        if (data.nextDue && h.current) h.current = { ...(h.current as object), ...data };
      },
    });
  },
  doc: (col: { path: string }, id?: string) => ({ path: `${col.path}/${id ?? 'new'}`, id: id ?? 'new' }),
  serverTimestamp: () => 'TS',
  Timestamp: { fromDate: (d: Date) => ({ date: d }) },
  deleteDoc: (...a: unknown[]) => h.deleteDoc(...a),
}));
vi.mock('./firebase', () => ({ db: {} }));
vi.mock('./converters', () => ({
  expensesCol: (g: string) => ({ path: `groups/${g}/expenses` }),
  itemsCol: (g: string, e: string) => ({ path: `groups/${g}/expenses/${e}/items` }),
  recurringCol: (g: string) => ({ path: `groups/${g}/recurring` }),
}));

import {
  catchUpRecurring, generateDueOccurrences, occurrenceExpenseId, saveRecurring, removeRecurring, TX_TIMEOUT_MS,
} from './recurrenceWrite';
import { MAX_CATCH_UP } from './recurrence';

const rec: RecurringDoc = {
  id: 'r1', groupId: 'g1', shopName: 'Landlord', payerUid: 'u1', period: 'weekly',
  startDate: '2026-06-01', nextDue: '2026-06-01',
  items: [{ name: 'Rent', categoryId: 'c1', category: 'Housing', amount: 30000, unitAmount: 30000, quantity: 1, shared: true }],
  total: 30000, createdByUid: 'u1', createdAt: 'x' as never, updatedAt: 'x' as never,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.fail = null;
  h.hang = false;
  h.current = { ...rec };
});

afterEach(() => {
  vi.useRealTimers();
});

const expensesAdded = () => h.txSet.mock.calls.filter(([ref]) => !ref.path.includes('/items/'));

describe('generateDueOccurrences', () => {
  it('adds nothing when nothing is due', async () => {
    expect(await generateDueOccurrences(rec, '2026-05-31', 'u2')).toEqual({ added: 0, failed: false });
    expect(h.txSet).not.toHaveBeenCalled();
  });

  it('adds one expense, its items and the new next date per due date', async () => {
    expect(await generateDueOccurrences(rec, '2026-06-08', 'u2')).toEqual({ added: 2, failed: false });
    const expenses = h.txSet.mock.calls.filter(([ref]) => !ref.path.includes('/items/'));
    expect(expenses.map(([ref]) => ref.id)).toEqual([occurrenceExpenseId('r1', '2026-06-01'), occurrenceExpenseId('r1', '2026-06-08')]);
    expect(expenses[0][1]).toMatchObject({ groupId: 'g1', month: '2026-06', shopName: 'Landlord', payerUid: 'u1', total: 30000, itemCount: 1, createdByUid: 'u2' });
    const items = h.txSet.mock.calls.filter(([ref]) => ref.path.includes('/items/'));
    expect(items[0][1]).toMatchObject({ expenseId: occurrenceExpenseId('r1', '2026-06-01'), name: 'Rent', amount: 30000, shared: true, payerUid: 'u1' });
    expect(h.txUpdate.mock.calls.map(([, d]) => d.nextDue)).toEqual(['2026-06-08', '2026-06-15']);
  });

  it('keeps the month of each occurrence', async () => {
    h.current = { ...rec, period: 'monthly', startDate: '2026-01-31', nextDue: '2026-01-31' };
    await generateDueOccurrences(rec, '2026-03-01', 'u1');
    const months = h.txSet.mock.calls.filter(([ref]) => !ref.path.includes('/items/')).map(([, d]) => d.month);
    expect(months).toEqual(['2026-01', '2026-02']);
  });

  it('works from the recurrence as it is now, not as the caller saw it', async () => {
    // Another device already added 1 June and moved the date on.
    h.current = { ...rec, nextDue: '2026-06-08' };
    expect((await generateDueOccurrences(rec, '2026-06-08', 'u2')).added).toBe(1);
    expect(h.txSet.mock.calls[0][0].id).toBe(occurrenceExpenseId('r1', '2026-06-08'));
  });

  it('adds nothing when the recurrence was removed meanwhile', async () => {
    h.current = null;
    expect(await generateDueOccurrences(rec, '2026-06-08', 'u2')).toEqual({ added: 0, failed: false });
    expect(h.txSet).not.toHaveBeenCalled();
  });

  it('adds at most the catch-up limit in one run', async () => {
    expect((await generateDueOccurrences(rec, '2030-01-01', 'u1')).added).toBe(MAX_CATCH_UP);
  });

  it('reports a failure instead of hiding it, and writes nothing more', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.fail = new Error('denied');
    expect(await generateDueOccurrences(rec, '2026-06-15', 'u2')).toEqual({ added: 0, failed: true });
    expect(h.txSet).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('says when the rules refused it, which trying again won\'t fix', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.fail = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
    expect(await generateDueOccurrences(rec, '2026-06-15', 'u2')).toEqual({ added: 0, failed: true, refused: true });
    expect(await catchUpRecurring(rec, '2026-06-15', 'u2')).toEqual({ added: 0, failed: true, refused: true });
    warn.mockRestore();
  });

  it('gives up on a date whose transaction never answers, so the run ends', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.hang = true;
    const run = generateDueOccurrences(rec, '2026-06-08', 'u1');
    await vi.advanceTimersByTimeAsync(TX_TIMEOUT_MS);
    expect(await run).toEqual({ added: 0, failed: true });
    warn.mockRestore();
  });
});

describe('catchUpRecurring', () => {
  it('adds what is due, like a single run', async () => {
    expect(await catchUpRecurring(rec, '2026-06-08', 'u2')).toEqual({ added: 2, failed: false });
  });

  it('shares a run already under way for the same recurrence instead of starting a second', async () => {
    // The app's own catch-up started; the button is pressed before it has finished.
    const first = catchUpRecurring(rec, '2026-06-08', 'u1');
    const second = catchUpRecurring(rec, '2026-06-08', 'u2');
    expect(second).toBe(first);
    expect(await second).toEqual({ added: 2, failed: false });
    expect(h.txSet.mock.calls.filter(([ref]) => !ref.path.includes('/items/'))).toHaveLength(2);
  });

  it('starts a new run once the last one has finished', async () => {
    await catchUpRecurring(rec, '2026-06-08', 'u1');
    expect(await catchUpRecurring(rec, '2026-06-15', 'u1')).toEqual({ added: 1, failed: false });
  });

  it('covers a later day asked for while it is under way', async () => {
    // Started just before midnight; the new day's tick joins it.
    const first = catchUpRecurring(rec, '2026-06-08', 'u1');
    const second = catchUpRecurring(rec, '2026-06-15', 'u1');
    expect(second).toBe(first);
    expect(await second).toEqual({ added: 3, failed: false });
    expect((h.current as RecurringDoc).nextDue).toBe('2026-06-22');
  });

  it('goes on past the catch-up limit until every due date is added', async () => {
    // Weekly from 1 June 2026: 40 dates up to 1 March 2027, more than one pass adds.
    expect(await catchUpRecurring(rec, '2027-03-01', 'u1')).toEqual({ added: 40, failed: false });
    expect(expensesAdded()).toHaveLength(40);
    expect((h.current as RecurringDoc).nextDue).toBe('2027-03-08');
  });

  it('does not let a run that never answers block the next one', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.hang = true;
    const stalled = catchUpRecurring(rec, '2026-06-08', 'u1');
    await vi.advanceTimersByTimeAsync(TX_TIMEOUT_MS);
    expect(await stalled).toEqual({ added: 0, failed: true });
    h.hang = false;
    expect(await catchUpRecurring(rec, '2026-06-08', 'u1')).toEqual({ added: 2, failed: false });
    warn.mockRestore();
  });

  it('starts a new run after one that failed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.fail = new Error('offline');
    expect(await catchUpRecurring(rec, '2026-06-08', 'u1')).toEqual({ added: 0, failed: true });
    h.fail = null;
    expect(await catchUpRecurring(rec, '2026-06-08', 'u1')).toEqual({ added: 2, failed: false });
    warn.mockRestore();
  });
});

describe('saveRecurring', () => {
  it('saves a new recurrence with its total and first date', async () => {
    const id = await saveRecurring('g1', 'u1', null, {
      shopName: ' Gym ', payerUid: 'u1', period: 'monthly', nextDue: '2026-07-31', items: rec.items,
    });
    expect(id).toBe('new');
    expect(h.txSet.mock.calls[0][1]).toMatchObject({ shopName: 'Gym', period: 'monthly', startDate: '2026-07-31', nextDue: '2026-07-31', total: 30000, createdByUid: 'u1' });
  });

  it('amending without a date keeps the date the recurrence is at now', async () => {
    h.current = { ...rec, nextDue: '2026-07-06' }; // moved on while the form was open
    await saveRecurring('g1', 'u9', rec, { shopName: 'Landlord Ltd', payerUid: 'u1', period: 'weekly', items: rec.items });
    expect(h.txUpdate.mock.calls[0][1]).toMatchObject({ shopName: 'Landlord Ltd', nextDue: '2026-07-06', startDate: '2026-06-01' });
  });

  it('re-anchors when the date moves', async () => {
    await saveRecurring('g1', 'u9', rec, { shopName: 'Landlord', payerUid: 'u1', period: 'weekly', nextDue: '2026-06-10', items: rec.items });
    expect(h.txUpdate.mock.calls[0][1]).toMatchObject({ startDate: '2026-06-10', nextDue: '2026-06-10' });
  });

  it('re-anchors when only the period changes', async () => {
    h.current = { ...rec, nextDue: '2026-01-22', startDate: '2026-01-01' };
    await saveRecurring('g1', 'u9', rec, { shopName: 'Landlord', payerUid: 'u1', period: 'monthly', items: rec.items });
    expect(h.txUpdate.mock.calls[0][1]).toMatchObject({ period: 'monthly', nextDue: '2026-01-22', startDate: '2026-01-22' });
  });

  it('refuses to amend one that was removed', async () => {
    h.current = null;
    await expect(saveRecurring('g1', 'u9', rec, { shopName: 'x', payerUid: 'u1', period: 'weekly', items: rec.items })).rejects.toThrow(/removed/);
  });
});

describe('removeRecurring', () => {
  it('removes only the recurrence', async () => {
    await removeRecurring('g1', 'r1');
    expect(h.deleteDoc).toHaveBeenCalledWith({ path: 'groups/g1/recurring/r1', id: 'r1' });
  });
});
