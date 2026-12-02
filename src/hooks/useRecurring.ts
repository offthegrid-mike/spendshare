import { useEffect, useState } from 'react';
import { onSnapshot, orderBy, query } from 'firebase/firestore';
import { recurringCol } from '../lib/converters';
import type { RecurringDoc } from '../types/models';

/** A group's recurring expenses, soonest first. */
export function useRecurring(gid: string | null) {
  const [items, setItems] = useState<RecurringDoc[]>([]);
  // loading = there is a gid and no snapshot for it yet.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!gid) return;
    return onSnapshot(
      query(recurringCol(gid), orderBy('nextDue', 'asc')),
      (snap) => {
        setItems(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
        setLoadedKey(gid);
      },
      () => setLoadedKey(gid),
    );
  }, [gid]);

  const loading = gid !== null && loadedKey !== gid;
  return { items: gid ? items : [], loading };
}
