import { useCallback, type ReactElement } from 'react';
import { Redirect, useFocusEffect, type Href } from 'expo-router';
import { useAuth } from '@/features/auth/context/AuthContext';
import { setPendingReturnPath } from '@/features/groups/utils/pendingJoin';
import { needsSignedInUser, returnPathFor } from '../utils/signedInRoutes';

interface SignedInGuardProps {
  route: { name: string; params?: Readonly<object> };
  children: ReactElement;
}

/**
 * Root Stack screen layout. A signed-out visitor on a screen that needs a signed-in user
 * goes to /login (like the (tabs) guard and invite links) and comes back to this page after
 * login. Waits until AuthContext has restored the session, so a refresh never signs out.
 */
export function SignedInGuard({ route, children }: SignedInGuardProps) {
  const { isAuthenticated, isLoading } = useAuth();
  const mustSignIn = !isLoading && !isAuthenticated && needsSignedInUser(route.name);
  const returnPath = mustSignIn ? returnPathFor(route.name, route.params as Record<string, unknown>) : null;

  useFocusEffect(
    useCallback(() => {
      if (returnPath) setPendingReturnPath(returnPath);
    }, [returnPath])
  );

  if (mustSignIn) {
    return <Redirect href={'/login' as Href} />;
  }
  return children;
}
