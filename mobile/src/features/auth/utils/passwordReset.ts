/**
 * Forgot / reset password (US-04). Pure functions, unit tested in
 * scripts/test-forgot-password.mjs. The server repeats every check; it is the authority.
 */

import type { ApiError } from '@/services/api/types';
import type { AuthFormErrors } from '../types';
import { mapChangePasswordError, validateNewPassword, type NewPasswordValues } from './changePassword';
import { isValidEmail } from './validation';

/** Shown after every request, whether or not an account exists for the address. */
export const RESET_LINK_SENT_MESSAGE =
  "If an account exists for this email, we've sent a reset link. Check your inbox and spam folder.";

export const INVALID_LINK_MESSAGE = 'This reset link is invalid or has expired.';

export const MAX_RESET_TOKEN_LENGTH = 200;

export const EMPTY_RESET_VALUES: NewPasswordValues = { newPassword: '', confirmNewPassword: '' };

/** Same messages as the login form's email field. */
export function validateForgotPasswordEmail(email: string): string | undefined {
  const trimmed = email.trim();
  if (!trimmed) return 'Email address is required.';
  if (!isValidEmail(trimmed)) return 'Enter a valid email address.';
  return undefined;
}

/** The ?token= value from the reset link, or null when it is missing or not usable. */
export function readResetToken(param: string | string[] | undefined): string | null {
  const value = (Array.isArray(param) ? param[0] : param)?.trim() ?? '';
  if (!value || value.length > MAX_RESET_TOKEN_LENGTH) return null;
  return value;
}

/** Same new-password rules as change password (length, strength, confirmation). */
export function validateResetPassword(values: NewPasswordValues): AuthFormErrors<NewPasswordValues> {
  return validateNewPassword(values);
}

export function canSubmitResetPassword(values: NewPasswordValues): boolean {
  return Object.keys(validateResetPassword(values)).length === 0;
}

export type ResetErrorOutcome =
  | { kind: 'invalid-link' }
  | { kind: 'form'; fieldErrors: AuthFormErrors<NewPasswordValues>; banner: string | null };

/** An unusable link gets its own screen; password problems go next to the field. */
export function mapResetPasswordError(error: ApiError): ResetErrorOutcome {
  if (error.code === 'INVALID_RESET_TOKEN') return { kind: 'invalid-link' };
  const mapped = mapChangePasswordError(error);
  const fieldErrors: AuthFormErrors<NewPasswordValues> = {
    newPassword: mapped.fieldErrors.newPassword,
    confirmNewPassword: mapped.fieldErrors.confirmNewPassword,
  };
  const banner =
    mapped.banner === null ? null : error.message || 'Could not reset your password. Please try again.';
  return { kind: 'form', fieldErrors, banner };
}
