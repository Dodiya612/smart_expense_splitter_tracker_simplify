/**
 * The signed-in user's name and email for the Profile tab.
 *
 * Shows the user AuthContext already has at once, and refreshes it from
 * GET /api/v1/auth/me (AuthContext.refreshUser) whenever the tab comes into focus.
 */

import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useAuth } from '@/features/auth/context/AuthContext';
import { ApiError } from '@/services/api/types';
import { profileRefreshError } from '../utils/profileMenu';

export function useProfile() {
  const { user, refreshUser } = useAuth();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeRef = useRef(true);

  const load = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await refreshUser();
      if (activeRef.current) setError(null);
    } catch (err) {
      if (activeRef.current) setError(profileRefreshError(err instanceof ApiError ? err.isRetryable : true));
    } finally {
      if (activeRef.current) setIsRefreshing(false);
    }
  }, [refreshUser]);

  useFocusEffect(
    useCallback(() => {
      activeRef.current = true;
      void load();
      return () => {
        activeRef.current = false;
      };
    }, [load])
  );

  return { user, isRefreshing, error, retry: load };
}
