/**
 * Edit a group expense: the add-expense form, started from the saved expense. Saving sends
 * the loaded version; if someone changed it meanwhile the server answers 409 and nothing
 * is overwritten. Only the member who added it, its payer or a group admin get here.
 */

import React, { useMemo } from 'react';
import { Href, router } from 'expo-router';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { useAuth } from '@/features/auth/context/AuthContext';
import { GroupScreenHeader } from '../components/GroupScreenHeader';
import { GroupStateView } from '../components/GroupStateView';
import { useGroupDetail } from '../hooks/useGroupDetail';
import { useGroupExpense } from '../hooks/useGroupExpense';
import { isArchivedGroup } from '../utils/archivedGroups';
import { canManageGroupExpense, editBlockedReason, editValuesFromExpense } from '../utils/groupExpenseDetail';
import { isAdminRole } from '../utils/groupDisplay';
import { AddGroupExpenseForm } from './AddGroupExpenseForm';

export interface EditGroupExpenseScreenProps {
  groupId?: string;
  expenseId?: string;
}

export function EditGroupExpenseScreen({ groupId, expenseId }: EditGroupExpenseScreenProps) {
  const { user } = useAuth();
  const { group, isLoading: groupLoading, error: groupError, retry: retryGroup } = useGroupDetail(groupId);
  const expenseState = useGroupExpense(groupId, expenseId);
  const { expense } = expenseState;
  const memberIds = useMemo(() => group?.members.map((m) => m.userId) ?? [], [group]);
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/groups' as Href));

  if ((groupLoading && !group) || (expenseState.isLoading && !expense)) {
    return (
      <ScreenContainer>
        <GroupScreenHeader title="Edit group expense" />
        <GroupStateView kind="loading" title="Loading expense" />
      </ScreenContainer>
    );
  }

  if (!group || !expense) {
    const error = expenseState.error ?? groupError;
    return (
      <ScreenContainer>
        <GroupScreenHeader title="Edit group expense" />
        <GroupStateView
          kind="error"
          title="Could not load this expense"
          message={error?.message}
          actionLabel="Try again"
          onAction={() => {
            void retryGroup();
            void expenseState.retry();
          }}
          secondaryLabel="Go back"
          onSecondary={goBack}
        />
      </ScreenContainer>
    );
  }

  const allowed = canManageGroupExpense({
    archived: isArchivedGroup(group),
    isAdmin: isAdminRole(group.currentUserRole),
    isGroupOwner: group.createdBy === user?.id,
    currentUserId: user?.id,
    expenseUserId: expense.userId,
    creatorId: expenseState.creatorId,
  });
  const initialValues = editValuesFromExpense(expense, memberIds);

  if (!allowed || !initialValues) {
    return (
      <ScreenContainer>
        <GroupScreenHeader title="Edit group expense" />
        <GroupStateView
          kind="empty"
          title="This expense can't be edited here"
          message={
            allowed
              ? editBlockedReason(expense, memberIds) ?? undefined
              : 'Only the person who added this expense, the payer or a group admin can change it.'
          }
          actionLabel="Go back"
          onAction={goBack}
        />
      </ScreenContainer>
    );
  }

  return (
    <AddGroupExpenseForm
      group={group}
      currentUserId={user?.id}
      edit={{ expenseId: expense.id, version: expense.version, expenseDate: expense.expenseDate, initialValues }}
    />
  );
}
