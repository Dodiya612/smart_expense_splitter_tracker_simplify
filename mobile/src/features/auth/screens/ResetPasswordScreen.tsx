/**
 * Reset password (US-04): opened from the emailed link /reset-password?token=...
 * New password and confirmation with the same strength rules and meter as change password.
 * A missing, used or expired link shows a plain message and a way to ask for a new one.
 */

import React, { useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { Href, router, useLocalSearchParams } from 'expo-router';
import { AppInput } from '@/components/ui/AppInput';
import { Button } from '@/components/ui/Button';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { AuthErrorBanner } from '@/features/auth/components/AuthErrorBanner';
import { AuthHeader } from '@/features/auth/components/AuthHeader';
import { AuthNoticeCard } from '@/features/auth/components/AuthNoticeCard';
import { PasswordStrengthMeter } from '@/features/auth/components/PasswordStrengthMeter';
import { useResetPassword } from '@/features/auth/hooks/usePasswordReset';
import { passwordRequirements, type NewPasswordValues } from '@/features/auth/utils/changePassword';
import { estimatePasswordStrength } from '@/features/auth/utils/passwordStrength';
import {
  EMPTY_RESET_VALUES,
  INVALID_LINK_MESSAGE,
  canSubmitResetPassword,
  mapResetPasswordError,
  readResetToken,
} from '@/features/auth/utils/passwordReset';
import type { AuthFormErrors } from '@/features/auth/types';
import { useTheme } from '@/theme';

export function ResetPasswordScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ token?: string | string[] }>();
  const token = readResetToken(params.token);
  const { resetPassword, isLoading, done } = useResetPassword();
  const confirmRef = useRef<TextInput>(null);
  const [values, setValues] = useState<NewPasswordValues>(EMPTY_RESET_VALUES);
  const [fieldErrors, setFieldErrors] = useState<AuthFormErrors<NewPasswordValues>>({});
  const [banner, setBanner] = useState<{ message: string; retryable: boolean } | null>(null);
  const [linkInvalid, setLinkInvalid] = useState(false);

  const strength = estimatePasswordStrength(values.newPassword);
  const requirements = passwordRequirements(values);
  const canSubmit = canSubmitResetPassword(values) && !isLoading;
  const mismatch = values.confirmNewPassword.length > 0 && values.confirmNewPassword !== values.newPassword;
  const toLogin = () => router.replace('/login' as Href);
  const toForgot = () => router.replace('/forgot-password' as Href);

  const handleChange = (field: keyof NewPasswordValues, text: string) => {
    setValues((prev) => ({ ...prev, [field]: text }));
    setFieldErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));
    setBanner(null);
  };

  const handleSubmit = async () => {
    if (!canSubmit || !token) return;
    const error = await resetPassword(token, values.newPassword);
    if (!error) {
      setValues(EMPTY_RESET_VALUES); // do not keep passwords in memory
      return;
    }
    const outcome = mapResetPasswordError(error);
    if (outcome.kind === 'invalid-link') {
      setLinkInvalid(true);
      return;
    }
    setFieldErrors(outcome.fieldErrors);
    setBanner(outcome.banner ? { message: outcome.banner, retryable: error.isRetryable } : null);
  };

  let body: React.ReactNode;
  if (done) {
    body = (
      <AuthNoticeCard icon="shield-checkmark-outline" tone="positive" title="Password changed"
        message="Your password has been reset and every device was signed out. Log in with your new password."
        actionLabel="Go to login" onAction={toLogin} />
    );
  } else if (!token || linkInvalid) {
    body = (
      <AuthNoticeCard icon="alert-circle-outline" tone="warning" title="Link not valid"
        message={`${INVALID_LINK_MESSAGE} Reset links work once and for 30 minutes.`}
        actionLabel="Request a new link" onAction={toForgot} secondaryLabel="Back to login" onSecondary={toLogin} />
    );
  } else {
    const common = { secureTextEntry: true, autoCapitalize: 'none', autoCorrect: false, disabled: isLoading } as const;
    body = (
      <View style={[styles.content, { gap: theme.spacing.md }]}>
        {banner ? <AuthErrorBanner message={banner.message} isRetryable={banner.retryable} onRetry={handleSubmit} /> : null}
        <AppInput {...common} label="New password" value={values.newPassword}
          onChangeText={(t) => handleChange('newPassword', t)} placeholder="At least 10 characters"
          autoComplete="new-password" textContentType="newPassword" returnKeyType="next"
          onSubmitEditing={() => confirmRef.current?.focus()} error={fieldErrors.newPassword} />
        <PasswordStrengthMeter strength={strength} requirements={requirements} />
        <AppInput {...common} ref={confirmRef} label="Confirm new password" value={values.confirmNewPassword}
          onChangeText={(t) => handleChange('confirmNewPassword', t)} autoComplete="new-password"
          textContentType="newPassword" returnKeyType="done" onSubmitEditing={handleSubmit}
          error={fieldErrors.confirmNewPassword ?? (mismatch ? 'Passwords do not match.' : undefined)} />
        <Button label="Set new password" fullWidth loading={isLoading} disabled={!canSubmit}
          accessibilityHint={canSubmit ? undefined : 'Complete every requirement above to continue'}
          onPress={handleSubmit} />
      </View>
    );
  }

  return (
    <ScreenContainer scrollable contentContainerStyle={{ paddingTop: theme.spacing.xxl }}>
      <View style={[styles.content, { gap: theme.spacing.xl }]}>
        <AuthHeader title="Choose a new password" subtitle="This signs you out on every device" />
        {body}
      </View>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content: { width: '100%' },
});
