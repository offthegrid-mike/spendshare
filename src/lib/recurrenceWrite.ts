import { doc, deleteDoc, serverTimestamp, setDoc, Timestamp, writeBatch, type WithFieldValue } from 'firebase/firestore';
import { db } from './firebase';
import { expensesCol, itemsCol, recurringCol } from './converters';
import { addPeriod, dueOccurrences, type RecurrencePeriod } from './recurrence';
import { monthKey } from './month';
import type { ExpenseDoc, ItemDoc, RecurringDoc, RecurringItem, Uid } from '../types/models';

/** The same id on every device, so two members opening the app together add an occurrence once. */
export function occurrenceExpenseId(recurringId: string, date: string): string {
  return `rec_${recurringId}_${date}`;
}

/** Local noon: the day and month are the same in every time zone the app is used in. */
function dayToDate(day: string): Date {
  return new Date(`${day}T12:00:00`);
}

/**
 * Adds an ordinary expense for every date the recurrence has come due by
 * `today`, oldest first. Each date is its own batch that also moves the
 * recurrence's next date on, so a failure part way leaves it consistent and the
 * rest is tried again next time. Returns how many were added.
 */
export async function generateDueOccurrences(rec: RecurringDoc, today: string, uid: Uid): Promise<number> {
  const anchorDay = Number(rec.startDate.slice(8, 10));
  const { dates } = dueOccurrences(rec.nextDue, rec.period, anchorDay, today);
  let added = 0;
  for (const date of dates) {
    const next = addPeriod(date, rec.period, anchorDay);
    const expenseId = occurrenceExpenseId(rec.id, date);
    const expRef = doc(expensesCol(rec.groupId), expenseId);
    const month = monthKey(dayToDate(date));
    const batch = writeBatch(db);
    batch.set(expRef, {
      groupId: rec.groupId,
      date: Timestamp.fromDate(dayToDate(date)),
      month,
      shopName: rec.shopName,
      payerUid: rec.payerUid,
      total: rec.total,
      itemCount: rec.items.length,
      createdByUid: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    } as WithFieldValue<ExpenseDoc>);
    rec.items.forEach((it, i) => {
      batch.set(doc(itemsCol(rec.groupId, expenseId), `i${i}`), {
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
        payerUid: rec.payerUid,
      } as WithFieldValue<ItemDoc>);
    });
    batch.update(doc(recurringCol(rec.groupId), rec.id), { nextDue: next, updatedAt: serverTimestamp() });
    try {
      await batch.commit();
    } catch {
      break;
    }
    added += 1;
  }
  return added;
}

export interface RecurringInput {
  shopName: string;
  payerUid: Uid;
  period: RecurrencePeriod;
  /** The next occurrence's date: the first one for a new recurrence. */
  nextDue: string;
  items: RecurringItem[];
}

/**
 * Saves a new recurrence (`existing` null) or amends one. Only occurrences still
 * to come change; expenses already added are left as they are. Moving the date
 * re-anchors a monthly recurrence on the new day. Returns the recurrence's id.
 */
export async function saveRecurring(
  gid: string,
  uid: Uid,
  existing: RecurringDoc | null,
  input: RecurringInput,
): Promise<string> {
  const ref = existing ? doc(recurringCol(gid), existing.id) : doc(recurringCol(gid));
  const moved = !existing || existing.nextDue !== input.nextDue;
  const data = {
    groupId: gid,
    shopName: input.shopName.trim(),
    payerUid: input.payerUid,
    period: input.period,
    startDate: moved ? input.nextDue : existing!.startDate,
    nextDue: input.nextDue,
    items: input.items,
    total: input.items.reduce((s, it) => s + it.amount, 0),
    createdByUid: existing?.createdByUid ?? uid,
    createdAt: existing?.createdAt ?? serverTimestamp(),
    updatedAt: serverTimestamp(),
  } as WithFieldValue<RecurringDoc>;
  await setDoc(ref, data);
  return ref.id;
}

/** Stops the recurrence; expenses it already added stay. */
export async function removeRecurring(gid: string, id: string): Promise<void> {
  await deleteDoc(doc(recurringCol(gid), id));
}
