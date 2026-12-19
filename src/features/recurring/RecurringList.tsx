import { useState } from 'react';
import { Link } from 'react-router-dom';
import { History, Plus, Repeat } from 'lucide-react';
import { useRecurring } from '../../hooks/useRecurring';
import { useToday } from '../../hooks/useToday';
import { catchUpRecurring, removeRecurring } from '../../lib/recurrenceWrite';
import { periodLabel } from '../../lib/recurrence';
import { formatMoney } from '../../lib/money';
import { paths } from '../../lib/paths';
import ConfirmDialog from '../../components/ConfirmDialog';
import LoadingButton from '../../components/LoadingButton';
import type { GroupDoc, RecurringDoc } from '../../types/models';

function shortDate(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function RecurringList({ group, uid }: { group: GroupDoc; uid: string }) {
  const { items, loading } = useRecurring(group.id);
  const { today } = useToday();
  const [removing, setRemoving] = useState<RecurringDoc | null>(null);
  const [error, setError] = useState('');
  const [catchingUp, setCatchingUp] = useState(false);
  const [caughtUp, setCaughtUp] = useState('');

  /** Adds every date a recurrence has missed, up to today. */
  async function addMissed() {
    setError('');
    setCaughtUp('');
    const due = items.filter((r) => r.nextDue <= today);
    if (due.length === 0) {
      setCaughtUp('Nothing missed: every recurring expense is up to date.');
      return;
    }
    setCatchingUp(true);
    const results = await Promise.all(due.map((r) => catchUpRecurring(r, today, uid)));
    setCatchingUp(false);
    const added = results.reduce((n, r) => n + r.added, 0);
    const addedText = `Added ${added} missed ${added === 1 ? 'expense' : 'expenses'}`;
    // Refused by the rules: trying again won't help, an edit will.
    const refused = due.filter((_, i) => results[i].refused).map((r) => `“${r.shopName}”`);
    const unreachable = results.some((r) => r.failed && !r.refused);
    if (refused.length > 0 || unreachable) {
      const messages: string[] = [];
      if (unreachable) {
        messages.push(
          added > 0
            ? `${addedText}, but some could not be added. Check your connection and try again.`
            : 'Could not add the missed expenses. Check your connection and try again.',
        );
      } else if (added > 0) {
        messages.push(`${addedText}.`);
      }
      if (refused.length > 0) {
        const one = refused.length === 1;
        messages.push(
          `${refused.join(', ')} can't be added as ${one ? 'it is' : 'they are'}: edit ${one ? 'it' : 'them'} and check who pays, as they may have left the household.`,
        );
      }
      setError(messages.join(' '));
    } else {
      setCaughtUp(added > 0 ? `${addedText}.` : 'Nothing missed: every recurring expense is up to date.');
    }
  }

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
        Each one adds an expense on its date, while someone has the app open. A date missed while nobody had it
        open is added the next time someone does, or now with Add missed.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <LoadingButton
          loading={catchingUp}
          loadingText="Adding…"
          onClick={() => void addMissed()}
          className="btn-outline inline-flex h-9 items-center gap-1.5 px-3 text-sm"
        >
          <History size={16} aria-hidden="true" /> Add missed
        </LoadingButton>
        {caughtUp && <p role="status" className="text-sm text-ink-muted">{caughtUp}</p>}
      </div>
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
      <div className="card overflow-hidden">
        <ul className="divide-y divide-line">
          {items.length === 0 && <li className="px-4 py-3 text-sm text-ink-muted">No recurring expenses yet.</li>}
          {items.map((rec) => (
            <li key={rec.id} className="flex items-center gap-3 px-4 py-3">
              <Repeat size={18} className="shrink-0 text-accent-ink" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink">{rec.shopName}</p>
                <p className={`text-xs ${rec.nextDue <= today ? 'font-medium text-warning' : 'text-ink-muted'}`}>
                  {periodLabel(rec.period)} · {formatMoney(rec.total, group.currency)} · {rec.nextDue <= today ? 'due' : 'next'}{' '}
                  {shortDate(rec.nextDue)}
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
