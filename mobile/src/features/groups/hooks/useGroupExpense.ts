/**
 * Loads one group expense and the member who added it (from the group history, so the
 * Edit and Delete buttons follow the server's rule). Reloads quietly when the screen
 * comes back into focus, with the same pattern as useGroupDetail, so an edit shows at once.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { deleteGroupExpense, fetchGroupHistory } from '@/features/expenses/services/expenseApi';
import { ApiError } from '@/services/api/types';
import { getGroupExpense } from '../services/groupExpenseApi';
import type { GroupExpenseDetail } from '../types';
import { creatorFromHistory } from '../utils/groupExpenseDetail';
import { toApiError } from './useGroups';

type Loaded = { expense: GroupExpenseDetail; creatorId: string | null };
type FetchResult = { data: Loaded } | { error: ApiError };

export function useGroupExpense(groupId: string | undefined, expenseId: string | undefined) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [isLoading, setIsLoading] = useState(!!groupId && !!expenseId);
  const [error, setError] = useState<ApiError | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const mountedRef = useRef(true);
  const focusedOnceRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Fetches without touching state, so it is safe to start from an effect. */
  const fetchExpense = useCallback(async (gid: string, eid: string): Promise<FetchResult> => {
    try {
      const expense = await getGroupExpense(gid, eid);
      // Who added it only decides whether the buttons show; the server re-checks every change.
      const creatorId = await fetchGroupHistory(gid).then((h) => creatorFromHistory(h, eid), () => null);
      return { data: { expense, creatorId } };
    } catch (err) {
      return { error: toApiError(err, 'GROUP_EXPENSE_FAILED', 'Could not load this expense.') };
    }
  }, []);

  const applyResult = useCallback((result: FetchResult) => {
    if (!mountedRef.current) return;
    if ('data' in result) {
      setLoaded(result.data);
      setError(null);
    } else {
      setError(result.error);
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    if (!groupId || !expenseId) return;
    void fetchExpense(groupId, expenseId).then(applyResult);
  }, [groupId, expenseId, fetchExpense, applyResult]);

  useFocusEffect(
    useCallback(() => {
      if (!focusedOnceRef.current) {
        focusedOnceRef.current = true; // the first load is the effect above
        return;
      }
      if (groupId && expenseId) void fetchExpense(groupId, expenseId).then(applyResult);
    }, [groupId, expenseId, fetchExpense, applyResult])
  );

  const retry = useCallback(async () => {
    if (!groupId || !expenseId) return;
    setIsLoading(true);
    setError(null);
    applyResult(await fetchExpense(groupId, expenseId));
  }, [groupId, expenseId, fetchExpense, applyResult]);

  /** Deletes with the loaded version. Resolves to null on success, or the error. */
  const remove = useCallback(async (): Promise<ApiError | null> => {
    if (!groupId || !loaded) return null;
    setIsDeleting(true);
    try {
      await deleteGroupExpense(groupId, loaded.expense.id, loaded.expense.version);
      return null;
    } catch (err) {
      return toApiError(err, 'GROUP_EXPENSE_DELETE_FAILED', 'Could not delete this expense. Please try again.');
    } finally {
      if (mountedRef.current) setIsDeleting(false);
    }
  }, [groupId, loaded]);

  return {
    expense: loaded?.expense ?? null,
    creatorId: loaded?.creatorId ?? null,
    isLoading,
    error,
    retry,
    remove,
    isDeleting,
  };
}
