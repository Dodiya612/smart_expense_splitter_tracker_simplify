/**
 * One group expense: detail mapping, who may change it, and the edit form values.
 * Pure; unit-tested in scripts/test-group-expense-detail.mjs.
 *
 * The server lets three people edit or delete a group expense: a group admin (or the
 * group's owner), the payer stored on the expense, and the member who added it (its
 * "expense_created" history entry). The buttons follow the same rule; the server
 * checks it again on every request.
 */

import { paiseToInputText } from '@/utils/money';
import { SPLIT_MODES, type SplitMode } from '@/utils/splits';
import type { GroupExpenseDetail, GroupMember } from '../types';
import { shortDate } from './archivedGroups';
import { toCreateBody, type GroupExpenseFormValues } from './groupExpenseForm';
import { GROUP_EXPENSE_CATEGORIES } from './groupCategories';

type Raw = Record<string, unknown>;

const str = (raw: Raw, camel: string, snake: string): string => {
  const value = raw[camel] ?? raw[snake];
  return typeof value === 'string' ? value : '';
};

const paise = (raw: Raw): number => {
  const value = raw.amountPaise ?? raw.amount_paise;
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : 0;
};

/** GET /api/v1/groups/{groupId}/expenses/{expenseId} -> the screen's model. */
export function mapGroupExpenseDetail(raw: Raw): GroupExpenseDetail {
  const list = (key: string): Raw[] => (Array.isArray(raw[key]) ? (raw[key] as Raw[]) : []);
  const mode = str(raw, 'splitMode', 'split_mode');
  const version = raw.version;
  return {
    id: str(raw, 'id', 'id'),
    groupId: str(raw, 'groupId', 'group_id'),
    userId: str(raw, 'userId', 'user_id'),
    categoryId: str(raw, 'categoryId', 'category_id'),
    amountPaise: paise(raw),
    description: str(raw, 'description', 'description'),
    expenseDate: str(raw, 'expenseDate', 'expense_date'),
    notes: str(raw, 'notes', 'notes'),
    splitMode: (SPLIT_MODES as readonly string[]).includes(mode) ? (mode as SplitMode) : 'equal',
    payments: list('payments').map((p) => ({ userId: str(p, 'userId', 'user_id'), amountPaise: paise(p) })),
    shares: list('shares').map((s) => {
      const value = s.ruleValue ?? s.rule_value;
      return {
        userId: str(s, 'userId', 'user_id'),
        amountPaise: paise(s),
        ruleValue: typeof value === 'number' && Number.isFinite(value) ? value : null,
      };
    }),
    version: typeof version === 'number' && Number.isSafeInteger(version) ? version : 1,
  };
}

/** The member who added the expense, from GET /api/v1/groups/{groupId}/history. */
export function creatorFromHistory(history: unknown, expenseId: string): string | null {
  if (!Array.isArray(history)) return null;
  for (const item of history as Raw[]) {
    const entity = item.entityId ?? item.entity_id;
    if (entity === expenseId && item.action === 'expense_created') {
      const actor = item.actorId ?? item.actor_id;
      return typeof actor === 'string' ? actor : null;
    }
  }
  return null;
}

export interface ManageInput {
  archived: boolean;
  isAdmin: boolean;
  isGroupOwner: boolean;
  currentUserId?: string;
  expenseUserId: string;
  creatorId: string | null;
}

/** Same rule as the server: admin or owner, the stored payer, or whoever added it. */
export function canManageGroupExpense(input: ManageInput): boolean {
  if (input.archived || !input.currentUserId) return false;
  return (
    input.isAdmin ||
    input.isGroupOwner ||
    input.expenseUserId === input.currentUserId ||
    input.creatorId === input.currentUserId
  );
}

export function memberName(userId: string, members: GroupMember[], currentUserId?: string): string {
  if (userId === currentUserId) return 'You';
  return members.find((m) => m.userId === userId)?.name || 'A former member';
}

export function categoryLabel(categoryId: string): string {
  return GROUP_EXPENSE_CATEGORIES.find((c) => c.id === categoryId)?.label ?? 'Other';
}

export function paidByText(expense: GroupExpenseDetail, members: GroupMember[], currentUserId?: string): string {
  if (expense.payments.length === 0) return 'Payer not recorded';
  return expense.payments.map((p) => memberName(p.userId, members, currentUserId)).join(', ');
}

export function dateText(expense: GroupExpenseDetail): string {
  return expense.expenseDate ? shortDate(expense.expenseDate) : '';
}

/**
 * Edit form values from a saved expense, or null when the form can't show it faithfully:
 * the form supports one payer, and percentage or parts splits need their stored weights.
 */
export function editValuesFromExpense(
  expense: GroupExpenseDetail,
  memberIds: readonly string[]
): GroupExpenseFormValues | null {
  if (expense.payments.length !== 1) return null;
  const shareIds = new Set(expense.shares.map((s) => s.userId));
  if (expense.shares.length === 0 || expense.shares.some((s) => !memberIds.includes(s.userId))) return null;
  const participantIds = memberIds.filter((id) => shareIds.has(id));

  const splitValues: GroupExpenseFormValues['splitValues'] = { equal: {}, exact: {}, percentage: {}, parts: {} };
  let mode = expense.splitMode;
  if (mode === 'percentage' || mode === 'parts') {
    if (expense.shares.some((s) => s.ruleValue === null)) return null;
    for (const s of expense.shares) splitValues[mode][s.userId] = String(s.ruleValue);
  } else if (mode === 'exact') {
    for (const s of expense.shares) splitValues.exact[s.userId] = paiseToInputText(s.amountPaise);
  } else {
    mode = 'equal';
  }

  const known = GROUP_EXPENSE_CATEGORIES.some((c) => c.id === expense.categoryId);
  return {
    amountText: paiseToInputText(expense.amountPaise),
    description: expense.description,
    categoryId: known ? expense.categoryId : null,
    payerId: expense.payments[0].userId,
    notes: expense.notes,
    mode,
    participantIds,
    splitValues,
  };
}

/** Body for PATCH /api/v1/groups/{groupId}/expenses/{expenseId}: the create body, the
 * expense's own date (an edit never moves it to today) and the version that was loaded. */
export function toUpdateBody(values: GroupExpenseFormValues, expenseDate: string, version: number): Record<string, unknown> {
  const body = toCreateBody(values, expenseDate);
  return { ...body, notes: values.notes.trim(), version };
}

/** Why the edit form can't open this expense, or null when it can. Delete still works. */
export function editBlockedReason(expense: GroupExpenseDetail, memberIds: readonly string[]): string | null {
  if (editValuesFromExpense(expense, memberIds) !== null) return null;
  if (expense.payments.length !== 1) {
    return 'This expense has more than one payer, which the edit form does not support. You can delete it and add it again.';
  }
  if (expense.shares.some((s) => !memberIds.includes(s.userId))) {
    return 'Someone in this split has left the group, so it can no longer be edited. You can delete it.';
  }
  return 'This split can no longer be shown in the form. You can delete it and add it again.';
}

/** /groups/expense (detail) or /groups/edit-expense (edit) for one group expense. */
export function groupExpensePath(groupId: string, expenseId: string, page: 'detail' | 'edit' = 'detail'): string {
  const route = page === 'edit' ? '/groups/edit-expense' : '/groups/expense';
  return `${route}?groupId=${encodeURIComponent(groupId)}&expenseId=${encodeURIComponent(expenseId)}`;
}
