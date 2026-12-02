import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { GroupDoc, RecurringDoc } from '../types/models';

const { useRecurring, generate } = vi.hoisted(() => ({
  useRecurring: vi.fn(),
  generate: vi.fn().mockResolvedValue(1),
}));
vi.mock('./useRecurring', () => ({ useRecurring: (...a: unknown[]) => useRecurring(...a) }));
vi.mock('../lib/recurrenceWrite', () => ({ generateDueOccurrences: (...a: unknown[]) => generate(...a) }));
vi.mock('../lib/month', () => ({ dayKey: () => '2026-06-10' }));

import { useRecurringGeneration } from './useRecurringGeneration';

const group = { id: 'g1' } as GroupDoc;
const rec = (id: string, nextDue: string) => ({ id, groupId: 'g1', nextDue }) as RecurringDoc;

beforeEach(() => {
  vi.clearAllMocks();
  generate.mockResolvedValue(1);
});

describe('useRecurringGeneration', () => {
  it('adds what is due and skips what is not', () => {
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-10'), rec('b', '2026-06-11')], loading: false });
    renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0].id).toBe('a');
    expect(generate.mock.calls[0][2]).toBe('u1');
  });

  it('waits until the recurrences have loaded', () => {
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-01')], loading: true });
    renderHook(() => useRecurringGeneration(group, 'u1'));
    expect(generate).not.toHaveBeenCalled();
  });

  it('never runs for a trip', () => {
    useRecurring.mockReturnValue({ items: [], loading: false });
    renderHook(() => useRecurringGeneration({ id: 't1', kind: 'trip' } as GroupDoc, 'u1'));
    expect(useRecurring).toHaveBeenCalledWith(null);
  });

  it('does not start a second run for a recurrence while one is under way, even once its date moves on', () => {
    generate.mockReturnValue(new Promise(() => {}));
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-01')], loading: false });
    const { rerender } = renderHook(() => useRecurringGeneration(group, 'u1'));
    // The first batch landed, so the snapshot shows the next date.
    useRecurring.mockReturnValue({ items: [rec('a', '2026-06-08')], loading: false });
    rerender();
    expect(generate).toHaveBeenCalledTimes(1);
  });
});
