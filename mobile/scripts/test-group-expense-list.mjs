import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expenseMeta, groupActions, mapGroupExpense } from '../src/features/groups/utils/archivedGroups.ts';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const screen = read('../src/features/groups/screens/GroupDetailScreen.tsx');
const footer = read('../src/features/groups/components/GroupDetailFooter.tsx');
const list = read('../src/features/groups/components/GroupExpenseHistory.tsx');
const hook = read('../src/features/groups/hooks/useGroupExpenses.ts');
const detailHook = read('../src/features/groups/hooks/useGroupDetail.ts');

test('every group (live and archived) shows its expense list, with Leave group below on live groups', () => {
  assert.match(screen, /ListFooterComponent=\{<GroupDetailFooter group=\{group\} currentUserId=\{user\?\.id\} \/>\}/);
  assert.doesNotMatch(screen, /readOnly \? \(\s*<GroupExpenseHistory/, 'the list is no longer archived-only');
  const listAt = footer.indexOf('<GroupExpenseHistory');
  const leaveAt = footer.indexOf('<LeaveGroupSection');
  assert.ok(listAt >= 0 && leaveAt > listAt, 'list first, then Leave group');
  assert.match(footer, /\{actions\.leave \? <LeaveGroupSection/);
  assert.strictEqual(groupActions(false).leave, true);
  assert.strictEqual(groupActions(true).leave, false, 'archived groups have no Leave group');
  assert.ok(screen.split('\n').length < 150, 'GroupDetailScreen stays under 150 lines');
});

test('live rows open the group expense; archived rows do not; never the personal expense screens', () => {
  assert.match(list, /onPress=\{onOpen \? \(\) => onOpen\(expense\) : undefined\}/);
  assert.match(list, /accessibilityHint=\{onOpen \? 'Opens the expense' : undefined\}/);
  assert.match(footer, /onOpen=\{archived \? undefined : openExpense\}/);
  assert.match(footer, /router\.push\(groupExpensePath\(group\.id, expense\.id\) as Href\)/);
  assert.doesNotMatch(list + footer, /expense-detail'|'\/add-expense/);
});

test('the list reloads on focus with the same pattern as useGroupDetail', () => {
  assert.match(list, /useGroupExpenses\(groupId, \{ reloadOnFocus: true \}\)/);
  for (const source of [hook, detailHook]) {
    assert.match(source, /useFocusEffect\(/);
    assert.match(source, /if \(!focusedOnceRef\.current\) \{\s*focusedOnceRef\.current = true;/);
    assert.match(source, /if \(reloadOnFocus && groupId\) void fetch\w+\(groupId\)\.then\(applyResult\);/);
  }
  // A refresh keeps the list: loading and error screens only show while there is no list yet.
  assert.match(list, /if \(isLoading && !expenses\)/);
  assert.match(list, /else if \(error && !expenses\)/);
  assert.match(list, /No expenses in this group yet\./);
  assert.match(list, /label="Try again"/);
});

test('each row shows amount (paise), description, who paid and the date', () => {
  const row = mapGroupExpense({
    id: 'e1', description: 'Groceries', amountPaise: 123456, expenseDate: '2026-12-02',
    payments: [{ userId: 'u-1', amountPaise: 123456 }],
  });
  assert.strictEqual(row.amountPaise, 123456);
  assert.strictEqual(
    expenseMeta(row, [{ userId: 'u-1', name: 'Asha', email: '', role: 'member', status: 'active', joinedAt: '' }]),
    'Paid by Asha · 2 Dec 2026'
  );
  assert.match(list, /formatPaise\(expense\.amountPaise\)/);
});
