import React, { useState } from 'react';
import { View } from 'react-native';
import { Href, router } from 'expo-router';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useAuth } from '@/features/auth/context/AuthContext';
import { useTheme } from '@/theme';
import { SIGN_OUT_DIALOG, SIGNED_OUT_ROUTE } from '../utils/profileMenu';

/**
 * "Sign out" with a confirm step. Uses the app's ConfirmDialog (a Modal), which also
 * works on react-native-web, unlike Alert.alert with buttons.
 *
 * logout() always clears the stored tokens, even if the server call fails. Afterwards
 * the whole stack is dismissed and replaced by the login screen, so Back cannot return
 * to the tabs; the tabs layout also redirects to login whenever no one is signed in.
 */
export function SignOutSection() {
  const theme = useTheme();
  const { logout } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const signOut = async () => {
    setIsSigningOut(true);
    try {
      await logout();
    } catch {
      // Only the server call failed; logout() has already cleared the session on this device.
    } finally {
      setIsSigningOut(false);
      setIsOpen(false);
    }
    if (router.canDismiss()) router.dismissAll();
    router.replace(SIGNED_OUT_ROUTE as Href);
  };

  return (
    <View style={{ gap: theme.spacing.sm }}>
      <Button
        label="Sign out"
        variant="destructive"
        fullWidth
        disabled={isSigningOut}
        accessibilityHint="Asks you to confirm, then signs you out of this device"
        onPress={() => setIsOpen(true)}
      />
      <ConfirmDialog
        visible={isOpen}
        title={SIGN_OUT_DIALOG.title}
        message={SIGN_OUT_DIALOG.message}
        confirmLabel={SIGN_OUT_DIALOG.confirmLabel}
        cancelLabel={SIGN_OUT_DIALOG.cancelLabel}
        onConfirm={() => void signOut()}
        onCancel={() => setIsOpen(false)}
        isLoading={isSigningOut}
      />
    </View>
  );
}
