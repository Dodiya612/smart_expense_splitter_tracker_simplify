import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  canManageGroupExpense,
  creatorFromHistory,
  editBlockedReason,
  editValuesFromExpense,
  groupExpensePath,
  mapGroupExpenseDetail,
  paidByText,
  toUpdateBody,
} from '../src/features/groups/utils/groupExpenseDetail.ts';
import { groupExpenseErrorMessage, previewFor } from '../src/features/groups/utils/groupExpenseForm.ts';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const FOOD = '00000000-0000-4000-8000-000000000001';
const members = ['u-a', 'u-b', 'u-c'].map((id, i) => ({
  userId: id, name: ['Asha', 'Bilal', 'Chitra'][i], email: '', role: i === 0 ? 'admin' : 'member', status: 'active', joinedAt: '',
}));
const memberIds = members.map((m) => m.userId);

const raw = (over = {}) => ({
  id: 'e1', groupId: 'g1', userId: 'u-b', categoryId: FOOD, amountPaise: 90000, description: 'Dinner',
  expenseDate: '2026-11-28', notes: 'Birthday', splitMode: 'equal', version: 3,
  payments: [{ userId: 'u-b', amountPaise: 90000 }],
  shares: [
    { userId: 'u-a', amountPaise: 30000, rule: 'equal', ruleValue: null },
    { userId: 'u-b', amountPaise: 30000, rule: 'equal', ruleValue: null },
    { userId: 'u-c', amountPaise: 30000, rule: 'equal', ruleValue: null },
  ],
  ...over,
});

test('maps the API expense (camelCase and snake_case) with integer paise', () => {
  const e = mapGroupExpenseDetail(raw());
  assert.strictEqual(e.amountPaise, 90000);
  assert.strictEqual(e.version, 3);
  assert.strictEqual(e.splitMode, 'equal');
  assert.deepStrictEqual(e.shares.map((s) => s.amountPaise), [30000, 30000, 30000]);
  const snake = mapGroupExpenseDetail({ id: 'e2', user_id: 'u-a', amount_paise: 1050, split_mode: 'weird',
    payments: [{ user_id: 'u-a', amount_paise: 1050 }], shares: [{ user_id: 'u-a', amount_paise: 1050, rule_value: 1050 }] });
  assert.strictEqual(snake.amountPaise, 1050);
  assert.strictEqual(snake.splitMode, 'equal', 'unknown split mode falls back to equal');
  assert.strictEqual(snake.shares[0].ruleValue, 1050);
  assert.strictEqual(mapGroupExpenseDetail({ amountPaise: 10.5 }).amountPaise, 0, 'never a fractional amount');
  assert.strictEqual(paidByText(e, members, 'u-a'), 'Bilal');
  assert.strictEqual(paidByText(e, members, 'u-b'), 'You');
});

test('Edit and Delete follow the server rule: admin or owner, payer, or whoever added it', () => {
  const base = { archived: false, isAdmin: false, isGroupOwner: false, currentUserId: 'u-c', expenseUserId: 'u-b', creatorId: 'u-a' };
  assert.strictEqual(canManageGroupExpense(base), false, 'a plain member cannot');
  assert.strictEqual(canManageGroupExpense({ ...base, isAdmin: true }), true, 'a group admin can');
  assert.strictEqual(canManageGroupExpense({ ...base, isGroupOwner: true }), true, 'the group owner can');
  assert.strictEqual(canManageGroupExpense({ ...base, currentUserId: 'u-b' }), true, 'the payer can');
  assert.strictEqual(canManageGroupExpense({ ...base, currentUserId: 'u-a' }), true, 'whoever added it can');
  assert.strictEqual(canManageGroupExpense({ ...base, isAdmin: true, archived: true }), false, 'archived: nobody');
  assert.strictEqual(canManageGroupExpense({ ...base, currentUserId: undefined, isAdmin: true }), false);
  const history = [
    { entityId: 'e9', action: 'expense_created', actorId: 'u-c' },
    { entity_id: 'e1', action: 'expense_updated', actor_id: 'u-b' },
    { entity_id: 'e1', action: 'expense_created', actor_id: 'u-a' },
  ];
  assert.strictEqual(creatorFromHistory(history, 'e1'), 'u-a');
  assert.strictEqual(creatorFromHistory(history, 'nope'), null);
  assert.strictEqual(creatorFromHistory({ not: 'a list' }, 'e1'), null);
});

test('the edit form starts from the saved expense and its split still balances', () => {
  const values = editValuesFromExpense(mapGroupExpenseDetail(raw()), memberIds);
  assert.deepStrictEqual(values, {
    amountText: '900.00', description: 'Dinner', categoryId: FOOD, payerId: 'u-b', notes: 'Birthday',
    mode: 'equal', participantIds: memberIds, splitValues: { equal: {}, exact: {}, percentage: {}, parts: {} },
  });
  assert.strictEqual(previewFor(values).isBalanced, true);

  const exact = editValuesFromExpense(mapGroupExpenseDetail(raw({ splitMode: 'exact', shares: [
    { userId: 'u-a', amountPaise: 60000, ruleValue: 60000 }, { userId: 'u-c', amountPaise: 30000, ruleValue: 30000 },
  ] })), memberIds);
  assert.deepStrictEqual(exact.participantIds, ['u-a', 'u-c']);
  assert.deepStrictEqual(exact.splitValues.exact, { 'u-a': '600.00', 'u-c': '300.00' });
  assert.strictEqual(previewFor(exact).isBalanced, true);

  const pct = editValuesFromExpense(mapGroupExpenseDetail(raw({ splitMode: 'percentage', shares: [
    { userId: 'u-a', amountPaise: 45000, ruleValue: 50 }, { userId: 'u-b', amountPaise: 45000, ruleValue: 50 },
  ] })), memberIds);
  assert.deepStrictEqual(pct.splitValues.percentage, { 'u-a': '50', 'u-b': '50' });
  assert.strictEqual(previewFor(pct).isBalanced, true);
});

test('expenses the form cannot show faithfully are not editable, with a plain reason', () => {
  const twoPayers = mapGroupExpenseDetail(raw({ payments: [{ userId: 'u-a', amountPaise: 45000 }, { userId: 'u-b', amountPaise: 45000 }] }));
  assert.strictEqual(editValuesFromExpense(twoPayers, memberIds), null);
  assert.match(editBlockedReason(twoPayers, memberIds), /more than one payer/);
  const leftMember = mapGroupExpenseDetail(raw());
  assert.strictEqual(editValuesFromExpense(leftMember, ['u-a', 'u-b']), null);
  assert.match(editBlockedReason(leftMember, ['u-a', 'u-b']), /has left the group/);
  const noWeights = mapGroupExpenseDetail(raw({ splitMode: 'parts' }));
  assert.strictEqual(editValuesFromExpense(noWeights, memberIds), null);
  assert.strictEqual(editBlockedReason(mapGroupExpenseDetail(raw()), memberIds), null);
});

test('an edit keeps the expense date, sends the loaded version and clears notes when emptied', () => {
  const values = editValuesFromExpense(mapGroupExpenseDetail(raw()), memberIds);
  const body = toUpdateBody({ ...values, amountText: '1200', notes: '  ' }, '2026-11-28', 3);
  assert.strictEqual(body.amount_paise, 120000);
  assert.strictEqual(body.expense_date, '2026-11-28', 'never moved to today');
  assert.strictEqual(body.version, 3);
  assert.strictEqual(body.notes, '');
  assert.strictEqual(body.paid_by_user_id, 'u-b');
  assert.deepStrictEqual(body.participant_user_ids, memberIds);
});

test('conflict and permission errors read plainly', () => {
  assert.match(groupExpenseErrorMessage('VERSION_CONFLICT', 'x'), /changed this expense while you were editing/);
  assert.match(groupExpenseErrorMessage('INSUFFICIENT_PERMISSIONS', 'x'), /payer or a group admin/);
});

test('routes, screens and the reused form are wired', () => {
  assert.strictEqual(groupExpensePath('g 1', 'e/1'), '/groups/expense?groupId=g%201&expenseId=e%2F1');
  assert.strictEqual(groupExpensePath('g1', 'e1', 'edit'), '/groups/edit-expense?groupId=g1&expenseId=e1');
  assert.match(read('../src/app/groups/expense.tsx'), /<GroupExpenseDetailScreen/);
  assert.match(read('../src/app/groups/edit-expense.tsx'), /<EditGroupExpenseScreen/);
  const edit = read('../src/features/groups/screens/EditGroupExpenseScreen.tsx');
  assert.match(edit, /<AddGroupExpenseForm/);
  assert.match(edit, /edit=\{\{ expenseId: expense\.id, version: expense\.version, expenseDate: expense\.expenseDate, initialValues \}\}/);
  const hook = read('../src/features/groups/hooks/useAddGroupExpense.ts');
  assert.match(hook, /saveGroupExpenseChanges\(groupId, edit\.expenseId, body, edit\.version\)/);
  const detail = read('../src/features/groups/screens/GroupExpenseDetailScreen.tsx');
  assert.match(detail, /\{archived \? null : \(\s*<GroupExpenseActions/);
  const expenseHook = read('../src/features/groups/hooks/useGroupExpense.ts');
  assert.match(expenseHook, /if \(!focusedOnceRef\.current\) \{\s*focusedOnceRef\.current = true;/, 'reloads on focus');
  assert.match(expenseHook, /deleteGroupExpense\(groupId, loaded\.expense\.id, loaded\.expense\.version\)/);
});
