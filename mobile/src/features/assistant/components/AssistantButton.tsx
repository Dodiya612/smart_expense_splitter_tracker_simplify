/** "Ask AI" button for the Home header, next to the notification bell (T-58 / US-24). */

import React from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { Href, router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';

export function AssistantButton() {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Ask the AI assistant"
      accessibilityHint="Opens a chat where you can ask about your spending"
      onPress={() => router.push('/assistant' as Href)}
      hitSlop={theme.spacing.xs}
      style={({ pressed }) => [
        styles.button,
        {
          minHeight: theme.minTouchTarget,
          borderRadius: theme.radii.pill,
          paddingHorizontal: theme.spacing.lg,
          gap: theme.spacing.xs,
          backgroundColor: pressed ? theme.colors.actionSoftPressed : theme.colors.actionSoft,
        },
      ]}>
      <Ionicons name="sparkles-outline" size={18} color={theme.colors.textPrimary} />
      <AppText variant="bodyStrong" color="textPrimary">
        Ask AI
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
});
