import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { AuthErrorBanner } from '@/features/auth/components/AuthErrorBanner';
import { useGoogleSignIn } from '@/features/auth/hooks/useGoogleSignIn';
import { isGoogleSignInAvailable } from '@/features/auth/utils/googleSignIn';
import { useTheme } from '@/theme';

const WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '';

export interface GoogleSignInSectionProps {
  /** Called after the app's tokens are stored; navigate exactly as after a password login. */
  onSignedIn: () => void;
  /** Disables the button while the email form is submitting. */
  disabled?: boolean;
}

/** "or" divider and "Continue with Google" (T-75). Renders nothing unless on web with a client id. */
export function GoogleSignInSection({ onSignedIn, disabled = false }: GoogleSignInSectionProps) {
  if (!isGoogleSignInAvailable(Platform.OS, WEB_CLIENT_ID)) return null;
  return <GoogleSignInButton onSignedIn={onSignedIn} disabled={disabled} />;
}

function GoogleSignInButton({ onSignedIn, disabled }: Required<GoogleSignInSectionProps>) {
  const theme = useTheme();
  const google = useGoogleSignIn(WEB_CLIENT_ID, onSignedIn);
  const divider = [styles.line, { backgroundColor: theme.colors.border }];

  return (
    <View style={{ gap: theme.spacing.md }}>
      <View style={[styles.dividerRow, { gap: theme.spacing.sm }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={divider} />
        <AppText variant="small" color="textSecondary">
          or
        </AppText>
        <View style={divider} />
      </View>
      <Button
        label="Continue with Google"
        variant="outline"
        icon="logo-google"
        fullWidth
        loading={google.isSigningIn}
        disabled={disabled || !google.isReady || google.isSigningIn}
        accessibilityHint="Opens Google in a popup to sign you in"
        onPress={() => void google.start()}
      />
      {google.error ? (
        <AuthErrorBanner message={google.error} isRetryable onRetry={() => void google.start()} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  dividerRow: { flexDirection: 'row', alignItems: 'center' },
  line: { flex: 1, height: StyleSheet.hairlineWidth },
});
