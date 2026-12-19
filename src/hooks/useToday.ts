import { useEffect, useState } from 'react';
import { dayKey } from '../lib/month';

const TICK_MS = 60_000;

export interface Today {
  /** The local day, 'YYYY-MM-DD'. */
  today: string;
  /**
   * Goes up each time it is worth looking for due work again: the day has
   * changed, the app has come back to the foreground, or the device is back
   * online. Put it in an effect's dependencies to run the effect again then.
   */
  wake: number;
}

/**
 * The local day, kept current while the app stays open. An installed app on a
 * phone is suspended in the background rather than closed, and keeps its
 * state when it comes back, so nothing else would notice that a new day has
 * started. It checks every minute, and again when the app becomes visible,
 * because a backgrounded app's timers are throttled or paused. The same
 * object is returned until something changes, so consumers don't re-render
 * every minute.
 */
export function useToday(): Today {
  const [state, setState] = useState<Today>(() => ({ today: dayKey(new Date()), wake: 0 }));

  useEffect(() => {
    // `always`: wake even on the same day, so a run that failed is tried again.
    function check(always: boolean) {
      const today = dayKey(new Date());
      setState((prev) => (always || prev.today !== today ? { today, wake: prev.wake + 1 } : prev));
    }
    const onTick = () => check(false);
    const onVisible = () => {
      if (document.visibilityState === 'visible') check(true);
    };
    const onOnline = () => check(true);

    const timer = setInterval(onTick, TICK_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  return state;
}
