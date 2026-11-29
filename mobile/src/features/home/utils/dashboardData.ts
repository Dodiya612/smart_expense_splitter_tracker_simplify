/**
 * Builds the Home dashboard from real API responses. Pure; unit-tested in
 * scripts/test-dashboard.mjs.
 *
 * - Spent this month: GET /api/v1/analytics/summary share_paise (the user's share,
 *   never cash paid, never settlements).
 * - You're owed / you owe: owed_to_you_paise / you_owe_paise from the same response.
 * - Budget highlight: the overall monthly budget; without one, the monthly category
 *   budgets added up; without any monthly budget, a zero limit ("no budget" card).
 * - Recent activity: the latest expenses from GET /api/v1/expenses.
 * Money stays in integer paise throughout.
 */

import type { AnalyticsSummary } from '@/features/analytics/types';
import { computePresetRange } from '@/features/analytics/utils/dateRange';
import type { Budget } from '@/features/budgets/types';
import type { Expense } from '@/features/expenses/types';
import type { BudgetSummary, DashboardSummary } from '../types';
import { calculateBudgetMetrics } from './dashboardSummary';

export const RECENT_EXPENSES_LIMIT = 5;

export interface DashboardMonth {
  /** First day of the current month (YYYY-MM-DD, Asia/Kolkata). */
  from: string;
  /** Today (YYYY-MM-DD, Asia/Kolkata). */
  to: string;
  year: number;
  month: number;
  monthLabel: string;
}

/** "November 2026" for a calendar month, independent of the device time zone. */
export function monthLabelFor(year: number, month: number): string {
  return new Date(Date.UTC(year, month - 1, 15)).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The current month in Asia/Kolkata: first day to today. */
export function currentDashboardMonth(now: Date = new Date()): DashboardMonth {
  const { from, to } = computePresetRange('1M', now);
  const [year, month] = to.split('-').map(Number);
  return { from, to, year, month, monthLabel: monthLabelFor(year, month) };
}

const NO_BUDGET: BudgetSummary = { monthlyLimitPaise: 0, spentPaise: 0, remainingPaise: 0, percentageSpent: 0 };

export function budgetHighlight(budgets: Budget[]): BudgetSummary {
  const monthly = budgets.filter((b) => b.period === 'monthly');
  const overall = monthly.find((b) => b.categoryId === null);
  const chosen = overall ? [overall] : monthly;
  if (chosen.length === 0) return NO_BUDGET;
  const monthlyLimitPaise = chosen.reduce((sum, b) => sum + b.limitPaise, 0);
  const spentPaise = chosen.reduce((sum, b) => sum + b.progress.spentPaise, 0);
  return { monthlyLimitPaise, spentPaise, ...calculateBudgetMetrics(monthlyLimitPaise, spentPaise) };
}

export function buildDashboardSummary(
  month: DashboardMonth,
  summary: AnalyticsSummary,
  budgets: Budget[],
  recentExpenses: Expense[]
): DashboardSummary {
  return {
    monthLabel: month.monthLabel,
    year: month.year,
    month: month.month,
    totalSpentPaise: summary.sharePaise,
    balances: {
      youAreOwedPaise: summary.owedToYouPaise,
      youOwePaise: summary.youOwePaise,
      netBalancePaise: summary.owedToYouPaise - summary.youOwePaise,
      isProvisional: false,
    },
    budget: budgetHighlight(budgets),
    recentExpenses: recentExpenses.slice(0, RECENT_EXPENSES_LIMIT),
  };
}
