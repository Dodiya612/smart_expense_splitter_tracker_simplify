import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  archivedLabel,
  balancesParams,
  expenseAccessibilityLabel,
  expenseMeta,
  groupActions,
  isArchivedGroup,
  isReadOnlyParam,
  mapGroupExpense,
  shortDate,
} from '../src/features/groups/utils/archivedGroups.ts';
import { mapGroupDetail, mapGroupSummary } from '../src/features/groups/services/groupsApi.ts';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

const members = [
  { userId: 'u-alex', name: 'Alex', email: 'a@example.com', role: 'admin', status: 'active', joinedAt: '' },
  { userId: 'u-blair', name: 'Blair', email: 'b@example.com', role: 'member', status: 'active', joinedAt: '' },
];

test('archivedAt from the API marks a group as archived', () => {
  const live = mapGroupSummary({ id: 'g1', name: 'Flat', type: 'flat', memberCount: 3, archivedAt: null });
  const old = mapGroupSummary({ id: 'g2', name: 'Goa', type: 'trip', member_count: 2, archived_at: '2026-11-12T10:00:00Z' });
  assert.strictEqual(live.archivedAt, undefined);
  assert.strictEqual(old.archivedAt, '2026-11-12T10:00:00Z');
  assert.strictEqual(isArchivedGroup(live), false);
  assert.strictEqual(isArchivedGroup(old), true);
  assert.strictEqual(isArchivedGroup(mapGroupDetail({ id: 'g2', archivedAt: '2026-11-12T10:00:00Z', members: [] })), true);
  assert.strictEqual(isArchivedGroup(null), false);
});

test('an archived group shows no actions except reading balances', () => {
  assert.deepStrictEqual(groupActions(true), {
    invite: false, addExpense: false, settings: false, leave: false, settle: false, viewBalances: true,
  });
  assert.deepStrictEqual(groupActions(false), {
    invite: true, addExpense: true, settings: true, leave: true, settle: true, viewBalances: true,
  });
});

test('balances open read-only for an archived group', () => {
  assert.deepStrictEqual(balancesParams('g1', 'Flat', false), { groupId: 'g1', groupName: 'Flat' });
  assert.deepStrictEqual(balancesParams('g2', 'Goa', true), { groupId: 'g2', groupName: 'Goa', archived: '1' });
  assert.strictEqual(isReadOnlyParam('1'), true);
  assert.strictEqual(isReadOnlyParam(['true']), true);
  for (const value of [undefined, '', '0', 'false', 'yes']) assert.strictEqual(isReadOnlyParam(value), false, String(value));
});

test('archived label and dates read plainly', () => {
  assert.strictEqual(shortDate('2026-11-12T10:00:00Z'), '12 Nov 2026');
  assert.strictEqual(shortDate('2026-01-05'), '5 Jan 2026');
  assert.strictEqual(shortDate('not a date'), 'not a date');
  assert.strictEqual(archivedLabel('2026-11-12T10:00:00Z'), 'Archived on 12 Nov 2026');
  assert.strictEqual(archivedLabel(undefined), 'Archived');
});

test('group expenses map to whole paise and name the payer', () => {
  const expense = mapGroupExpense({
    id: 'e1', description: 'Groceries', amountPaise: 300000, expenseDate: '2026-11-10',
    payments: [{ userId: 'u-alex', amountPaise: 300000 }],
  });
  assert.deepStrictEqual(expense, {
    id: 'e1', description: 'Groceries', amountPaise: 300000, expenseDate: '2026-11-10', payerIds: ['u-alex'],
  });
  assert.strictEqual(expenseMeta(expense, members), 'Paid by Alex · 10 Nov 2026');
  assert.strictEqual(expenseMeta(expense, members, 'u-alex'), 'Paid by you · 10 Nov 2026');
  assert.strictEqual(expenseMeta({ ...expense, payerIds: ['u-gone'] }, members), 'Paid by a former member · 10 Nov 2026');
  assert.strictEqual(expenseMeta({ ...expense, payerIds: [], expenseDate: '' }, members), 'Payer not recorded');
  assert.strictEqual(expenseAccessibilityLabel(expense, members), 'Groceries, ₹3,000.00, Paid by Alex · 10 Nov 2026');

  const snake = mapGroupExpense({ id: 'e2', description: 'Taxi', amount_paise: 45050, expense_date: '2026-11-11',
    payments: [{ user_id: 'u-blair' }] });
  assert.strictEqual(snake.amountPaise, 45050);
  assert.deepStrictEqual(snake.payerIds, ['u-blair']);
  assert.strictEqual(mapGroupExpense({ id: 'e3', amountPaise: 12.5 }).amountPaise, 0, 'never a fractional amount');
});

test('screens and routes are wired for read-only archived groups', () => {
  const detail = read('../src/features/groups/screens/GroupDetailScreen.tsx');
  assert.match(detail, /const readOnly = isArchivedGroup\(group\)/);
  assert.match(detail, /<ArchivedGroupBanner archivedAt=\{group\.archivedAt\} \/>/);
  assert.match(detail, /actions\.addExpense \?/);
  assert.match(detail, /actions\.settings \?/);
  assert.match(read('../src/features/balances/screens/GroupBalancesScreen.tsx'), /canSettle=\{!readOnly && /);
  assert.match(read('../src/features/groups/services/groupsApi.ts'), /\/api\/v1\/groups\?archived=true/);
  assert.match(read('../src/app/groups/archived.tsx'), /<ArchivedGroupsScreen \/>/);
  const list = read('../src/features/groups/screens/GroupListScreen.tsx');
  assert.match(list, /archivedCount > 0 \? <ArchivedGroupsLink/);
  assert.match(read('../src/features/groups/components/ArchivedGroupBanner.tsx'), /archive-outline/, 'icon, not colour alone');
});

test('archived wording matches what members can still do', () => {
  const lifecycle = read('../src/features/groups/components/GroupLifecycleSection.tsx');
  assert.match(lifecycle, /It moves to Archived groups for every member/);
  assert.doesNotMatch(lifecycle, /Nobody will see this group/);
  const balances = read('../src/features/balances/screens/GroupBalancesScreen.tsx');
  assert.match(balances, /readOnly\s*\?\s*'Nobody owes anyone in this group\.'/);
  assert.match(balances, /const readOnly = openedReadOnly \|\| isArchivedGroup\(group\)/);
});

test('the add-expense form does not open for an archived group', () => {
  const add = read('../src/features/groups/screens/AddGroupExpenseScreen.tsx');
  const archivedCheck = add.indexOf('if (isArchivedGroup(group))');
  assert.ok(archivedCheck > 0 && archivedCheck < add.indexOf('<AddGroupExpenseForm'));
});
