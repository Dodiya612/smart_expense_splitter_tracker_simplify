/** Edit group expense route: /groups/edit-expense?groupId=<id>&expenseId=<id>. */

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { EditGroupExpenseScreen } from '@/features/groups/screens/EditGroupExpenseScreen';

export default function EditGroupExpenseRoute() {
  const { groupId, expenseId } = useLocalSearchParams<{ groupId?: string; expenseId?: string }>();
  return (
    <EditGroupExpenseScreen
      groupId={typeof groupId === 'string' ? groupId : undefined}
      expenseId={typeof expenseId === 'string' ? expenseId : undefined}
    />
  );
}
