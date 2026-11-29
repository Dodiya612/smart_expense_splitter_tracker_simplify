import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AppCard } from '@/components/ui/AppCard';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useTheme } from '@/theme';

export interface DashboardErrorStateProps {
  message: string;
  onRetry: () => void;
  /** True when older figures are still on screen and only the refresh failed. */
  compact?: boolean;
}

/** Error with retry for the Home dashboard (US-10). */
export function DashboardErrorState({ message, onRetry, compact = false }: DashboardErrorStateProps) {
  const theme = useTheme();

  if (compact) {
    return (
      <AppCard style={[styles.row, { gap: theme.spacing.sm }]} accessibilityRole="alert">
        <Ionicons name="alert-circle-outline" size={20} color={theme.colors.negative.text} />
        <AppText variant="small" color="textSecondary" style={styles.flex}>
          {`Couldn't refresh your figures. ${message}`}
        </AppText>
        <Button label="Try again" variant="outline" onPress={onRetry} accessibilityLabel="Try loading the dashboard again" />
      </AppCard>
    );
  }

  return (
    <AppCard style={[styles.center, { padding: theme.spacing.xl, gap: theme.spacing.md }]} accessibilityRole="alert">
      <Ionicons name="alert-circle-outline" size={40} color={theme.colors.negative.text} />
      <View style={[styles.center, { gap: theme.spacing.xs }]}>
        <AppText variant="heading" color="textPrimary" style={styles.centerText}>
          Could not load your dashboard
        </AppText>
        <AppText variant="body" color="textSecondary" style={styles.centerText}>
          {`${message} Check your connection and try again.`}
        </AppText>
      </View>
      <Button label="Try again" variant="primary" fullWidth onPress={onRetry} accessibilityLabel="Try loading the dashboard again" />
    </AppCard>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  flex: { flex: 1 },
  center: { alignItems: 'center' },
  centerText: { textAlign: 'center' },
});
