/**
 * "Continue with Google" on web (T-75), with expo-auth-session's generic useAuthRequest:
 * Google's discovery document, response type id_token (implicit flow, so no PKCE) and a
 * fresh random nonce per attempt. Use it only where isGoogleSignInAvailable() is true.
 *
 * On success the ID token and nonce go to POST /api/v1/auth/google through AuthContext,
 * which stores the tokens exactly like a password login. Closing the popup is not an error.
 */

import { useCallback, useState } from 'react';
import * as AuthSession from 'expo-auth-session';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { useAuth } from '@/features/auth/context/AuthContext';
import { ApiError } from '@/services/api/types';
import {
  GOOGLE_ISSUER,
  GOOGLE_REDIRECT_PATH,
  GOOGLE_SCOPES,
  googleSignInErrorMessage,
  interpretGoogleResult,
} from '../utils/googleSignIn';

// Closes the Google popup when it comes back to the redirect page (web), as the
// AuthSession docs ask. The redirect page is /login, which loads this module.
WebBrowser.maybeCompleteAuthSession();

export function useGoogleSignIn(webClientId: string, onSignedIn: () => void) {
  const { loginWithGoogle } = useAuth();
  const [nonce, setNonce] = useState(() => Crypto.randomUUID());
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const discovery = AuthSession.useAutoDiscovery(GOOGLE_ISSUER);
  const [request, , promptAsync] = AuthSession.useAuthRequest(
    {
      clientId: webClientId,
      responseType: AuthSession.ResponseType.IdToken,
      scopes: GOOGLE_SCOPES,
      redirectUri: AuthSession.makeRedirectUri({ path: GOOGLE_REDIRECT_PATH }),
      usePKCE: false,
      extraParams: { nonce },
    },
    discovery
  );

  // promptAsync resolves with Google's answer, so the whole attempt is handled here.
  const start = useCallback(async () => {
    setError(null);
    setIsSigningIn(true);
    const sentNonce = nonce;
    try {
      const outcome = interpretGoogleResult(await promptAsync());
      if (outcome?.kind === 'error') setError(outcome.message);
      if (outcome?.kind === 'token') {
        await loginWithGoogle({ idToken: outcome.idToken, nonce: sentNonce });
        onSignedIn();
      }
    } catch (err) {
      const apiError = err instanceof ApiError ? err : null;
      setError(
        googleSignInErrorMessage(apiError?.code ?? '', apiError?.message ?? "Couldn't sign in with Google. Please try again.")
      );
    } finally {
      setIsSigningIn(false);
      setNonce(Crypto.randomUUID()); // never reuse a nonce
    }
  }, [nonce, promptAsync, loginWithGoogle, onSignedIn]);

  return { start, isReady: request !== null, isSigningIn, error };
}
