import { useEffect, useState } from 'react';
import { useRecurring } from './useRecurring';
import { useToday } from './useToday';
import { catchUpRecurring } from '../lib/recurrenceWrite';
import type { GroupDoc, RecurringDoc } from '../types/models';

/** Retries while something is still due: after 1 minute, then 2, 4 and 8, then every 15. */
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 15 * 60_000;

/**
 * Adds the expenses a household's recurrences have come due for. There is no
 * server to do it on the day, so it happens while a member has the app open: on
 * opening, when a new day starts, and when the app comes back to the
 * foreground or back online. A recurrence that was missed catches up, one
 * expense per missed date. A run that failed (offline, a stalled connection)
 * is tried again on a backing-off timer for as long as anything is still due.
 * One the rules refused waits until it is edited, as retrying can't help.
 */
export function useRecurringGeneration(group: GroupDoc | null, uid: string | undefined): void {
  const household = group && group.kind !== 'trip' ? group.id : null;
  const { items, loading } = useRecurring(household);
  // The recurrences don't change when their day comes, so without the clock
  // nothing would run until someone edited one.
  const { today, wake } = useToday();
  const [retry, setRetry] = useState(0);
  // Refused recurrences, by id, as the snapshot had them: an edit brings a new
  // copy from the snapshot, which is tried again.
  const [refused, setRefused] = useState<ReadonlyMap<string, RecurringDoc>>(new Map());
  const active = Boolean(household && uid && !loading);
  const anyDue = active && items.some((rec) => rec.nextDue <= today && refused.get(rec.id) !== rec);

  useEffect(() => {
    if (!active || !uid) return;
    for (const rec of items) {
      if (rec.nextDue > today || refused.get(rec.id) === rec) continue;
      // One run per recurrence at a time; a call while one is under way joins it.
      void catchUpRecurring(rec, today, uid).then((r) => {
        if (r.refused) setRefused((prev) => new Map(prev).set(rec.id, rec));
      });
    }
  }, [active, uid, items, today, wake, retry, refused]);

  // A failed run writes nothing, so no snapshot would run the effect again.
  useEffect(() => {
    if (!anyDue) return;
    let delay = RETRY_FIRST_MS;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => {
        setRetry((n) => n + 1);
        delay = Math.min(delay * 2, RETRY_MAX_MS);
        schedule();
      }, delay);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [anyDue]);
}
