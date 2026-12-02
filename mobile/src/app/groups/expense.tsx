/** Group expense route: /groups/expense?groupId=<id>&expenseId=<id>. */

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { GroupExpenseDetailScreen } from '@/features/groups/screens/GroupExpenseDetailScreen';

export default function GroupExpenseRoute() {
  const { groupId, expenseId } = useLocalSearchParams<{ groupId?: string; expenseId?: string }>();
  return (
    <GroupExpenseDetailScreen
      groupId={typeof groupId === 'string' ? groupId : undefined}
      expenseId={typeof expenseId === 'string' ? expenseId : undefined}
    />
  );
}
