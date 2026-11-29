/**
 * Home dashboard data (US-10): spent this month, you're owed, you owe, budget
 * highlight and recent activity, loaded from the real API in parallel.
 *
 * Reloads every time the Home tab comes into focus, so a newly added expense
 * shows straight away; after the first load the refresh is silent (the cards
 * stay on screen). A request still running after 3.5 s sets isWakingUp, the same
 * rule as the other screens, so the "server is waking up" banner can show.
 */

import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { fetchAnalyticsSummary } from '@/features/analytics/services/analyticsApi';
import { budgetsApi } from '@/features/budgets/services/budgetsApi';
import { fetchExpenses } from '@/features/expenses/services/expenseApi';
import { ApiError } from '@/services/api/types';
import type { DashboardSummary } from '../types';
import { buildDashboardSummary, currentDashboardMonth, RECENT_EXPENSES_LIMIT } from '../utils/dashboardData';

export const WAKING_UP_DELAY_MS = 3500;
const BUDGET_PAGE_SIZE = 100;

export interface UseDashboardReturn {
  data: DashboardSummary | null;
  isLoading: boolean;
  isWakingUp: boolean;
  error: ApiError | null;
  refetch: () => Promise<void>;
}

function toApiError(err: unknown): ApiError {
  return err instanceof ApiError
    ? err
    : new ApiError('DASHBOARD_FETCH_FAILED', 'Could not load your dashboard.', true);
}

export function useDashboard(): UseDashboardReturn {
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isWakingUp, setIsWakingUp] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const activeRef = useRef(true);
  const requestRef = useRef(0);
  const hasLoadedRef = useRef(false);

  const load = useCallback(async (mode: 'initial' | 'silent') => {
    const request = ++requestRef.current;
    const isCurrent = () => activeRef.current && requestRef.current === request;
    if (mode === 'initial') setIsLoading(true);
    const wakeTimer = setTimeout(() => {
      if (isCurrent()) setIsWakingUp(true);
    }, WAKING_UP_DELAY_MS);
    try {
      const month = currentDashboardMonth();
      const [summary, budgets, expenses] = await Promise.all([
        fetchAnalyticsSummary({ from: month.from, to: month.to }),
        budgetsApi.listBudgets(BUDGET_PAGE_SIZE, 0),
        fetchExpenses({ limit: RECENT_EXPENSES_LIMIT }),
      ]);
      if (!isCurrent()) return;
      setData(buildDashboardSummary(month, summary, budgets.budgets, expenses.expenses));
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      if (isCurrent()) setError(toApiError(err));
    } finally {
      clearTimeout(wakeTimer);
      if (isCurrent()) {
        setIsLoading(false);
        setIsWakingUp(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      activeRef.current = true;
      void load(hasLoadedRef.current ? 'silent' : 'initial');
      return () => {
        activeRef.current = false;
      };
    }, [load])
  );

  // Keeps the cards on screen when retrying after data has loaded once.
  const refetch = useCallback(() => load(hasLoadedRef.current ? 'silent' : 'initial'), [load]);

  return { data, isLoading, isWakingUp, error, refetch };
}
