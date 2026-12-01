/**
 * Archived groups (B15 / US-21): read-only rules and mapping. Pure; unit-tested in
 * scripts/test-archived-groups.mjs.
 *
 * An archived group stays readable for its members (details, expenses, balances,
 * settlements), but nothing can be added or changed, so the screens hide every action.
 */

import { formatPaise } from '@/utils/money';
import type { GroupExpenseSummary, GroupMember } from '../types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function isArchivedGroup(group: { archivedAt?: string } | null | undefined): boolean {
  return typeof group?.archivedAt === 'string' && group.archivedAt.length > 0;
}

/** "12 Nov 2026" from an ISO date or date-time; the input itself if it cannot be read. */
export function shortDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return iso;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${Number(match[3])} ${month} ${match[1]}` : iso;
}

export function archivedLabel(archivedAt: string | undefined): string {
  return archivedAt ? `Archived on ${shortDate(archivedAt)}` : 'Archived';
}

export interface GroupActions {
  invite: boolean;
  addExpense: boolean;
  settings: boolean;
  leave: boolean;
  settle: boolean;
  viewBalances: boolean;
}

/** Which actions the group screens show. Archived: only reading balances. */
export function groupActions(readOnly: boolean): GroupActions {
  return {
    invite: !readOnly,
    addExpense: !readOnly,
    settings: !readOnly,
    leave: !readOnly,
    settle: !readOnly,
    viewBalances: true,
  };
}

/** Route params for the balances screen; archived groups open it read-only. */
export function balancesParams(groupId: string, groupName: string, readOnly: boolean): Record<string, string> {
  return readOnly ? { groupId, groupName, archived: '1' } : { groupId, groupName };
}

export function isReadOnlyParam(value: string | string[] | undefined): boolean {
  const first = Array.isArray(value) ? value[0] : value;
  return first === '1' || first === 'true';
}

type Raw = Record<string, unknown>;

/** GET /api/v1/groups/{id}/expenses item -> the few fields the read-only list shows. */
export function mapGroupExpense(raw: Raw): GroupExpenseSummary {
  const amount = raw.amountPaise ?? raw.amount_paise;
  const payments = Array.isArray(raw.payments) ? (raw.payments as Raw[]) : [];
  const payers = payments
    .map((p) => p.userId ?? p.user_id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const date = raw.expenseDate ?? raw.expense_date;
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    amountPaise: typeof amount === 'number' && Number.isSafeInteger(amount) ? amount : 0,
    expenseDate: typeof date === 'string' ? date : '',
    payerIds: payers,
  };
}

/** "Paid by Alex · 12 Nov 2026"; unknown or former members show as "a former member". */
export function expenseMeta(expense: GroupExpenseSummary, members: GroupMember[], currentUserId?: string): string {
  const names = expense.payerIds.map((id) => {
    if (id === currentUserId) return 'you';
    return members.find((m) => m.userId === id)?.name || 'a former member';
  });
  const paidBy = names.length > 0 ? `Paid by ${names.join(', ')}` : 'Payer not recorded';
  return expense.expenseDate ? `${paidBy} · ${shortDate(expense.expenseDate)}` : paidBy;
}

export function expenseAccessibilityLabel(
  expense: GroupExpenseSummary,
  members: GroupMember[],
  currentUserId?: string
): string {
  return `${expense.description}, ${formatPaise(expense.amountPaise)}, ${expenseMeta(expense, members, currentUserId)}`;
}
