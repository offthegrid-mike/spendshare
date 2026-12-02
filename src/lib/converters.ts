import {
  collection,
  doc,
  type CollectionReference,
  type DocumentReference,
  type DocumentData,
} from 'firebase/firestore';
import { db } from './firebase';
import type {
  UserDoc, GroupDoc, ExpenseDoc, ItemDoc, IncomeDoc,
  CategoryDoc, InviteDoc, SettlementDoc, SuggestionsDoc,
  WorkDayDoc, WorkSettingsDoc, WalletDoc, TopUpDoc, HandoverDoc, RecurringDoc,
} from '../types/models';

function col<T extends DocumentData>(path: string): CollectionReference<T> {
  return collection(db, path) as CollectionReference<T>;
}

export const usersCol = col<UserDoc>('users');
export const groupsCol = col<GroupDoc>('groups');
export const expensesCol = (gid: string) => col<ExpenseDoc>(`groups/${gid}/expenses`);
export const itemsCol = (gid: string, eid: string) => col<ItemDoc>(`groups/${gid}/expenses/${eid}/items`);
export const incomeCol = (gid: string) => col<IncomeDoc>(`groups/${gid}/income`);
export const categoriesCol = (gid: string) => col<CategoryDoc>(`groups/${gid}/categories`);
export const invitesCol = (gid: string) => col<InviteDoc>(`groups/${gid}/invites`);
export const settlementsCol = (gid: string) => col<SettlementDoc>(`groups/${gid}/settlements`);
export const recurringCol = (gid: string) => col<RecurringDoc>(`groups/${gid}/recurring`);
export const walletsCol = (gid: string) => col<WalletDoc>(`groups/${gid}/wallets`);
export const topUpsCol = (gid: string) => col<TopUpDoc>(`groups/${gid}/topUps`);
export const handoversCol = (gid: string) => col<HandoverDoc>(`groups/${gid}/handovers`);

export const workDaysCol = (uid: string) => col<WorkDayDoc>(`users/${uid}/workDays`);

export const workDayRef = (uid: string, date: string): DocumentReference<WorkDayDoc> =>
  doc(db, `users/${uid}/workDays/${date}`) as DocumentReference<WorkDayDoc>;

export const workSettingsRef = (uid: string): DocumentReference<WorkSettingsDoc> =>
  doc(db, `users/${uid}/workSettings/main`) as DocumentReference<WorkSettingsDoc>;

export const suggestionsDocRef = (gid: string): DocumentReference<SuggestionsDoc> =>
  doc(db, `groups/${gid}/suggestions/index`) as DocumentReference<SuggestionsDoc>;
