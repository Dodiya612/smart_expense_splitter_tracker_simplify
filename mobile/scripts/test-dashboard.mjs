import test from 'node:test';
import assert from 'node:assert';
import { mapSummary } from '../src/features/analytics/services/analyticsApi.ts';
import { mapBudget } from '../src/features/budgets/services/budgetsApi.ts';
import { mapBackendExpenseToDomain } from '../src/features/expenses/services/expenseApi.ts';
import {
  budgetHighlight,
  buildDashboardSummary,
  currentDashboardMonth,
  monthLabelFor,
} from '../src/features/home/utils/dashboardData.ts';
import { isDashboardEmpty, recentExpenseAmounts } from '../src/features/home/utils/dashboardSummary.ts';

// Raw responses exactly as backend/openapi.json describes them:
// AnalyticsSummaryResponse is snake_case; BudgetResponse and ExpenseResponse are camelCase.
const rawSummary = (overrides = {}) => ({
  from_date: '2026-11-01',
  to_date: '2026-11-29',
  timezone: 'Asia/Kolkata',
  group_id: null,
  share_paise: 1234567,
  cash_paid_paise: 1500000,
  expense_count: 9,
  owed_to_you_paise: 250000,
  you_owe_paise: 80050,
  ...overrides,
});

const rawBudget = (id, period, categoryId, limitPaise, spentPaise) => ({
  id,
  period,
  categoryId,
  limitPaise,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  progress: {
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    spentPaise,
    remainingPaise: limitPaise - spentPaise,
    overByPaise: Math.max(0, spentPaise - limitPaise),
    percentUsed: Math.floor((spentPaise * 100) / limitPaise),
    status: 'under',
  },
});

const rawExpense = (id, paise, date, description) => ({
  id,
  userId: 'u1',
  categoryId: '00000000-0000-4000-8000-000000000001', // seeded Food & Dining
  amountMinor: paise,
  amountPaise: paise,
  description,
  expenseDate: date,
  occurredOn: date,
  notes: null,
  merchant: null,
  paymentMode: 'upi',
  receiptId: null,
  version: 1,
  createdAt: `${date}T10:00:00Z`,
  updatedAt: `${date}T10:00:00Z`,
  deletedAt: null,
});

const NOVEMBER = { from: '2026-11-01', to: '2026-11-29', year: 2026, month: 11, monthLabel: 'November 2026' };

test('US-10: the summary maps to spent this month and balances, net = owed - owe', () => {
  const expenses = [rawExpense('e1', 45000, '2026-11-28', 'Team lunch')].map(mapBackendExpenseToDomain);
  const d = buildDashboardSummary(NOVEMBER, mapSummary(rawSummary()), [], expenses);

  assert.strictEqual(d.monthLabel, 'November 2026');
  assert.strictEqual(d.year, 2026);
  assert.strictEqual(d.month, 11);
  assert.strictEqual(d.totalSpentPaise, 1234567); // share_paise, not cash_paid_paise
  assert.deepStrictEqual(d.balances, {
    youAreOwedPaise: 250000,
    youOwePaise: 80050,
    netBalancePaise: 169950,
    isProvisional: false,
  });
  assert.strictEqual(d.recentExpenses.length, 1);
  assert.strictEqual(d.recentExpenses[0].categoryId, 'food'); // seeded UUID mapped to the form id
  assert.strictEqual(d.recentExpenses[0].notes, 'Team lunch'); // description shown when notes is empty
  for (const v of [d.totalSpentPaise, d.balances.youAreOwedPaise, d.balances.youOwePaise, d.balances.netBalancePaise]) {
    assert.ok(Number.isInteger(v), 'money stays in integer paise');
  }
});

test('net balance is negative when you owe more than you are owed', () => {
  const d = buildDashboardSummary(NOVEMBER, mapSummary(rawSummary({ owed_to_you_paise: 1000, you_owe_paise: 5001 })), [], []);
  assert.strictEqual(d.balances.netBalancePaise, -4001);
});

test('empty case: no spending and no recent expenses is the empty dashboard', () => {
  const zero = rawSummary({ share_paise: 0, cash_paid_paise: 0, expense_count: 0, owed_to_you_paise: 0, you_owe_paise: 0 });
  const d = buildDashboardSummary(NOVEMBER, mapSummary(zero), [], []);
  assert.strictEqual(isDashboardEmpty(d), true);
  assert.strictEqual(d.balances.netBalancePaise, 0);

  const withSpend = buildDashboardSummary(NOVEMBER, mapSummary(rawSummary()), [], []);
  assert.strictEqual(isDashboardEmpty(withSpend), false); // spent this month, even with no recent list
});

test('no budget case: zero limit, which the budget card shows as "no budget limit configured"', () => {
  assert.deepStrictEqual(budgetHighlight([]), {
    monthlyLimitPaise: 0,
    spentPaise: 0,
    remainingPaise: 0,
    percentageSpent: 0,
  });
  // A weekly budget is not a monthly highlight.
  const weeklyOnly = [mapBudget(rawBudget('w', 'weekly', null, 500000, 100000))];
  assert.strictEqual(budgetHighlight(weeklyOnly).monthlyLimitPaise, 0);
});

test('the overall monthly budget wins over category budgets', () => {
  const budgets = [
    rawBudget('cat', 'monthly', '00000000-0000-4000-8000-000000000001', 300000, 120000),
    rawBudget('all', 'monthly', null, 2000000, 1500000),
    rawBudget('wk', 'weekly', null, 400000, 50000),
  ].map(mapBudget);
  assert.deepStrictEqual(budgetHighlight(budgets), {
    monthlyLimitPaise: 2000000,
    spentPaise: 1500000,
    remainingPaise: 500000,
    percentageSpent: 75,
  });
});

test('without an overall budget, monthly category budgets are added up', () => {
  const budgets = [
    rawBudget('food', 'monthly', '00000000-0000-4000-8000-000000000001', 300000, 330000),
    rawBudget('fun', 'monthly', '00000000-0000-4000-8000-000000000007', 200000, 20000),
  ].map(mapBudget);
  const b = budgetHighlight(budgets);
  assert.strictEqual(b.monthlyLimitPaise, 500000);
  assert.strictEqual(b.spentPaise, 350000);
  assert.strictEqual(b.remainingPaise, 150000);
  assert.strictEqual(b.percentageSpent, 70);
});

test('recent activity keeps at most the latest five', () => {
  const many = Array.from({ length: 7 }, (_, i) => rawExpense(`e${i}`, 100 * (i + 1), '2026-11-2' + i, `Item ${i}`));
  const d = buildDashboardSummary(NOVEMBER, mapSummary(rawSummary()), [], many.map(mapBackendExpenseToDomain));
  assert.deepStrictEqual(d.recentExpenses.map((e) => e.id), ['e0', 'e1', 'e2', 'e3', 'e4']);
});

test('a recent group bill shows your share, not the full amount', () => {
  const bill = mapBackendExpenseToDomain({
    ...rawExpense('g1', 90001, '2026-12-01', 'Groceries for the week'),
    yourSharePaise: 45000,
  });
  assert.strictEqual(bill.amountPaise, 90001, 'the full amount is kept for the detail and edit screens');
  assert.deepStrictEqual(recentExpenseAmounts(bill), { amount: '₹450.00', shareOf: 'Your share of ₹900.01' });
});

test('paying a bill you are not part of shows a zero share', () => {
  const bill = mapBackendExpenseToDomain({ ...rawExpense('g2', 5000, '2026-12-01', 'Gift'), yourSharePaise: 0 });
  assert.deepStrictEqual(recentExpenseAmounts(bill), { amount: '₹0.00', shareOf: 'Your share of ₹50.00' });
});

test('a personal expense, a bill that is all yours, and an older server show one amount', () => {
  const plain = rawExpense('p1', 50000, '2026-12-01', 'Pizza');
  for (const raw of [plain, { ...plain, yourSharePaise: null }, { ...plain, yourSharePaise: 50000 }]) {
    assert.deepStrictEqual(recentExpenseAmounts(mapBackendExpenseToDomain(raw)), { amount: '₹500.00', shareOf: null });
  }
});

test('current month runs from the 1st to today in Asia/Kolkata', () => {
  // 30 Nov 2026 20:00 UTC is already 1 Dec 2026 01:30 in India.
  const month = currentDashboardMonth(new Date(Date.UTC(2026, 10, 30, 20, 0)));
  assert.deepStrictEqual(month, { from: '2026-12-01', to: '2026-12-01', year: 2026, month: 12, monthLabel: 'December 2026' });
  const mid = currentDashboardMonth(new Date(Date.UTC(2026, 10, 15, 6, 0)));
  assert.strictEqual(mid.from, '2026-11-01');
  assert.strictEqual(mid.to, '2026-11-15');
  assert.strictEqual(monthLabelFor(2026, 1), 'January 2026');
});
