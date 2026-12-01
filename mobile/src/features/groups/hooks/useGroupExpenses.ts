/**
 * Loads a group's expenses for the read-only history list of an archived group (B15).
 * Pass enabled=false to skip the request (live groups don't show this list).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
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

type FetchResult = { data: GroupExpenseSummary[] } | { error: ApiError };

export function useGroupExpenses(groupId: string | undefined, enabled: boolean): UseGroupExpensesReturn {
  const [expenses, setExpenses] = useState<GroupExpenseSummary[] | null>(null);
  const [isLoading, setIsLoading] = useState(enabled && !!groupId);
  const [error, setError] = useState<ApiError | null>(null);
  const mountedRef = useRef(true);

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
    if (!groupId || !enabled) return;
    void fetchExpenses(groupId).then(applyResult);
  }, [groupId, enabled, fetchExpenses, applyResult]);

  const retry = useCallback(async () => {
    if (!groupId || !enabled) return;
    setIsLoading(true);
    setError(null);
    applyResult(await fetchExpenses(groupId));
  }, [groupId, enabled, fetchExpenses, applyResult]);

  return { expenses, isLoading, error, retry };
}
