import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AppCard } from '@/components/ui/AppCard';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';

export interface ArchivedGroupsLinkProps {
  count: number;
  onPress: () => void;
}

/** "Archived groups" row at the bottom of the Groups list (B15); shown only when there are any. */
export function ArchivedGroupsLink({ count, onPress }: ArchivedGroupsLinkProps) {
  const theme = useTheme();
  const label = `Archived groups (${count})`;
  return (
    <View style={{ marginTop: theme.spacing.lg }}>
      <AppCard onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
        accessibilityHint="Opens your archived groups, read-only">
        <View style={[styles.row, { gap: theme.spacing.md }]}>
          <Ionicons name="archive-outline" size={20} color={theme.colors.textPrimary} />
          <AppText variant="bodyStrong" style={styles.text}>
            {label}
          </AppText>
          <Ionicons name="chevron-forward" size={20} color={theme.colors.textSecondary} />
        </View>
      </AppCard>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  text: { flex: 1 },
});
