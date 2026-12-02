/**
 * Loads a group's expenses for the list on the group screen (live and archived groups).
 * With reloadOnFocus, coming back to the screen refetches quietly (same pattern as
 * useGroupDetail), so an expense added, edited or deleted elsewhere shows without a pull
 * to refresh. Only the first load shows a loading state; a refresh keeps the list.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { ApiError } from '@/services/api/types';
import { listGroupExpenses } from '../services/groupsApi';
import type { GroupExpenseSummary } from '../types';
import { toApiError } from './useGroups';

export interface UseGroupExpensesReturn {
  expenses: GroupExpenseSummary[] | null;
  isLoading: boolean;
  error: ApiError | null;
  retry: () => Promise<void>;
}

export interface UseGroupExpensesOptions {
  reloadOnFocus?: boolean;
}

type FetchResult = { data: GroupExpenseSummary[] } | { error: ApiError };

export function useGroupExpenses(
  groupId: string | undefined,
  options: UseGroupExpensesOptions = {}
): UseGroupExpensesReturn {
  const [expenses, setExpenses] = useState<GroupExpenseSummary[] | null>(null);
  const [isLoading, setIsLoading] = useState(!!groupId);
  const [error, setError] = useState<ApiError | null>(null);
  const mountedRef = useRef(true);
  const focusedOnceRef = useRef(false);
  const { reloadOnFocus = false } = options;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Fetches without touching state, so it is safe to start from an effect. */
  const fetchExpenses = useCallback(async (id: string): Promise<FetchResult> => {
    try {
      return { data: await listGroupExpenses(id) };
    } catch (err) {
      return { error: toApiError(err, 'GROUP_EXPENSES_FAILED', 'Could not load the expenses.') };
    }
  }, []);

  const applyResult = useCallback((result: FetchResult) => {
    if (!mountedRef.current) return;
    if ('data' in result) {
      setExpenses(result.data);
      setError(null);
    } else {
      setError(result.error);
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    if (!groupId) return;
    void fetchExpenses(groupId).then(applyResult);
  }, [groupId, fetchExpenses, applyResult]);

  useFocusEffect(
    useCallback(() => {
      if (!focusedOnceRef.current) {
        focusedOnceRef.current = true; // the first load is the effect above
        return;
      }
      if (reloadOnFocus && groupId) void fetchExpenses(groupId).then(applyResult);
    }, [reloadOnFocus, groupId, fetchExpenses, applyResult])
  );

  const retry = useCallback(async () => {
    if (!groupId) return;
    setIsLoading(true);
    setError(null);
    applyResult(await fetchExpenses(groupId));
  }, [groupId, fetchExpenses, applyResult]);

  return { expenses, isLoading, error, retry };
}
