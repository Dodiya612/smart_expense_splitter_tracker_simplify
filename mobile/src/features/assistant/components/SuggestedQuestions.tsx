/**
 * Tappable suggested questions (T-58 / US-24). Tapping one asks it straight away.
 */

import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';

export interface SuggestedQuestionsProps {
  questions: readonly string[];
  onAsk: (question: string) => void;
  disabled?: boolean;
  /** Read out before the chips, e.g. "Try asking". */
  title?: string;
}

export function SuggestedQuestions({ questions, onAsk, disabled = false, title }: SuggestedQuestionsProps) {
  const theme = useTheme();
  if (questions.length === 0) return null;

  return (
    <View style={{ gap: theme.spacing.sm }}>
      {title ? (
        <AppText variant="caption" color="textSecondary" accessibilityRole="header">
          {title}
        </AppText>
      ) : null}
      <View style={[styles.wrap, { gap: theme.spacing.sm }]}>
        {questions.map((q) => (
          <Pressable
            key={q}
            accessibilityRole="button"
            accessibilityLabel={`Ask: ${q}`}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={() => onAsk(q)}
            style={({ pressed }) => [
              styles.chip,
              {
                minHeight: theme.minTouchTarget,
                borderRadius: theme.radii.pill,
                borderColor: 'transparent',
                backgroundColor: pressed ? theme.colors.actionSoftPressed : theme.colors.actionSoft,
                paddingHorizontal: theme.spacing.md,
                paddingVertical: theme.spacing.xs,
                opacity: disabled ? 0.5 : 1,
              },
            ]}>
            <AppText variant="small" color="textPrimary">
              {q}
            </AppText>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  chip: {
    borderWidth: 1,
    justifyContent: 'center',
    maxWidth: '100%',
  },
});
