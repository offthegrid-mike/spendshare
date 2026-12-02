import { useEffect, useRef } from 'react';
import { useRecurring } from './useRecurring';
import { generateDueOccurrences } from '../lib/recurrenceWrite';
import { dayKey } from '../lib/month';
import type { GroupDoc } from '../types/models';

/**
 * Adds the expenses a household's recurrences have come due for. There is no
 * server to do it on the day, so it happens when a member has the app open; a
 * recurrence that was missed catches up, one expense per missed date.
 */
export function useRecurringGeneration(group: GroupDoc | null, uid: string | undefined): void {
  const household = group && group.kind !== 'trip' ? group.id : null;
  const { items, loading } = useRecurring(household);
  const inFlight = useRef(new Set<string>());

  useEffect(() => {
    if (!household || !uid || loading) return;
    const today = dayKey(new Date());
    for (const rec of items) {
      if (rec.nextDue > today) continue;
      const key = `${rec.id}@${rec.nextDue}`;
      if (inFlight.current.has(key)) continue;
      inFlight.current.add(key);
      void generateDueOccurrences(rec, today, uid).finally(() => inFlight.current.delete(key));
    }
  }, [household, uid, items, loading]);
}
