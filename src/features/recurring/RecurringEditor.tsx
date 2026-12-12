import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Trash2 } from 'lucide-react';
import { useCategories } from '../../hooks/useCategories';
import { useRecurring } from '../../hooks/useRecurring';
import { removeRecurring, saveRecurring } from '../../lib/recurrenceWrite';
import { RECURRENCE_PERIODS, type RecurrencePeriod } from '../../lib/recurrence';
import { dayKey } from '../../lib/month';
import { plainSigned, toCents } from '../../lib/money';
import { parseQty } from '../expenses/expenseForm';
import { paths } from '../../lib/paths';
import LoadingButton from '../../components/LoadingButton';
import ConfirmDialog from '../../components/ConfirmDialog';
import Select from '../../components/ui/Select';
import Switch from '../../components/ui/Switch';
import DatePicker from '../expenses/DatePicker';
import PayerPicker from '../expenses/PayerPicker';
import type { GroupDoc, RecurringDoc, RecurringItem } from '../../types/models';

interface Line { name: string; categoryId: string; amount: string; quantity: string; shared: boolean }

const blankLine = (categoryId: string): Line => ({ name: '', categoryId, amount: '', quantity: '1', shared: true });

function toLine(it: RecurringItem): Line {
  return { name: it.name, categoryId: it.categoryId, amount: plainSigned(it.unitAmount), quantity: String(it.quantity), shared: it.shared };
}

/** New when `recurringId` is missing; otherwise amends that recurrence. */
export default function RecurringEditor({ group, uid, recurringId }: { group: GroupDoc; uid: string; recurringId?: string }) {
  const { items: all, loading } = useRecurring(group.id);
  const { loading: catsLoading } = useCategories(group.id);
  const existing = recurringId ? (all.find((r) => r.id === recurringId) ?? null) : null;
  // The form picks its default category when it opens, so it waits for them.
  if (catsLoading || (recurringId && loading)) return <div className="p-4 text-ink-muted">Loading…</div>;
  if (recurringId && !existing) return <div className="p-4 text-ink-muted">This recurring expense no longer exists.</div>;
  return <Form key={existing?.id ?? 'new'} group={group} uid={uid} existing={existing} />;
}

function Form({ group, uid, existing }: { group: GroupDoc; uid: string; existing: RecurringDoc | null }) {
  const navigate = useNavigate();
  const { all: allCats, active: cats } = useCategories(group.id);
  const today = dayKey(new Date());
  const defaultCat = cats[0]?.id ?? '';

  const [shopName, setShopName] = useState(existing?.shopName ?? '');
  const [payerUid, setPayerUid] = useState(existing?.payerUid ?? uid);
  const [period, setPeriod] = useState<RecurrencePeriod>(existing?.period ?? 'monthly');
  const [nextDue, setNextDue] = useState(existing?.nextDue ?? today);
  // Only a date the user changed is saved, so an occurrence added while this is open isn't undone.
  const [dateTouched, setDateTouched] = useState(false);
  const [lines, setLines] = useState<Line[]>(existing ? existing.items.map(toLine) : [blankLine(defaultCat)]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  function patch(i: number, change: Partial<Line>) {
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...change } : l)));
  }

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    if (!shopName.trim()) return setError('Enter a name, like the shop or what it is for.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDue)) return setError('Choose a date.');
    // An existing recurrence may keep a date that has passed (it is about to catch up); a new one may not start in the past.
    if (!existing && nextDue < today) return setError('Choose today or a later date.');
    if (cats.length === 0) return setError('Add a category first (More → Categories).');
    if (lines.some((l) => !l.name.trim() || !(Number(l.amount) >= 0) || l.amount.trim() === '')) {
      return setError('Every item needs a name and an amount.');
    }
    const items: RecurringItem[] = lines.map((l) => {
      const unit = toCents(l.amount);
      const q = parseQty(l.quantity);
      // An item may keep a category that has since been archived.
      const categoryId = l.categoryId || defaultCat;
      const cat = allCats.find((c) => c.id === categoryId);
      return { name: l.name.trim(), categoryId, category: cat?.name ?? '', amount: unit * q, unitAmount: unit, quantity: q, shared: l.shared };
    });
    setError('');
    setSaving(true);
    try {
      await saveRecurring(group.id, uid, existing, { shopName, payerUid, period, nextDue: !existing || dateTouched ? nextDue : undefined, items });
      navigate(paths.recurring);
    } catch {
      setError('Failed to save.');
      setSaving(false);
    }
  }

  async function onRemove() {
    if (!existing) return;
    setConfirmingRemove(false);
    try {
      await removeRecurring(group.id, existing.id);
      navigate(paths.recurring);
    } catch {
      setError('Failed to remove.');
    }
  }

  return (
    <form onSubmit={(e) => void onSave(e)} className="mx-auto max-w-lg space-y-4">
      <h2 className="text-xl font-semibold tracking-tight text-ink">{existing ? 'Edit recurring' : 'New recurring'}</h2>
      {existing && (
        <p className="text-sm text-ink-muted">Changes apply to expenses added from now on. Ones already added stay as they are.</p>
      )}
      <label className="block text-sm font-medium text-ink">
        Name
        <input className="field mt-1 w-full" value={shopName} onChange={(e) => setShopName(e.target.value)} placeholder="Landlord, gym, Netflix…" />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label id="recurring-period-label" htmlFor="recurring-period" className="mb-1 block text-sm font-medium text-ink">Repeats</label>
          <Select
            id="recurring-period"
            aria-labelledby="recurring-period-label"
            title="Repeats"
            value={period}
            onChange={(v) => setPeriod(v as RecurrencePeriod)}
            options={RECURRENCE_PERIODS}
            className="w-full"
          />
        </div>
        <div>
          <label htmlFor="recurring-date" className="mb-1 block text-sm font-medium text-ink">{existing ? 'Next on' : 'Starts on'}</label>
          <DatePicker
            id="recurring-date"
            name={existing ? 'Next on' : 'Starts on'}
            value={nextDue}
            min={existing ? undefined : today}
            onChange={(v) => { setNextDue(v); setDateTouched(true); }}
          />
        </div>
      </div>
      <PayerPicker group={group} viewerUid={uid} value={payerUid} onChange={setPayerUid} />

      <fieldset className="space-y-3">
        <legend className="mb-1 text-sm font-medium text-ink">Items</legend>
        {lines.map((l, i) => (
          <div key={i} className="card space-y-2 p-3">
            <input className="field w-full" aria-label={`Item ${i + 1} name`} placeholder="Item" value={l.name} onChange={(e) => patch(i, { name: e.target.value })} />
            <div className="grid grid-cols-[1fr_5rem_5rem] gap-2">
              <Select
                aria-label={`Item ${i + 1} category`}
                title="Category"
                value={l.categoryId || defaultCat}
                onChange={(v) => patch(i, { categoryId: v })}
                options={allCats
                  .filter((c) => !c.archived || c.id === l.categoryId)
                  .map((c) => ({ value: c.id, label: c.archived ? `${c.name} (archived)` : c.name }))}
                className="min-w-0"
              />
              <input className="field" inputMode="decimal" aria-label={`Item ${i + 1} amount`} placeholder="0.00" value={l.amount} onChange={(e) => patch(i, { amount: e.target.value })} />
              <input className="field" inputMode="numeric" aria-label={`Item ${i + 1} quantity`} value={l.quantity} onChange={(e) => patch(i, { quantity: e.target.value })} />
            </div>
            <div className="flex items-center justify-between">
              <Switch checked={l.shared} onChange={(e) => patch(i, { shared: e.target.checked })}>
                Shared
              </Switch>
              {lines.length > 1 && (
                <button type="button" aria-label={`Remove item ${i + 1}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} className="text-ink-muted hover:text-negative">
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        ))}
        <button type="button" onClick={() => setLines((ls) => [...ls, blankLine(defaultCat)])} className="btn-outline inline-flex h-9 items-center gap-1 px-3 text-sm">
          <Plus size={16} aria-hidden="true" /> Add item
        </button>
      </fieldset>

      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
      <div className="flex items-center gap-2">
        <LoadingButton type="submit" loading={saving} loadingText="Saving…" className="btn-primary h-10 px-4 text-sm">
          Save
        </LoadingButton>
        <button type="button" onClick={() => navigate(paths.recurring)} className="btn-outline h-10 px-4 text-sm">
          Cancel
        </button>
        {existing && (
          <button type="button" onClick={() => setConfirmingRemove(true)} className="btn-outline ml-auto h-10 px-4 text-sm text-negative">
            Remove
          </button>
        )}
      </div>
      <ConfirmDialog
        open={confirmingRemove}
        title="Remove recurring expense?"
        message="It will stop being added. Expenses it already added stay."
        confirmLabel="Remove"
        onConfirm={() => void onRemove()}
        onCancel={() => setConfirmingRemove(false)}
      />
    </form>
  );
}
