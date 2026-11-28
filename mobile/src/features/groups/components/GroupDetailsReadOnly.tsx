import React from 'react';
import { View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';
import type { GroupDetail } from '../types';
import { groupTypeInfo } from '../utils/groupDisplay';

export interface GroupDetailsReadOnlyProps {
  group: GroupDetail;
}

/** What a plain member sees on the group settings screen (T-59 / US-21). */
export function GroupDetailsReadOnly({ group }: GroupDetailsReadOnlyProps) {
  const theme = useTheme();
  const rows: { label: string; value: string }[] = [
    { label: 'Name', value: group.name },
    { label: 'Type', value: groupTypeInfo(group.type).label },
    { label: 'Description', value: group.description ?? 'No description' },
  ];

  return (
    <View style={{ gap: theme.spacing.md }}>
      {rows.map((row) => (
        <View key={row.label} accessible accessibilityLabel={`${row.label}: ${row.value}`}>
          <AppText variant="caption" color="textSecondary">
            {row.label}
          </AppText>
          <AppText variant="body">{row.value}</AppText>
        </View>
      ))}
      <AppText variant="small" color="textSecondary">
        Only group admins can change these details or members&apos; roles.
      </AppText>
    </View>
  );
}
