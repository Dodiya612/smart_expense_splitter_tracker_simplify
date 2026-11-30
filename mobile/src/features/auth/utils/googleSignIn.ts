/**
 * "Continue with Google" (T-75). Pure; unit-tested in scripts/test-google-sign-in.mjs.
 *
 * Web only for now. The app asks Google for an ID token (implicit flow, response type
 * id_token) with a fresh random nonce, then sends both to POST /api/v1/auth/google, which
 * checks the signature, audience, issuer, expiry, verified email and the nonce.
 */

/** OpenID issuer: AuthSession reads Google's discovery document from here. */
export const GOOGLE_ISSUER = 'https://accounts.google.com';
export const GOOGLE_SCOPES = ['openid', 'email', 'profile'];
/** Where Google sends the popup back to; register it as an authorised redirect URI. */
export const GOOGLE_REDIRECT_PATH = 'login';

export function isGoogleSignInAvailable(platformOs: string, webClientId: string | undefined): boolean {
  return platformOs === 'web' && typeof webClientId === 'string' && webClientId.trim().length > 0;
}

/** The parts of an AuthSession result this feature reads. */
export interface GoogleAuthResultLike {
  type: 'success' | 'error' | 'cancel' | 'dismiss' | 'opened' | 'locked';
  params?: Record<string, string>;
}

export type GoogleOutcome =
  | { kind: 'token'; idToken: string }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string };

const NOT_COMPLETED = "Google sign-in didn't finish. Please try again.";

/** Turns the AuthSession result into: a token to send, a silent cancel, or an error to show. */
export function interpretGoogleResult(result: GoogleAuthResultLike | null): GoogleOutcome | null {
  if (!result) return null;
  switch (result.type) {
    case 'success': {
      const idToken = result.params?.id_token;
      return idToken ? { kind: 'token', idToken } : { kind: 'error', message: NOT_COMPLETED };
    }
    case 'error':
      // Closing Google's page or pressing Cancel there is not an error for the user.
      if (result.params?.error === 'access_denied') return { kind: 'cancelled' };
      return { kind: 'error', message: NOT_COMPLETED };
    default:
      // cancel / dismiss: the user closed the popup; opened / locked: nothing to show.
      return { kind: 'cancelled' };
  }
}

/** Plain messages for errors from POST /api/v1/auth/google. */
export function googleSignInErrorMessage(code: string, fallback: string): string {
  switch (code) {
    case 'GOOGLE_SIGN_IN_NOT_CONFIGURED':
      return 'Google sign-in is not available right now. Use your email and password.';
    case 'INVALID_GOOGLE_TOKEN':
      return 'Google sign-in could not be verified. Please try again.';
    case 'GOOGLE_UNAVAILABLE':
      return "We couldn't reach Google. Check your connection and try again.";
    case 'ACCOUNT_INACTIVE':
    case 'INVALID_CREDENTIALS':
      return "This account can't sign in. Contact support if you think this is a mistake.";
    case 'GOOGLE_SIGN_IN_CONFLICT':
      return 'Please try signing in with Google again.';
    default:
      return fallback;
  }
}
