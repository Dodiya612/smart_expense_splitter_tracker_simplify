import React from 'react';
import { StyleSheet, View } from 'react-native';
import { AppCard } from '@/components/ui/AppCard';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';
import { formatPaise } from '@/utils/money';
import type { GroupExpenseDetail, GroupMember } from '../types';
import { categoryLabel, dateText, memberName, paidByText } from '../utils/groupExpenseDetail';

const SPLIT_LABELS: Record<GroupExpenseDetail['splitMode'], string> = {
  equal: 'Split equally',
  exact: 'Split by exact amounts',
  percentage: 'Split by percentage',
  parts: 'Split by parts',
};

export interface GroupExpenseSummaryCardProps {
  expense: GroupExpenseDetail;
  members: GroupMember[];
  currentUserId?: string;
}

/** Amount, category, date, who paid and every member's share of one group expense. */
export function GroupExpenseSummaryCard({ expense, members, currentUserId }: GroupExpenseSummaryCardProps) {
  const theme = useTheme();
  const meta = [categoryLabel(expense.categoryId), dateText(expense)].filter(Boolean).join(' · ');

  return (
    <View style={{ gap: theme.spacing.md }}>
      <AppCard>
        <View style={{ gap: theme.spacing.xs }}>
          <AppText variant="heading" accessibilityLabel={`Total ${formatPaise(expense.amountPaise)}`}>
            {formatPaise(expense.amountPaise)}
          </AppText>
          <AppText variant="small" color="textSecondary">
            {meta}
          </AppText>
          <AppText variant="body">{`Paid by ${paidByText(expense, members, currentUserId)}`}</AppText>
          {expense.notes ? (
            <AppText variant="small" color="textSecondary">
              {expense.notes}
            </AppText>
          ) : null}
        </View>
      </AppCard>
      <AppText variant="bodyStrong" accessibilityRole="header">
        {`${SPLIT_LABELS[expense.splitMode]} (${expense.shares.length})`}
      </AppText>
      <AppCard>
        <View style={{ gap: theme.spacing.sm }}>
          {expense.shares.map((share) => {
            const name = memberName(share.userId, members, currentUserId);
            return (
              <View
                key={share.userId}
                accessible
                accessibilityLabel={`${name}'s share ${formatPaise(share.amountPaise)}`}
                style={[styles.row, { minHeight: theme.minTouchTarget, gap: theme.spacing.md }]}>
                <AppText variant="body" style={styles.name} numberOfLines={1}>
                  {name}
                </AppText>
                <AppText variant="bodyStrong">{formatPaise(share.amountPaise)}</AppText>
              </View>
            );
          })}
        </View>
      </AppCard>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  name: { flex: 1 },
});
