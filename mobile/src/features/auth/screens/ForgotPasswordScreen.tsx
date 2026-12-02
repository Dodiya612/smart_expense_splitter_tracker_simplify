/**
 * Forgot password (US-04): enter an email address and get a reset link by email. The same
 * message is shown whether or not an account exists for the address.
 */

import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Href, router } from 'expo-router';
import { AppInput } from '@/components/ui/AppInput';
import { Button } from '@/components/ui/Button';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { AuthErrorBanner } from '@/features/auth/components/AuthErrorBanner';
import { AuthHeader } from '@/features/auth/components/AuthHeader';
import { AuthNoticeCard } from '@/features/auth/components/AuthNoticeCard';
import { useForgotPassword } from '@/features/auth/hooks/usePasswordReset';
import { RESET_LINK_SENT_MESSAGE, validateForgotPasswordEmail } from '@/features/auth/utils/passwordReset';
import { useTheme } from '@/theme';

const LOGIN = '/login' as Href;

export function ForgotPasswordScreen() {
  const theme = useTheme();
  const { requestLink, isLoading, error, sent } = useForgotPassword();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>();

  const handleSubmit = async () => {
    const problem = validateForgotPasswordEmail(email);
    setFieldError(problem);
    if (problem) return;
    await requestLink(email.trim());
  };

  const backToLogin = () => router.replace(LOGIN);

  return (
    <ScreenContainer scrollable contentContainerStyle={{ paddingTop: theme.spacing.xxl }}>
      <View style={[styles.content, { gap: theme.spacing.xl }]}>
        <AuthHeader title="Forgot password" subtitle="We'll email you a link to choose a new password" />
        {sent ? (
          <AuthNoticeCard
            icon="mail-outline"
            tone="positive"
            title="Check your email"
            message={RESET_LINK_SENT_MESSAGE}
            actionLabel="Back to login"
            onAction={backToLogin}
          />
        ) : (
          <View style={[styles.content, { gap: theme.spacing.md }]}>
            {error ? (
              <AuthErrorBanner message={error.message} isRetryable={error.isRetryable} onRetry={handleSubmit} />
            ) : null}
            <AppInput
              label="Email address"
              value={email}
              onChangeText={(text) => {
                setEmail(text);
                if (fieldError) setFieldError(undefined);
              }}
              placeholder="name@example.in"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              textContentType="emailAddress"
              returnKeyType="send"
              onSubmitEditing={handleSubmit}
              error={fieldError}
              disabled={isLoading}
            />
            <Button
              label="Send reset link"
              fullWidth
              loading={isLoading}
              disabled={isLoading}
              onPress={handleSubmit}
            />
            <Button label="Back to login" variant="outline" fullWidth disabled={isLoading} onPress={backToLogin} />
          </View>
        )}
      </View>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content: { width: '100%' },
});
