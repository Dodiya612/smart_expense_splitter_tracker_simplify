import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { AppCard } from '@/components/ui/AppCard';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useTheme } from '@/theme';
import { formatPaise } from '@/utils/money';
import { useGroupExpenses } from '../hooks/useGroupExpenses';
import type { GroupMember } from '../types';
import { expenseAccessibilityLabel, expenseMeta } from '../utils/archivedGroups';

export interface GroupExpenseHistoryProps {
  groupId: string;
  members: GroupMember[];
  currentUserId?: string;
}

/**
 * The group's expenses, newest first, on every group screen (live and archived). Rows show
 * the amount, description, who paid and the date; they do not open anything. The list
 * reloads when the screen comes back into focus.
 */
export function GroupExpenseHistory({ groupId, members, currentUserId }: GroupExpenseHistoryProps) {
  const theme = useTheme();
  const { expenses, isLoading, error, retry } = useGroupExpenses(groupId, { reloadOnFocus: true });

  let body: React.ReactNode;
  if (isLoading && !expenses) {
    body = <ActivityIndicator color={theme.colors.primary} accessibilityLabel="Loading expenses" />;
  } else if (error && !expenses) {
    body = (
      <View style={{ gap: theme.spacing.sm }} accessibilityRole="alert">
        <AppText variant="small" color="textSecondary">
          {`Could not load the expenses. ${error.message}`}
        </AppText>
        <Button label="Try again" variant="outline" onPress={() => void retry()} />
      </View>
    );
  } else if (!expenses || expenses.length === 0) {
    body = (
      <AppText variant="small" color="textSecondary">
        No expenses in this group yet.
      </AppText>
    );
  } else {
    body = expenses.map((expense) => (
      <AppCard key={expense.id}>
        <View
          accessible
          accessibilityLabel={expenseAccessibilityLabel(expense, members, currentUserId)}
          style={[styles.row, { gap: theme.spacing.md }]}>
          <View style={styles.text}>
            <AppText variant="bodyStrong" numberOfLines={1}>
              {expense.description}
            </AppText>
            <AppText variant="caption" color="textSecondary" numberOfLines={1}>
              {expenseMeta(expense, members, currentUserId)}
            </AppText>
          </View>
          <AppText variant="bodyStrong">{formatPaise(expense.amountPaise)}</AppText>
        </View>
      </AppCard>
    ));
  }

  return (
    <View style={{ gap: theme.spacing.sm, marginTop: theme.spacing.lg }}>
      <AppText variant="bodyStrong" accessibilityRole="header">
        {expenses ? `Expenses (${expenses.length})` : 'Expenses'}
      </AppText>
      {body}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  text: { flex: 1 },
});
