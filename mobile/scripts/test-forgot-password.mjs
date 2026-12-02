import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EMPTY_RESET_VALUES,
  INVALID_LINK_MESSAGE,
  RESET_LINK_SENT_MESSAGE,
  canSubmitResetPassword,
  mapResetPasswordError,
  readResetToken,
  validateForgotPasswordEmail,
  validateResetPassword,
} from '../src/features/auth/utils/passwordReset.ts';
import { validateChangePassword, validateNewPassword } from '../src/features/auth/utils/changePassword.ts';
import { needsSignedInUser } from '../src/features/auth/utils/signedInRoutes.ts';
import { ApiError } from '../src/services/api/types.ts';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const STRONG = 'Monsoon-Chai-4-Two!';

test('forgot password uses the login form email rules', () => {
  assert.strictEqual(validateForgotPasswordEmail(''), 'Email address is required.');
  assert.strictEqual(validateForgotPasswordEmail('   '), 'Email address is required.');
  assert.strictEqual(validateForgotPasswordEmail('not-an-email'), 'Enter a valid email address.');
  assert.strictEqual(validateForgotPasswordEmail(' meera@example.in '), undefined);
});

test('the sent message is the same for every address', () => {
  assert.strictEqual(
    RESET_LINK_SENT_MESSAGE,
    "If an account exists for this email, we've sent a reset link. Check your inbox and spam folder."
  );
  const screen = read('../src/features/auth/screens/ForgotPasswordScreen.tsx');
  assert.match(screen, /message=\{RESET_LINK_SENT_MESSAGE\}/);
  assert.doesNotMatch(screen, /No account|not registered|doesn't exist/i);
});

test('the reset token is read from the link', () => {
  assert.strictEqual(readResetToken('abc-_123'), 'abc-_123');
  assert.strictEqual(readResetToken(['first', 'second']), 'first');
  assert.strictEqual(readResetToken('  padded  '), 'padded');
  for (const missing of [undefined, '', '   ', 'x'.repeat(201)]) {
    assert.strictEqual(readResetToken(missing), null, String(missing).slice(0, 10));
  }
});

test('reset password uses exactly the change-password new-password rules', () => {
  for (const values of [
    EMPTY_RESET_VALUES,
    { newPassword: 'short1!', confirmNewPassword: 'short1!' },
    { newPassword: 'password123', confirmNewPassword: 'password123' },
    { newPassword: STRONG, confirmNewPassword: 'different' },
    { newPassword: STRONG, confirmNewPassword: STRONG },
  ]) {
    const reset = validateResetPassword(values);
    assert.deepStrictEqual(reset, validateNewPassword(values));
    const change = validateChangePassword({ currentPassword: 'Old-Pass-1', ...values });
    assert.strictEqual(reset.newPassword, change.newPassword);
    assert.strictEqual(reset.confirmNewPassword, change.confirmNewPassword);
  }
  assert.strictEqual(canSubmitResetPassword({ newPassword: STRONG, confirmNewPassword: STRONG }), true);
  assert.strictEqual(canSubmitResetPassword({ newPassword: 'password123', confirmNewPassword: 'password123' }), false);
  assert.match(validateResetPassword({ newPassword: 'password123', confirmNewPassword: 'password123' }).newPassword, /^Too weak/);
});

test('server errors: an unusable link gets its own state, weak passwords go next to the field', () => {
  assert.deepStrictEqual(mapResetPasswordError(new ApiError('INVALID_RESET_TOKEN', INVALID_LINK_MESSAGE, false)), {
    kind: 'invalid-link',
  });
  const weak = mapResetPasswordError(
    new ApiError('WEAK_PASSWORD', 'The new password is too weak (strength 1/4; at least 3/4 is required).', false, [
      { loc: ['body', 'newPassword'], msg: 'Add another word or two.', type: 'weak_password' },
    ])
  );
  assert.strictEqual(weak.kind, 'form');
  assert.match(weak.fieldErrors.newPassword, /too weak.*Add another word/);
  assert.strictEqual(weak.banner, null);
  const network = mapResetPasswordError(new ApiError('NETWORK_ERROR', 'Unable to connect to the server.', true));
  assert.deepStrictEqual(network, { kind: 'form', fieldErrors: { newPassword: undefined, confirmNewPassword: undefined },
    banner: 'Unable to connect to the server.' });
});

test('both pages are reachable while signed out and linked from login', () => {
  assert.strictEqual(needsSignedInUser('forgot-password'), false);
  assert.strictEqual(needsSignedInUser('reset-password'), false);
  assert.strictEqual(needsSignedInUser('change-password'), true);
  assert.match(read('../src/features/auth/screens/LoginScreen.tsx'), /router\.push\('\/forgot-password' as Href\)/);
  assert.match(read('../src/app/forgot-password.tsx'), /<ForgotPasswordScreen \/>/);
  assert.match(read('../src/app/reset-password.tsx'), /<ResetPasswordScreen \/>/);
  const reset = read('../src/features/auth/screens/ResetPasswordScreen.tsx');
  assert.match(reset, /<PasswordStrengthMeter strength=\{strength\} requirements=\{requirements\} \/>/);
  assert.match(reset, /label="Set new password"/);
  assert.match(reset, /actionLabel="Request a new link"/);
});

test('the API client calls the two endpoints without a token', () => {
  const client = read('../src/services/api/fastApiClient.ts');
  const forgot = client.slice(client.indexOf('async forgotPassword'), client.indexOf('async resetPassword'));
  assert.match(forgot, /'\/api\/v1\/auth\/forgot-password'/);
  assert.doesNotMatch(forgot, /requiresAuth/);
  const reset = client.slice(client.indexOf('async resetPassword'));
  assert.match(reset, /'\/api\/v1\/auth\/reset-password'/);
  assert.match(reset, /newPassword: payload\.newPassword/);
});
