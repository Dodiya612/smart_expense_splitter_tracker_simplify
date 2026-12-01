import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';
import { archivedLabel } from '../utils/archivedGroups';

export interface ArchivedGroupBannerProps {
  archivedAt?: string;
}

/** "Archived" notice on a read-only group (B15): icon and text, never colour alone. */
export function ArchivedGroupBanner({ archivedAt }: ArchivedGroupBannerProps) {
  const theme = useTheme();
  const label = archivedLabel(archivedAt);
  return (
    <View
      accessibilityRole="summary"
      accessibilityLabel={`${label}. This group is read-only.`}
      style={[
        styles.row,
        {
          gap: theme.spacing.sm,
          padding: theme.spacing.md,
          borderRadius: theme.radii.md,
          backgroundColor: theme.colors.surfaceMuted,
        },
      ]}>
      <Ionicons name="archive-outline" size={20} color={theme.colors.textPrimary} />
      <View style={styles.text}>
        <AppText variant="bodyStrong">{label}</AppText>
        <AppText variant="small" color="textSecondary">
          This group is read-only. You can see its expenses and balances, but nothing can be added or changed.
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  text: { flex: 1 },
});
