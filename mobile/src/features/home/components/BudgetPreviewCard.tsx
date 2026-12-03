import React from 'react';
import { DimensionValue, Pressable, StyleSheet, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';
import type { BudgetSummary } from '../types';
import { formatPaiseToInr } from '../utils/dashboardSummary';

export interface BudgetPreviewCardProps {
  budget: BudgetSummary;
}

/** Budget progress under the monthly figure: a flat bar, what is left, and a Budgets action. */
export function BudgetPreviewCard({ budget }: BudgetPreviewCardProps) {
  const theme = useTheme();

  const hasLimit = budget.monthlyLimitPaise > 0;
  const isOverBudget = hasLimit && budget.remainingPaise < 0;
  const safePercentage = Math.max(0, Math.min(100, isNaN(budget.percentageSpent) ? 0 : budget.percentageSpent));
  const progressWidth: DimensionValue = `${safePercentage}%`;
  const isWarning = !isOverBudget && safePercentage >= 80;

  const getProgressColor = () => {
    if (isOverBudget) return theme.colors.negative.fill;
    if (isWarning) return theme.colors.warning.fill;
    return theme.colors.primary;
  };

  const formattedLimit = formatPaiseToInr(budget.monthlyLimitPaise);
  const formattedRemaining = isOverBudget
    ? `${formatPaiseToInr(Math.abs(budget.remainingPaise))} over budget`
    : `+${formatPaiseToInr(budget.remainingPaise)} remaining`;
  const statusText = isOverBudget
    ? `${formatPaiseToInr(Math.abs(budget.remainingPaise))} over your ${formattedLimit} budget`
    : `${formatPaiseToInr(budget.remainingPaise)} left of ${formattedLimit}`;

  const a11yLabel = hasLimit
    ? `Monthly budget preview. Limit ${formattedLimit}, spent ${safePercentage} percent, ${formattedRemaining}.`
    : 'Monthly budget preview. No budget limit configured.';

  return (
    // The whole budget section is one pressable card (as before the redesign); the
    // "Budgets" pill is part of it, so there is no nested button on web.
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      accessibilityHint="Navigates to the Budgets screen"
      onPress={() => router.push('/budgets' as Href)}
      style={({ pressed }) => [
        styles.container,
        {
          gap: theme.spacing.md,
          minHeight: theme.minTouchTarget,
          borderRadius: theme.radii.md,
          backgroundColor: pressed ? theme.colors.actionSoft : 'transparent',
        },
      ]}>
      <View style={{ gap: theme.spacing.sm }}>
        <View style={[styles.track, { backgroundColor: theme.colors.selected, borderRadius: theme.radii.pill }]}>
          <View
            style={[
              styles.fill,
              { backgroundColor: getProgressColor(), borderRadius: theme.radii.pill, width: progressWidth },
            ]}
          />
        </View>

        {hasLimit ? (
          <View style={[styles.footer, { gap: theme.spacing.xs }]}>
            <AppText variant="small" color={isOverBudget ? 'negative' : 'textPrimary'}>
              {statusText}
            </AppText>
            <AppText
              variant="caption"
              color={isOverBudget ? 'negative' : isWarning ? 'warning' : 'textSecondary'}>
              {isOverBudget
                ? `Over budget · ${safePercentage}% used`
                : isWarning
                  ? `Nearing limit · ${safePercentage}% of budget`
                  : `${safePercentage}% of budget`}
            </AppText>
          </View>
        ) : (
          <AppText variant="small" color="textSecondary">
            No budget limit set for this month
          </AppText>
        )}
      </View>

      {/* Soft "Budgets" pill: same geometry as Button's soft variant; the card handles the press. */}
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[
          styles.pill,
          {
            minHeight: theme.minTouchTarget,
            borderRadius: theme.radii.pill,
            paddingHorizontal: theme.spacing.xl,
            gap: theme.spacing.sm,
            backgroundColor: theme.colors.actionSoft,
          },
        ]}>
        <Ionicons name="wallet-outline" size={18} color={theme.colors.textPrimary} />
        <AppText variant="bodyStrong" color="textPrimary">
          Budgets
        </AppText>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  track: {
    width: '100%',
    height: 6,
    overflow: 'hidden',
  },
  fill: {
    height: 6,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
});
