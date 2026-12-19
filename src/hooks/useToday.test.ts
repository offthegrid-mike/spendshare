import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useToday } from './useToday';

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 18, 23, 58)); // 18 December 2026, 23:58
  setVisibility('visible');
});

afterEach(() => {
  vi.useRealTimers();
  setVisibility('visible');
});

describe('useToday', () => {
  it('starts at the local date', () => {
    const { result } = renderHook(() => useToday());
    expect(result.current.today).toBe('2026-12-18');
  });

  it('moves on to the next day past midnight while the app stays open', () => {
    const { result } = renderHook(() => useToday());
    const before = result.current.wake;

    act(() => {
      vi.advanceTimersByTime(3 * 60_000);
    });
    expect(result.current.today).toBe('2026-12-19');
    expect(result.current.wake).toBeGreaterThan(before);
  });

  it('keeps the same value while the day has not changed', () => {
    vi.setSystemTime(new Date(2026, 11, 18, 9));
    const { result } = renderHook(() => useToday());
    const first = result.current;

    act(() => {
      vi.advanceTimersByTime(5 * 60_000);
    });
    expect(result.current).toBe(first);
  });

  it('catches up on the day when the app comes back from the background', () => {
    const { result } = renderHook(() => useToday());

    // A phone's home-screen app is suspended, not closed: its timers don't run.
    act(() => {
      vi.setSystemTime(new Date(2026, 11, 20, 8));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.today).toBe('2026-12-20');
  });

  it('wakes when the app comes back, even on the same day, so a failed run is tried again', () => {
    vi.setSystemTime(new Date(2026, 11, 18, 9));
    const { result } = renderHook(() => useToday());
    const before = result.current.wake;

    act(() => {
      setVisibility('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.wake).toBe(before);

    act(() => {
      setVisibility('visible');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.today).toBe('2026-12-18');
    expect(result.current.wake).toBe(before + 1);
  });

  it('wakes when the device is back online', () => {
    vi.setSystemTime(new Date(2026, 11, 18, 9));
    const { result } = renderHook(() => useToday());
    const before = result.current.wake;

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(result.current.wake).toBe(before + 1);
  });

  it('stops listening once unmounted', () => {
    const removeDoc = vi.spyOn(document, 'removeEventListener');
    const removeWin = vi.spyOn(window, 'removeEventListener');
    const { unmount } = renderHook(() => useToday());
    unmount();
    expect(removeDoc).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(removeWin).toHaveBeenCalledWith('online', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    removeDoc.mockRestore();
    removeWin.mockRestore();
  });
});
