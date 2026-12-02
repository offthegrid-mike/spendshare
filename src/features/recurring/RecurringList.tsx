import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Repeat } from 'lucide-react';
import { useRecurring } from '../../hooks/useRecurring';
import { removeRecurring } from '../../lib/recurrenceWrite';
import { periodLabel } from '../../lib/recurrence';
import { formatMoney } from '../../lib/money';
import { paths } from '../../lib/paths';
import ConfirmDialog from '../../components/ConfirmDialog';
import type { GroupDoc, RecurringDoc } from '../../types/models';

function shortDate(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function RecurringList({ group }: { group: GroupDoc }) {
  const { items, loading } = useRecurring(group.id);
  const [removing, setRemoving] = useState<RecurringDoc | null>(null);
  const [error, setError] = useState('');

  async function confirmRemove() {
    if (!removing) return;
    const target = removing;
    setRemoving(null);
    setError('');
    try {
      await removeRecurring(group.id, target.id);
    } catch {
      setError('Failed to remove the recurring expense.');
    }
  }

  if (loading) return <div className="p-4 text-ink-muted">Loading…</div>;

  return (
    <div className="mx-auto max-w-lg space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold tracking-tight text-ink">Recurring</h2>
        <Link to={paths.newRecurring} className="btn-primary inline-flex h-9 items-center gap-1 px-3 text-sm">
          <Plus size={16} aria-hidden="true" /> Add
        </Link>
      </div>
      <p className="text-sm text-ink-muted">
        Each one adds an expense on its date. They&apos;re added when someone opens the app, so a missed date
        is added the next time.
      </p>
      {error && <p className="text-sm text-negative">{error}</p>}
      <div className="card overflow-hidden">
        <ul className="divide-y divide-line">
          {items.length === 0 && <li className="px-4 py-3 text-sm text-ink-muted">No recurring expenses yet.</li>}
          {items.map((rec) => (
            <li key={rec.id} className="flex items-center gap-3 px-4 py-3">
              <Repeat size={18} className="shrink-0 text-accent-ink" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink">{rec.shopName}</p>
                <p className="text-xs text-ink-muted">
                  {periodLabel(rec.period)} · {formatMoney(rec.total, group.currency)} · next {shortDate(rec.nextDue)}
                </p>
              </div>
              <Link to={paths.editRecurring(rec.id)} className="btn-outline h-8 px-3 text-xs" aria-label={`Edit ${rec.shopName}`}>
                Edit
              </Link>
              <button
                type="button"
                onClick={() => setRemoving(rec)}
                className="btn-outline h-8 px-3 text-xs"
                aria-label={`Remove ${rec.shopName}`}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      </div>
      <ConfirmDialog
        open={removing !== null}
        title="Remove recurring expense?"
        message={`“${removing?.shopName ?? ''}” will stop being added. Expenses it already added stay.`}
        confirmLabel="Remove"
        onConfirm={() => void confirmRemove()}
        onCancel={() => setRemoving(null)}
      />
    </div>
  );
}
