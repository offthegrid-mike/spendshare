import { useEffect } from 'react';
import { useRecurring } from './useRecurring';
import { useToday } from './useToday';
import { catchUpRecurring } from '../lib/recurrenceWrite';
import type { GroupDoc } from '../types/models';

/**
 * Adds the expenses a household's recurrences have come due for. There is no
 * server to do it on the day, so it happens while a member has the app open: on
 * opening, when a new day starts, and when the app comes back to the
 * foreground or back online (which also retries a run that failed). A
 * recurrence that was missed catches up, one expense per missed date.
 */
export function useRecurringGeneration(group: GroupDoc | null, uid: string | undefined): void {
  const household = group && group.kind !== 'trip' ? group.id : null;
  const { items, loading } = useRecurring(household);
  // The recurrences don't change when their day comes, so without the clock
  // nothing would run until someone edited one.
  const { today, wake } = useToday();

  useEffect(() => {
    if (!household || !uid || loading) return;
    for (const rec of items) {
      // One run per recurrence at a time; a call while one is under way joins it.
      if (rec.nextDue <= today) void catchUpRecurring(rec, today, uid);
    }
  }, [household, uid, items, loading, today, wake]);
}
