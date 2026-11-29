/** "Ask AI" button for the Home header, next to the notification bell (T-58 / US-24). */

import React from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { Href, router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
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
          width: theme.minTouchTarget,
          height: theme.minTouchTarget,
          borderRadius: theme.radii.pill,
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
        },
        pressed && styles.pressed,
      ]}>
      <Ionicons name="sparkles-outline" size={22} color={theme.colors.textPrimary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  pressed: { opacity: 0.6 },
});
