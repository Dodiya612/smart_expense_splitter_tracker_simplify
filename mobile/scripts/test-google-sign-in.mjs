import test from 'node:test';
import assert from 'node:assert';
import {
  GOOGLE_ISSUER,
  GOOGLE_REDIRECT_PATH,
  GOOGLE_SCOPES,
  googleSignInErrorMessage,
  interpretGoogleResult,
  isGoogleSignInAvailable,
} from '../src/features/auth/utils/googleSignIn.ts';

test('T-75: the button shows only on web with a client id', () => {
  assert.strictEqual(isGoogleSignInAvailable('web', 'abc.apps.googleusercontent.com'), true);
  assert.strictEqual(isGoogleSignInAvailable('web', ''), false);
  assert.strictEqual(isGoogleSignInAvailable('web', '   '), false);
  assert.strictEqual(isGoogleSignInAvailable('web', undefined), false);
  assert.strictEqual(isGoogleSignInAvailable('android', 'abc.apps.googleusercontent.com'), false);
  assert.strictEqual(isGoogleSignInAvailable('ios', 'abc.apps.googleusercontent.com'), false);
});

test('a successful popup gives the ID token to send to the backend', () => {
  assert.deepStrictEqual(interpretGoogleResult({ type: 'success', params: { id_token: 'eyJ.test.token' } }), {
    kind: 'token',
    idToken: 'eyJ.test.token',
  });
  // Success without a token is an error the user can retry.
  assert.strictEqual(interpretGoogleResult({ type: 'success', params: {} }).kind, 'error');
});

test('closing the popup or denying access is a silent cancel, not an error', () => {
  for (const type of ['cancel', 'dismiss', 'opened', 'locked']) {
    assert.deepStrictEqual(interpretGoogleResult({ type }), { kind: 'cancelled' }, type);
  }
  assert.deepStrictEqual(interpretGoogleResult({ type: 'error', params: { error: 'access_denied' } }), { kind: 'cancelled' });
  assert.strictEqual(interpretGoogleResult(null), null);
});

test('other Google errors become a plain inline message', () => {
  const outcome = interpretGoogleResult({ type: 'error', params: { error: 'invalid_request' } });
  assert.strictEqual(outcome.kind, 'error');
  assert.match(outcome.message, /try again/i);
});

test('backend error codes become plain messages', () => {
  assert.match(googleSignInErrorMessage('GOOGLE_SIGN_IN_NOT_CONFIGURED', 'x'), /email and password/);
  assert.match(googleSignInErrorMessage('INVALID_GOOGLE_TOKEN', 'x'), /could not be verified/);
  assert.match(googleSignInErrorMessage('GOOGLE_UNAVAILABLE', 'x'), /connection/);
  assert.match(googleSignInErrorMessage('ACCOUNT_INACTIVE', 'x'), /can't sign in/);
  assert.strictEqual(googleSignInErrorMessage('RATE_LIMIT_EXCEEDED', 'Too many attempts.'), 'Too many attempts.');
});

test('request settings: OpenID scopes, Google issuer, popup returns to /login', () => {
  assert.deepStrictEqual(GOOGLE_SCOPES, ['openid', 'email', 'profile']);
  assert.strictEqual(GOOGLE_ISSUER, 'https://accounts.google.com');
  assert.strictEqual(GOOGLE_REDIRECT_PATH, 'login');
});
