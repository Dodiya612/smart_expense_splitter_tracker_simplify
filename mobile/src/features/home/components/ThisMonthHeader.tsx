import React from 'react';
import { StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { useIsWideLayout } from '@/hooks/useIsWideLayout';
import { useTheme } from '@/theme';
import { formatPaiseToInr } from '../utils/dashboardSummary';

export interface ThisMonthHeaderProps {
  monthLabel: string;
  totalSpentPaise: number;
  /** Optional element shown at the end of the title row (the notification bell). */
  trailing?: React.ReactNode;
}

export function ThisMonthHeader({ monthLabel, totalSpentPaise, trailing }: ThisMonthHeaderProps) {
  const theme = useTheme();
  const isWide = useIsWideLayout();
  const formattedTotal = formatPaiseToInr(totalSpentPaise);

  return (
    <View
      accessibilityRole="header"
      accessibilityLabel={`Monthly summary for ${monthLabel}. Total spending is ${formattedTotal}`}
      style={[styles.container, { gap: isWide ? theme.spacing.xxl : theme.spacing.xl }]}
    >
      {/* Mobile: brand + actions. Desktop: screen title + month + actions. */}
      <View style={[styles.titleRow, { gap: theme.spacing.sm }]}>
        {isWide ? (
          <View>
            <AppText variant="title" color="textPrimary">
              Home
            </AppText>
            <AppText variant="caption" color="textSecondary">
              {monthLabel}
            </AppText>
          </View>
        ) : (
          <AppText variant="section" color="textPrimary" style={styles.brand}>
            Coinscious
          </AppText>
        )}
        <View style={[styles.trailingRow, { gap: theme.spacing.sm }]}>{trailing}</View>
      </View>

      <View style={[styles.amountContainer, { gap: theme.spacing.xs }]}>
        <AppText variant="section" color="textSecondary">
          {`Spent in ${monthLabel}`}
        </AppText>
        <AppText variant="moneyLarge" color="textPrimary" numberOfLines={1} adjustsFontSizeToFit>
          {formattedTotal}
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
  },
  brand: {
    letterSpacing: 2,
  },
  trailingRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  amountContainer: {
    width: '100%',
  },
});
