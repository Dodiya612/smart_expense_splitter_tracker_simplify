/**
 * Shared expense calls (T-31 / US-18, US-19).
 * POST  /api/v1/groups/:groupId/expenses             create (T-30)
 * GET   /api/v1/groups/:groupId/expenses/:expenseId  one expense with payments and shares
 * PATCH /api/v1/groups/:groupId/expenses/:expenseId  edit (creator, payer or admin; version checked)
 * The server recomputes every share with the ledger engine; the returned shares are what was saved.
 * Delete and the group history use deleteGroupExpense / fetchGroupHistory in expenseApi.ts.
 */

import { fastApiClient } from '@/services/api/fastApiClient';
import type { GroupExpenseDetail } from '../types';
import { mapGroupExpenseDetail } from '../utils/groupExpenseDetail';

export interface SavedGroupExpense {
  id: string;
  amountPaise: number;
  shares: { userId: string; amountPaise: number }[];
}

type Raw = Record<string, unknown>;

export async function createGroupExpense(
  groupId: string,
  body: Record<string, unknown>,
  idempotencyKey: string
): Promise<SavedGroupExpense> {
  const raw = await fastApiClient.post<Raw>(
    `/api/v1/groups/${encodeURIComponent(groupId)}/expenses`,
    body,
    { 'Idempotency-Key': idempotencyKey }
  );
  const shares = Array.isArray(raw.shares) ? (raw.shares as Raw[]) : [];
  return {
    id: String(raw.id ?? ''),
    amountPaise: Number(raw.amountPaise ?? raw.amount_paise ?? 0),
    shares: shares.map((s) => ({
      userId: String(s.userId ?? s.user_id ?? ''),
      amountPaise: Number(s.amountPaise ?? s.amount_paise ?? 0),
    })),
  };
}

const expensePath = (groupId: string, expenseId: string) =>
  `/api/v1/groups/${encodeURIComponent(groupId)}/expenses/${encodeURIComponent(expenseId)}`;

export async function getGroupExpense(groupId: string, expenseId: string): Promise<GroupExpenseDetail> {
  return mapGroupExpenseDetail(await fastApiClient.get<Raw>(expensePath(groupId, expenseId)));
}

/** Saves an edit. `body` comes from toUpdateBody() and carries the loaded version; a newer
 * version on the server answers 409 VERSION_CONFLICT and nothing changes. */
export async function saveGroupExpenseChanges(
  groupId: string,
  expenseId: string,
  body: Record<string, unknown>,
  version: number
): Promise<GroupExpenseDetail> {
  const raw = await fastApiClient.patch<Raw>(expensePath(groupId, expenseId), body, { 'If-Match': String(version) });
  return mapGroupExpenseDetail(raw);
}
