import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { GroupDoc, RecurringDoc } from '../types/models';

const { useRecurring, catchUp, clock } = vi.hoisted(() => ({
  useRecurring: vi.fn(),
  catchUp: vi.fn(),
  clock: { value: { today: '2026-06-10', wake: 0 } },
}));
vi.mock('./useRecurring', () => ({ useRecurring: (...a: unknown[]) => useRecurring(...a) }));
vi.mock('./useToday', () => ({ useToday: () => clock.value }));
vi.mock('../lib/recurrenceWrite', () => ({ catchUpRecurring: (...a: unknown[]) => catchUp(...a) }));

import { useRecurringGeneration } from './useRecurringGeneration';

const group = { id: 'g1' } as GroupDoc;
const rec = (id: string, nextDue: string) => ({ id, groupId: 'g1', nextDue }) as RecurringDoc;

beforeEach(() => {
  vi.clearAllMocks();
  catchUp.mockResolvedValue({ added: 1, failed: false });
  clock.value = { today: '2026-06-10', wake: 0 };
});

afterEach(() => {
  vi.useRealTimers();
});

const MIN = 60_000;

describe('useRecurringGeneration', () => {
  it('adds what is due and skips what is not', () => {
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-10'), rec('b', '2026-06-11')], loading: false });
    renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(catchUp).toHaveBeenCalledTimes(1);
    expect(catchUp.mock.calls[0][0].id).toBe('a');
    expect(catchUp.mock.calls[0][1]).toBe('2026-06-10');
    expect(catchUp.mock.calls[0][2]).toBe('u1');
  });

  it('adds a recurrence on its day while the app stays open, with no edit to set it off', () => {
    // Opened the day before: nothing is due yet, and the recurrences never change.
    const items = [rec('a', '2026-06-11')];
    useRecurring.mockReturnValue({ items, loading: false });
    const { rerender } = renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(catchUp).not.toHaveBeenCalled();

    clock.value = { today: '2026-06-11', wake: 1 };
    rerender();
    expect(catchUp).toHaveBeenCalledTimes(1);
    expect(catchUp.mock.calls[0][0].id).toBe('a');
    expect(catchUp.mock.calls[0][1]).toBe('2026-06-11');
  });

  it('tries again when the app wakes, after a run that could not add anything', () => {
    catchUp.mockResolvedValue({ added: 0, failed: true });
    const items = [rec('a', '2026-06-01')];
    useRecurring.mockReturnValue({ items, loading: false });
    const { rerender } = renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(catchUp).toHaveBeenCalledTimes(1);

    // Back in the foreground, or back online: same day, same recurrences.
    clock.value = { today: '2026-06-10', wake: 1 };
    rerender();
    expect(catchUp).toHaveBeenCalledTimes(2);
  });

  it('retries a failed run while the app stays open, backing off, without waiting for a wake', async () => {
    vi.useFakeTimers();
    catchUp.mockResolvedValue({ added: 0, failed: true });
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-01')], loading: false });
    renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(catchUp).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(MIN));
    expect(catchUp).toHaveBeenCalledTimes(2);
    // Then two minutes, not one.
    await act(() => vi.advanceTimersByTimeAsync(MIN));
    expect(catchUp).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(MIN));
    expect(catchUp).toHaveBeenCalledTimes(3);
  });

  it('stops retrying once nothing is due', async () => {
    vi.useFakeTimers();
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-01')], loading: false });
    const { rerender } = renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(catchUp).toHaveBeenCalledTimes(1);

    // The run landed and the snapshot shows the next date.
    useRecurring.mockReturnValue({ items: [rec('a', '2026-07-01')], loading: false });
    rerender();
    await act(() => vi.advanceTimersByTimeAsync(60 * MIN));
    expect(catchUp).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not keep retrying a recurrence the rules refuse, until it is edited', async () => {
    vi.useFakeTimers();
    catchUp.mockResolvedValue({ added: 0, failed: true, refused: true });
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-01')], loading: false });
    const { rerender } = renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(catchUp).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(60 * MIN));
    expect(catchUp).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    // Edited (say, a new payer): the snapshot brings a new copy, which is tried.
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-01')], loading: false });
    rerender();
    expect(catchUp).toHaveBeenCalledTimes(2);
  });

  it('tries a refused recurrence again on a new day or when the app wakes, in case it was fixed elsewhere', async () => {
    // Say the payer rejoined: the household changed, the recurrence didn't.
    catchUp.mockResolvedValue({ added: 0, failed: true, refused: true });
    const items = [rec('a', '2026-06-01')];
    useRecurring.mockReturnValue({ items, loading: false });
    const { rerender } = renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(catchUp).toHaveBeenCalledTimes(1);
    await act(async () => {}); // the refusal has come back

    clock.value = { today: '2026-06-10', wake: 1 };
    rerender();
    expect(catchUp).toHaveBeenCalledTimes(2);
    clock.value = { today: '2026-06-11', wake: 2 };
    rerender();
    expect(catchUp).toHaveBeenCalledTimes(3);
  });

  it('keeps one retry timer however many runs fail', async () => {
    vi.useFakeTimers();
    catchUp.mockResolvedValue({ added: 0, failed: true });
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-01'), rec('b', '2026-06-02')], loading: false });
    renderHook(() => useRecurringGeneration(group, 'u1'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(vi.getTimerCount()).toBe(1);
  });

  it('stops its retry timer once unmounted', async () => {
    vi.useFakeTimers();
    catchUp.mockResolvedValue({ added: 0, failed: true });
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-01')], loading: false });
    const { unmount } = renderHook(() => useRecurringGeneration(group, 'u1'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits until the recurrences have loaded', () => {
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-01')], loading: true });
    renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(catchUp).not.toHaveBeenCalled();
  });

  it('never runs for a trip', () => {
    useRecurring.mockReturnValue({ items: [], loading: false });
    renderHook(() => useRecurringGeneration({ id: 't1', kind: 'trip' } as GroupDoc, 'u1'));
    expect(useRecurring).toHaveBeenCalledWith(null);
  });

  it('runs nothing without a signed-in member', () => {
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-01')], loading: false });
    renderHook(() => useRecurringGeneration(group, undefined));
    expect(catchUp).not.toHaveBeenCalled();
  });
});
