import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Href, router } from 'expo-router';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { CategoryIcon } from '@/features/expenses/components/CategoryIcon';
import { useIsWideLayout } from '@/hooks/useIsWideLayout';
import { useTheme } from '@/theme';
import { CATEGORIES, PAYMENT_MODE_LABELS } from '@/features/expenses/types';
import type { Expense } from '@/features/expenses/types';
import { recentExpenseAmounts } from '../utils/dashboardSummary';

export interface RecentExpensesCardProps {
  expenses: Expense[];
}

export function RecentExpensesCard({ expenses }: RecentExpensesCardProps) {
  const theme = useTheme();
  const isWide = useIsWideLayout();

  const handleAddPress = () => {
    router.push('/add-expense' as Href);
  };

  // Full history lives in the (hidden) Expenses tab, so the tab bar stays visible there.
  const handleSeeAllPress = () => {
    router.push('/(tabs)/expenses' as Href);
  };

  // Same detail route and params the Expenses history screen uses.
  const handleExpensePress = (expense: Expense) => {
    router.push({
      pathname: '/expense-detail',
      params: { expense: JSON.stringify(expense) },
    } as Href);
  };

  const displayExpenses = expenses.slice(0, 3);
  const divider = { borderBottomColor: theme.colors.border, borderBottomWidth: 1 };

  return (
    <View style={[styles.container, { gap: theme.spacing.sm }]}>
      {/* ── Section header ─────────────────────────────────────── */}
      <View style={[styles.headerRow, { gap: theme.spacing.sm }]}>
        <AppText variant="section" color="textSecondary" accessibilityRole="header">
          Recent expenses
        </AppText>
        <View style={[styles.actions, { gap: theme.spacing.sm }]}>
          <Button
            label="See all"
            variant="secondary"
            accessibilityRole="link"
            accessibilityLabel="See all expenses"
            accessibilityHint="Opens your full expense history"
            onPress={handleSeeAllPress}
          />
          <Button
            label="Add"
            icon="add"
            variant="outline"
            accessibilityLabel="Add expense"
            accessibilityHint="Navigates to the Add Expense modal"
            onPress={handleAddPress}
          />
        </View>
      </View>

      {/* ── Desktop table header ───────────────────────────────── */}
      {isWide ? (
        <View
          style={[styles.row, divider, { paddingVertical: theme.spacing.sm, gap: theme.spacing.lg }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants">
          {['Description', 'Category', 'Date', 'Paid with'].map((h, i) => (
            <AppText key={h} variant="section" color="textSecondary" style={COLUMN_STYLES[i]}>
              {h}
            </AppText>
          ))}
          <AppText variant="section" color="textSecondary" style={[styles.colAmount, styles.alignRight]}>
            Amount
          </AppText>
        </View>
      ) : null}

      {/* ── Expenses (latest from the API) ─────────────────────── */}
      <View style={styles.listContainer}>
        {displayExpenses.map((expense, index) => {
          const category = CATEGORIES.find((c) => c.id === expense.categoryId);
          const { amount: formattedAmount, shareOf } = recentExpenseAmounts(expense);
          const isLast = index === displayExpenses.length - 1;
          const title = expense.notes || category?.label || 'Expense';
          const paidWith = PAYMENT_MODE_LABELS[expense.paymentMode] || expense.paymentMode;

          return (
            <Pressable
              key={expense.id}
              accessibilityRole="button"
              accessibilityLabel={`${title}, ${formattedAmount}${shareOf ? `, ${shareOf.toLowerCase()},` : ''} on ${expense.date}`}
              accessibilityHint="Opens the expense details"
              onPress={() => handleExpensePress(expense)}
              style={({ pressed }) => [
                styles.row,
                isLast ? null : divider,
                {
                  paddingVertical: theme.spacing.md,
                  gap: isWide ? theme.spacing.lg : theme.spacing.md,
                  minHeight: theme.minTouchTarget,
                },
                pressed && { backgroundColor: theme.colors.actionSoft },
              ]}>
              {isWide ? (
                <>
                  <View style={[styles.colDescription, styles.inline, { gap: theme.spacing.md }]}>
                    <CategoryIcon categoryId={category?.id} size={32} />
                    <AppText variant="body" color="textPrimary" numberOfLines={1} style={styles.shrink}>
                      {title}
                    </AppText>
                  </View>
                  <AppText variant="small" color="textSecondary" numberOfLines={1} style={styles.colCategory}>
                    {category?.label ?? '—'}
                  </AppText>
                  <AppText variant="small" color="textSecondary" style={styles.colDate}>
                    {expense.date}
                  </AppText>
                  <AppText variant="small" color="textSecondary" style={styles.colPaid}>
                    {expense.isRecurring ? `${paidWith} · Recurring` : paidWith}
                  </AppText>
                  <View style={[styles.colAmount, styles.alignEnd]}>
                    <AppText variant="money" color="textPrimary">
                      {formattedAmount}
                    </AppText>
                    {shareOf ? (
                      <AppText variant="caption" color="textSecondary">
                        {shareOf}
                      </AppText>
                    ) : null}
                  </View>
                </>
              ) : (
                <>
                  <CategoryIcon categoryId={category?.id} />
                  <View style={[styles.shrink, { gap: 2 }]}>
                    <AppText variant="body" color="textPrimary" numberOfLines={1}>
                      {title}
                    </AppText>
                    <AppText variant="caption" color="textSecondary" numberOfLines={1}>
                      {[category?.label, expense.date, paidWith, expense.isRecurring ? 'Recurring' : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </AppText>
                    {shareOf ? (
                      <AppText variant="caption" color="textSecondary">
                        {shareOf}
                      </AppText>
                    ) : null}
                  </View>
                  <AppText variant="money" color="textPrimary">
                    {formattedAmount}
                  </AppText>
                </>
              )}
            </Pressable>
          );
        })}
      </View>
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
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  listContainer: {
    width: '100%',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
  },
  inline: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  shrink: {
    flex: 1,
    flexShrink: 1,
  },
  colDescription: { flex: 3 },
  colCategory: { flex: 2 },
  colDate: { flex: 1.4 },
  colPaid: { flex: 1.4 },
  colAmount: { flex: 1.6 },
  alignRight: { textAlign: 'right' },
  alignEnd: { alignItems: 'flex-end' },
});

const COLUMN_STYLES = [styles.colDescription, styles.colCategory, styles.colDate, styles.colPaid];
