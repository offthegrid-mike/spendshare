import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { GroupDoc, RecurringDoc } from '../types/models';

// The real clock (useToday) with fake timers: the app is opened the day before
// a recurrence is due and left open, and the recurrences never change.
const { useRecurring, catchUp } = vi.hoisted(() => ({ useRecurring: vi.fn(), catchUp: vi.fn() }));
vi.mock('./useRecurring', () => ({ useRecurring: (...a: unknown[]) => useRecurring(...a) }));
vi.mock('../lib/recurrenceWrite', () => ({ catchUpRecurring: (...a: unknown[]) => catchUp(...a) }));

import { useRecurringGeneration } from './useRecurringGeneration';

const group = { id: 'g1' } as GroupDoc;
const items = [{ id: 'rent', groupId: 'g1', nextDue: '2026-12-19' }] as RecurringDoc[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 18, 22)); // 18 December, 22:00
  catchUp.mockResolvedValue({ added: 1, failed: false });
  useRecurring.mockReturnValue({ items, loading: false });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('useRecurringGeneration with the real clock', () => {
  it('adds a recurrence on its day in an app left open overnight', () => {
    renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(catchUp).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(2 * 60 * 60_000 + 60_000); // past midnight
    });
    expect(catchUp).toHaveBeenCalledTimes(1);
    expect(catchUp.mock.calls[0][1]).toBe('2026-12-19');
  });

  it('adds it when a backgrounded app is brought back on a later day', () => {
    renderHook(() => useRecurringGeneration(group, 'u1'));

    act(() => {
      // Suspended overnight: no timer ran, the clock jumped.
      vi.setSystemTime(new Date(2026, 11, 20, 8));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(catchUp).toHaveBeenCalledTimes(1);
    expect(catchUp.mock.calls[0][1]).toBe('2026-12-20');
  });
});
