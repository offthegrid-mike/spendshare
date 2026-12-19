import { doc, deleteDoc, runTransaction, serverTimestamp, Timestamp, type WithFieldValue } from 'firebase/firestore';
import { db } from './firebase';
import { expensesCol, itemsCol, recurringCol } from './converters';
import { addPeriod, MAX_CATCH_UP, type RecurrencePeriod } from './recurrence';
import { monthKey } from './month';
import type { ExpenseDoc, ItemDoc, RecurringDoc, RecurringItem, Uid } from '../types/models';

/** The same id on every device, so an occurrence is never added twice. */
export function occurrenceExpenseId(recurringId: string, date: string): string {
  return `rec_${recurringId}_${date}`;
}

/** Local noon: the day and month are the same in every time zone the app is used in. */
function dayToDate(day: string): Date {
  return new Date(`${day}T12:00:00`);
}

/** The day of the month a recurrence is anchored on. */
function anchorOf(startDate: string): number {
  return Number(startDate.slice(8, 10));
}

export interface CatchUpResult {
  /** How many expenses were added. */
  added: number;
  /**
   * It stopped on an error (offline, refused) with a date still due. Nothing
   * was written for that date, so it is tried again on the next run.
   */
  failed: boolean;
  /**
   * Set when the error was the security rules refusing the write: trying again
   * won't help until the recurrence is edited (most often, its payer has left
   * the household).
   */
  refused?: true;
}

function isRefusal(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'permission-denied';
}

/**
 * How long one date's transaction may take before the run gives up on it. A
 * stalled connection can leave a transaction unanswered for good, and a run
 * that never ends would hold up every later one.
 */
export const TX_TIMEOUT_MS = 30_000;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No answer after ${ms} ms`)), ms);
    work.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e: unknown) => { clearTimeout(timer); reject(e); },
    );
  });
}

/**
 * Adds an ordinary expense for each date the recurrence has come due by
 * `today`, oldest first, at most MAX_CATCH_UP per call (catchUpRecurring goes
 * round again for the rest). Each date is one transaction that re-reads the
 * recurrence, adds the date only if it is still the next one due, and moves
 * the next date on, so two devices, an edit made meanwhile, or a transaction
 * that answers after the run gave up on it, can't add a date twice or move it
 * backwards.
 */
export async function generateDueOccurrences(rec: RecurringDoc, today: string, uid: Uid): Promise<CatchUpResult> {
  const recRef = doc(recurringCol(rec.groupId), rec.id);
  let added = 0;
  for (let n = 0; n < MAX_CATCH_UP; n++) {
    let didAdd: boolean;
    try {
      didAdd = await withTimeout(runTransaction(db, async (tx) => {
        const snap = await tx.get(recRef);
        if (!snap.exists()) return false; // removed meanwhile
        const cur = snap.data();
        const date = cur.nextDue;
        if (date > today) return false;
        const expenseId = occurrenceExpenseId(rec.id, date);
        const expRef = doc(expensesCol(rec.groupId), expenseId);
        const month = monthKey(dayToDate(date));
        tx.set(expRef, {
          groupId: rec.groupId,
          date: Timestamp.fromDate(dayToDate(date)),
          month,
          shopName: cur.shopName,
          payerUid: cur.payerUid,
          total: cur.total,
          itemCount: cur.items.length,
          createdByUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        } as WithFieldValue<ExpenseDoc>);
        cur.items.forEach((it, i) => {
          tx.set(doc(itemsCol(rec.groupId, expenseId), `i${i}`), {
            groupId: rec.groupId,
            expenseId,
            month,
            name: it.name,
            categoryId: it.categoryId,
            category: it.category,
            amount: it.amount,
            quantity: it.quantity,
            unitAmount: it.unitAmount,
            shared: it.shared,
            payerUid: cur.payerUid,
          } as WithFieldValue<ItemDoc>);
        });
        tx.update(recRef, { nextDue: addPeriod(date, cur.period, anchorOf(cur.startDate)), updatedAt: serverTimestamp() });
        return true;
      }), TX_TIMEOUT_MS);
    } catch (err) {
      // Offline, refused or no answer: the date is still due, so it is tried again next time.
      console.warn('Recurring expense could not be added', rec.id, err);
      return isRefusal(err) ? { added, failed: true, refused: true } : { added, failed: true };
    }
    if (!didAdd) break;
    added += 1;
  }
  return { added, failed: false };
}

/** Passes in one catch-up, a bound in case the next date ever failed to move on. */
const MAX_PASSES = 12;

interface Run {
  /** The latest day any caller has asked this run to reach. */
  today: string;
  result: Promise<CatchUpResult>;
}

// The run under way for each recurrence, by group and id.
const running = new Map<string, Run>();

/**
 * Adds every date the recurrence has missed up to `today`. There is one run per
 * recurrence at a time: a call while one is under way (the app's own catch-up,
 * then the Add missed button, or the new day's tick) shares that run and its
 * result instead of competing with it for the same dates. The run goes round
 * again when a later day was asked for meanwhile, or when a pass stopped at
 * MAX_CATCH_UP, so a caller that joins it gets everything due by its own day.
 */
export function catchUpRecurring(rec: RecurringDoc, today: string, uid: Uid): Promise<CatchUpResult> {
  const key = `${rec.groupId}/${rec.id}`;
  const current = running.get(key);
  if (current) {
    if (today > current.today) current.today = today;
    return current.result;
  }
  const run: Run = { today, result: Promise.resolve({ added: 0, failed: false }) };
  run.result = (async (): Promise<CatchUpResult> => {
    let added = 0;
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const upTo = run.today;
      const r = await generateDueOccurrences(rec, upTo, uid);
      added += r.added;
      if (r.failed) return { ...r, added };
      if (run.today === upTo && r.added < MAX_CATCH_UP) break;
    }
    return { added, failed: false };
  })().finally(() => running.delete(key));
  running.set(key, run);
  return run.result;
}

export interface RecurringInput {
  shopName: string;
  payerUid: Uid;
  period: RecurrencePeriod;
  /**
   * The next occurrence's date: the first one for a new recurrence. Leave it out
   * when amending without moving the date, so an occurrence added while the
   * form was open isn't undone.
   */
  nextDue?: string;
  items: RecurringItem[];
}

/**
 * Saves a new recurrence (`existing` null) or amends one. Only occurrences still
 * to come change; expenses already added are left as they are. A moved date or a
 * changed period re-anchors a monthly recurrence on the next date's day.
 * Returns the recurrence's id.
 */
export async function saveRecurring(
  gid: string,
  uid: Uid,
  existing: RecurringDoc | null,
  input: RecurringInput,
): Promise<string> {
  const items = input.items;
  const total = items.reduce((s, it) => s + it.amount, 0);
  const shopName = input.shopName.trim();

  if (!existing) {
    if (!input.nextDue) throw new Error('A new recurrence needs a date');
    const ref = doc(recurringCol(gid));
    await runTransaction(db, async (tx) => {
      tx.set(ref, {
        groupId: gid, shopName, payerUid: input.payerUid, period: input.period,
        startDate: input.nextDue!, nextDue: input.nextDue!, items, total,
        createdByUid: uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      } as WithFieldValue<RecurringDoc>);
    });
    return ref.id;
  }

  const ref = doc(recurringCol(gid), existing.id);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('This recurring expense was removed');
    const cur = snap.data();
    const nextDue = input.nextDue ?? cur.nextDue;
    const reanchor = nextDue !== cur.nextDue || input.period !== cur.period;
    tx.update(ref, {
      shopName, payerUid: input.payerUid, period: input.period, items, total,
      nextDue,
      startDate: reanchor ? nextDue : cur.startDate,
      updatedAt: serverTimestamp(),
    });
  });
  return existing.id;
}

/** Stops the recurrence; expenses it already added stay. */
export async function removeRecurring(gid: string, id: string): Promise<void> {
  await deleteDoc(doc(recurringCol(gid), id));
}
