import { useCallback, useRef, useState } from 'react';
import { getApiClient } from '@/services/api/client';
import { ApiError } from '@/services/api/types';

function toApiError(err: unknown): ApiError {
  return err instanceof ApiError ? err : new ApiError('UNKNOWN_ERROR', 'Something went wrong. Please try again.', true);
}

/**
 * Forgot password (US-04): asks the server to email a reset link. `sent` becomes true after
 * any answer the server gives for the address, so the screen never reveals whether an
 * account exists. Network and rate-limit errors are kept in `error`.
 */
export function useForgotPassword() {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [sent, setSent] = useState(false);
  const inFlight = useRef(false);

  const requestLink = useCallback(async (email: string): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setIsLoading(true);
    setError(null);
    try {
      await getApiClient().forgotPassword(email);
      setSent(true);
    } catch (err) {
      setError(toApiError(err));
    } finally {
      inFlight.current = false;
      setIsLoading(false);
    }
  }, []);

  return { requestLink, isLoading, error, sent };
}

/**
 * Reset password (US-04): sends the link's token and the new password. The password lives
 * only in the form state and this one request; it is never stored or logged.
 */
export function useResetPassword() {
  const [isLoading, setIsLoading] = useState(false);
  const [done, setDone] = useState(false);
  const inFlight = useRef(false);

  /** Resolves to null on success, or the error. */
  const resetPassword = useCallback(async (token: string, newPassword: string): Promise<ApiError | null> => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setIsLoading(true);
    try {
      await getApiClient().resetPassword({ token, newPassword });
      setDone(true);
      return null;
    } catch (err) {
      return toApiError(err);
    } finally {
      inFlight.current = false;
      setIsLoading(false);
    }
  }, []);

  return { resetPassword, isLoading, done };
}
