import { useEffect, useRef, useState } from 'react';
import { useRecurring } from './useRecurring';
import { useToday } from './useToday';
import { catchUpRecurring } from '../lib/recurrenceWrite';
import type { GroupDoc } from '../types/models';

/** Retries after a failed run: after 1 minute, then 2, 4 and 8, then every 15. */
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 15 * 60_000;

/**
 * Adds the expenses a household's recurrences have come due for. There is no
 * server to do it on the day, so it happens while a member has the app open: on
 * opening, when a new day starts, when the app comes back to the foreground or
 * back online, and whenever a recurrence changes. A recurrence that was missed
 * catches up, one expense per missed date. A run that failed for want of a
 * connection is tried again on a backing-off timer; one the rules refused
 * isn't, as retrying can't help, and waits for one of the moments above.
 */
export function useRecurringGeneration(group: GroupDoc | null, uid: string | undefined): void {
  const household = group && group.kind !== 'trip' ? group.id : null;
  const { items, loading } = useRecurring(household);
  // The recurrences don't change when their day comes, so without the clock
  // nothing would run until someone edited one.
  const { today, wake } = useToday();
  const [retry, setRetry] = useState(0);
  // The one pending retry and the wait before the next. A failed run writes
  // nothing, so no snapshot would run the effect again.
  const backoff = useRef<{ timer?: ReturnType<typeof setTimeout>; delay: number; live: boolean }>({
    delay: RETRY_FIRST_MS,
    live: false,
  });
  const active = Boolean(household && uid && !loading);

  useEffect(() => {
    const b = backoff.current;
    b.live = true;
    return () => {
      b.live = false;
      clearTimeout(b.timer);
      b.timer = undefined;
    };
  }, []);

  useEffect(() => {
    if (!active || !uid) return;
    for (const rec of items) {
      if (rec.nextDue > today) continue;
      // One run per recurrence at a time; a call while one is under way joins it.
      void catchUpRecurring(rec, today, uid).then((r) => {
        const b = backoff.current;
        if (!r.failed) {
          b.delay = RETRY_FIRST_MS;
          return;
        }
        if (r.refused || !b.live || b.timer !== undefined) return;
        b.timer = setTimeout(() => {
          b.timer = undefined;
          setRetry((n) => n + 1);
        }, b.delay);
        b.delay = Math.min(b.delay * 2, RETRY_MAX_MS);
      });
    }
  }, [active, uid, items, today, wake, retry]);
}
