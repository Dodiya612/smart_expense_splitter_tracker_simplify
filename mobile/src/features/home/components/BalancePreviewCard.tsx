import React from 'react';
import { StyleSheet, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useTheme } from '@/theme';
import type { BalanceSummary } from '../types';
import { formatPaiseToInr } from '../utils/dashboardSummary';

export interface BalancePreviewCardProps {
  balances: BalanceSummary;
}

export function BalancePreviewCard({ balances }: BalancePreviewCardProps) {
  const theme = useTheme();

  const formattedOwed = `+${formatPaiseToInr(balances.youAreOwedPaise)}`;
  const formattedOwe = `-${formatPaiseToInr(balances.youOwePaise)}`;
  const hasZeroBalances = balances.youAreOwedPaise === 0 && balances.youOwePaise === 0;

  const a11yLabel = hasZeroBalances
    ? 'Balances overview. No balances to show yet.'
    : `Balances overview.${balances.isProvisional ? ' Provisional figures:' : ''} You are owed ${formattedOwed}, you owe ${formattedOwe}.`;

  return (
    <View style={[styles.container, { gap: theme.spacing.md }]}>
      {/* ── Section header ─────────────────────────────────────── */}
      <View style={[styles.headerRow, { gap: theme.spacing.sm }]}>
        <View style={[styles.titleRow, { gap: theme.spacing.sm }]}>
          <AppText variant="section" color="textSecondary" accessibilityRole="header">
            Group balances
          </AppText>
          {balances.isProvisional ? (
            <View
              style={[
                styles.badge,
                {
                  backgroundColor: theme.colors.surfaceMuted,
                  borderRadius: theme.radii.pill,
                  paddingHorizontal: theme.spacing.sm,
                  paddingVertical: 2,
                },
              ]}>
              <AppText variant="caption" color="textSecondary">
                Provisional
              </AppText>
            </View>
          ) : null}
        </View>
        <Button
          label="View groups"
          variant="secondary"
          accessibilityHint="Opens your groups"
          onPress={() => router.push('/(tabs)/groups' as Href)}
        />
      </View>

      {/* ── Figures ───────────────────────────────────────────── */}
      <View accessible accessibilityRole="summary" accessibilityLabel={a11yLabel}>
        {hasZeroBalances ? (
          <AppText variant="small" color="textSecondary">
            No balances to show yet.
          </AppText>
        ) : (
          <View
            style={[
              styles.balanceGrid,
              { borderTopColor: theme.colors.border, borderBottomColor: theme.colors.border },
            ]}>
            <View style={[styles.balanceCell, { paddingVertical: theme.spacing.lg, gap: theme.spacing.xs }]}>
              <AppText variant="caption" color="textSecondary">
                {"You're owed"}
              </AppText>
              <AppText variant="heading" color="positive" numberOfLines={1} adjustsFontSizeToFit style={styles.figure}>
                {formattedOwed}
              </AppText>
            </View>
            <View style={[styles.divider, { backgroundColor: theme.colors.border, marginVertical: theme.spacing.md }]} />
            <View
              style={[
                styles.balanceCell,
                { paddingVertical: theme.spacing.lg, paddingLeft: theme.spacing.lg, gap: theme.spacing.xs },
              ]}>
              <AppText variant="caption" color="textSecondary">
                You owe
              </AppText>
              <AppText variant="heading" color="negative" numberOfLines={1} adjustsFontSizeToFit style={styles.figure}>
                {formattedOwe}
              </AppText>
            </View>
          </View>
        )}
      </View>

      <AppText variant="caption" color="textSecondary">
        {balances.isProvisional
          ? 'Provisional figures · they update once all group expenses are loaded'
          : 'Across all your groups, from the ledger'}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    flexShrink: 1,
  },
  badge: {
    alignSelf: 'center',
  },
  balanceGrid: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderTopWidth: 1,
    borderBottomWidth: 1,
  },
  balanceCell: {
    flex: 1,
  },
  divider: {
    width: 1,
  },
  figure: {
    fontVariant: ['tabular-nums'],
  },
});
