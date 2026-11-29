import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Href, router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';
import type { ProfileMenuItem } from '../utils/profileMenu';

export interface ProfileMenuRowProps {
  item: ProfileMenuItem;
  isLast: boolean;
}

/** One link on the Profile tab; same look as the link row on the notification settings screen. */
export function ProfileMenuRow({ item, isLast }: ProfileMenuRowProps) {
  const theme = useTheme();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={item.label}
      accessibilityHint={item.hint}
      onPress={() => router.push(item.route as Href)}
      style={({ pressed }) => [
        styles.row,
        {
          minHeight: theme.minTouchTarget,
          paddingVertical: theme.spacing.md,
          gap: theme.spacing.md,
          borderBottomColor: theme.colors.border,
          borderBottomWidth: isLast ? 0 : StyleSheet.hairlineWidth,
        },
        pressed && styles.pressed,
      ]}>
      <Ionicons name={item.icon} size={20} color={theme.colors.textPrimary} />
      <View style={styles.text}>
        <AppText variant="bodyStrong">{item.label}</AppText>
        <AppText variant="small" color="textSecondary">
          {item.hint}
        </AppText>
      </View>
      <Ionicons name="chevron-forward" size={20} color={theme.colors.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  text: { flex: 1, gap: 2 },
  pressed: { opacity: 0.7 },
});
