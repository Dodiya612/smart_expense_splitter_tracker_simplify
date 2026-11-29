import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AppCard } from '@/components/ui/AppCard';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { initials } from '@/features/groups/utils/groupDisplay';
import type { AuthUser } from '@/services/api/types';
import { useTheme } from '@/theme';

export interface ProfileHeaderCardProps {
  user: AuthUser | null;
  isRefreshing: boolean;
  error: string | null;
  onRetry: () => void;
}

/** Name and email of the signed-in user, with loading and error-with-retry states. */
export function ProfileHeaderCard({ user, isRefreshing, error, onRetry }: ProfileHeaderCardProps) {
  const theme = useTheme();

  if (!user) {
    return (
      <AppCard style={[styles.center, { padding: theme.spacing.xl, gap: theme.spacing.md }]}>
        {error ? (
          <>
            <AppText variant="body" color="textSecondary" accessibilityRole="alert" style={styles.centerText}>
              {error}
            </AppText>
            <Button label="Try again" variant="outline" onPress={onRetry} accessibilityLabel="Try loading your details again" />
          </>
        ) : (
          <ActivityIndicator color={theme.colors.primary} accessibilityLabel="Loading your details" />
        )}
      </AppCard>
    );
  }

  return (
    <AppCard style={{ gap: theme.spacing.md }}>
      <View
        style={[styles.row, { gap: theme.spacing.md }]}
        accessible
        accessibilityLabel={`Signed in as ${user.name}, ${user.email}`}>
        <View
          style={[
            styles.avatar,
            {
              width: theme.minTouchTarget + theme.spacing.md,
              height: theme.minTouchTarget + theme.spacing.md,
              borderRadius: theme.radii.pill,
              backgroundColor: theme.colors.surfaceMuted,
            },
          ]}>
          <AppText variant="heading">{initials(user.name)}</AppText>
        </View>
        <View style={styles.text}>
          <AppText variant="heading" numberOfLines={1}>
            {user.name}
          </AppText>
          <AppText variant="small" color="textSecondary" numberOfLines={1}>
            {user.email}
          </AppText>
        </View>
        {isRefreshing ? <ActivityIndicator size="small" color={theme.colors.textSecondary} /> : null}
      </View>
      {error ? (
        <View style={[styles.row, { gap: theme.spacing.sm }]} accessibilityRole="alert">
          <Ionicons name="alert-circle-outline" size={18} color={theme.colors.negative.text} />
          <AppText variant="small" color="textSecondary" style={styles.text}>
            {error}
          </AppText>
          <Button label="Try again" variant="outline" onPress={onRetry} accessibilityLabel="Try loading your details again" />
        </View>
      ) : null}
    </AppCard>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  avatar: { alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1 },
  center: { alignItems: 'center' },
  centerText: { textAlign: 'center' },
});
