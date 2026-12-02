import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RecurringDoc } from '../types/models';

const { batchSet, batchUpdate, commit, deleteDoc, setDoc } = vi.hoisted(() => ({
  batchSet: vi.fn(),
  batchUpdate: vi.fn(),
  commit: vi.fn().mockResolvedValue(undefined),
  deleteDoc: vi.fn().mockResolvedValue(undefined),
  setDoc: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('firebase/firestore', () => ({
  writeBatch: () => ({ set: batchSet, update: batchUpdate, commit }),
  doc: (col: { path: string }, id?: string) => ({ path: `${col.path}/${id ?? 'new'}`, id: id ?? 'new' }),
  serverTimestamp: () => 'TS',
  Timestamp: { fromDate: (d: Date) => ({ date: d }) },
  setDoc: (...a: unknown[]) => setDoc(...a),
  deleteDoc: (...a: unknown[]) => deleteDoc(...a),
}));
vi.mock('./firebase', () => ({ db: {} }));
vi.mock('./converters', () => ({
  expensesCol: (g: string) => ({ path: `groups/${g}/expenses` }),
  itemsCol: (g: string, e: string) => ({ path: `groups/${g}/expenses/${e}/items` }),
  recurringCol: (g: string) => ({ path: `groups/${g}/recurring` }),
}));

import { generateDueOccurrences, occurrenceExpenseId, saveRecurring, removeRecurring } from './recurrenceWrite';

const rec: RecurringDoc = {
  id: 'r1', groupId: 'g1', shopName: 'Landlord', payerUid: 'u1', period: 'weekly',
  startDate: '2026-06-01', nextDue: '2026-06-01',
  items: [{ name: 'Rent', categoryId: 'c1', category: 'Housing', amount: 30000, unitAmount: 30000, quantity: 1, shared: true }],
  total: 30000, createdByUid: 'u1', createdAt: 'x' as never, updatedAt: 'x' as never,
};

beforeEach(() => vi.clearAllMocks());

describe('generateDueOccurrences', () => {
  it('adds nothing when nothing is due', async () => {
    expect(await generateDueOccurrences(rec, '2026-05-31', 'u2')).toBe(0);
    expect(commit).not.toHaveBeenCalled();
  });

  it('adds one expense, its items and the new next date per due date', async () => {
    expect(await generateDueOccurrences(rec, '2026-06-08', 'u2')).toBe(2);
    expect(commit).toHaveBeenCalledTimes(2);
    const expenses = batchSet.mock.calls.filter(([ref]) => ref.path.endsWith(`/${occurrenceExpenseId('r1', '2026-06-01')}`));
    expect(expenses).toHaveLength(1);
    const [, data] = expenses[0];
    expect(data).toMatchObject({ groupId: 'g1', month: '2026-06', shopName: 'Landlord', payerUid: 'u1', total: 30000, itemCount: 1, createdByUid: 'u2' });
    const items = batchSet.mock.calls.filter(([ref]) => ref.path.includes('/items/'));
    expect(items[0][1]).toMatchObject({ expenseId: occurrenceExpenseId('r1', '2026-06-01'), name: 'Rent', amount: 30000, shared: true, payerUid: 'u1', month: '2026-06' });
    expect(batchUpdate.mock.calls.map(([, d]) => d.nextDue)).toEqual(['2026-06-08', '2026-06-15']);
  });

  it('keeps the month of each occurrence', async () => {
    await generateDueOccurrences({ ...rec, period: 'monthly', startDate: '2026-01-31', nextDue: '2026-01-31' }, '2026-03-01', 'u1');
    const months = batchSet.mock.calls.filter(([ref]) => ref.path.includes('/expenses/') && !ref.path.includes('/items/')).map(([, d]) => d.month);
    expect(months).toEqual(['2026-01', '2026-02']);
  });

  it('stops at the first failed batch and reports what was added', async () => {
    commit.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    expect(await generateDueOccurrences(rec, '2026-06-15', 'u2')).toBe(1);
  });
});

describe('saveRecurring / removeRecurring', () => {
  it('saves a recurrence with its total and next date', async () => {
    const id = await saveRecurring('g1', 'u1', null, {
      shopName: ' Gym ', payerUid: 'u1', period: 'monthly', nextDue: '2026-07-31', items: rec.items,
    });
    expect(id).toBe('new');
    const [, data] = setDoc.mock.calls[0];
    expect(data).toMatchObject({ shopName: 'Gym', period: 'monthly', startDate: '2026-07-31', nextDue: '2026-07-31', total: 30000, createdByUid: 'u1' });
  });

  it('on amend keeps the author, and re-anchors only when the date moved', async () => {
    await saveRecurring('g1', 'u9', rec, { shopName: 'Landlord', payerUid: 'u1', period: 'weekly', nextDue: '2026-06-01', items: rec.items });
    expect(setDoc.mock.calls[0][1]).toMatchObject({ createdByUid: 'u1', startDate: '2026-06-01' });
    await saveRecurring('g1', 'u9', rec, { shopName: 'Landlord', payerUid: 'u1', period: 'weekly', nextDue: '2026-06-10', items: rec.items });
    expect(setDoc.mock.calls[1][1]).toMatchObject({ startDate: '2026-06-10', nextDue: '2026-06-10' });
  });

  it('removes only the recurrence', async () => {
    await removeRecurring('g1', 'r1');
    expect(deleteDoc).toHaveBeenCalledWith({ path: 'groups/g1/recurring/r1', id: 'r1' });
  });
});
