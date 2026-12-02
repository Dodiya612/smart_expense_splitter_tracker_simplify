/**
 * One group expense: amount, category, date, who paid and every member's share.
 * Edit and Delete show for the member who added it, its payer or a group admin (the
 * server checks the same rule). Archived groups are read-only. Reloads on focus, so the
 * screen shows the saved values after an edit.
 */

import React, { useMemo } from 'react';
import { View } from 'react-native';
import { Href, router } from 'expo-router';
import { ScreenHeader } from '@/components/navigation/ScreenHeader';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { useAuth } from '@/features/auth/context/AuthContext';
import { useTheme } from '@/theme';
import { ArchivedGroupBanner } from '../components/ArchivedGroupBanner';
import { GroupExpenseActions } from '../components/GroupExpenseActions';
import { GroupExpenseSummaryCard } from '../components/GroupExpenseSummaryCard';
import { GroupStateView } from '../components/GroupStateView';
import { useGroupDetail } from '../hooks/useGroupDetail';
import { useGroupExpense } from '../hooks/useGroupExpense';
import { isArchivedGroup } from '../utils/archivedGroups';
import { groupExpenseErrorMessage } from '../utils/groupExpenseForm';
import { canManageGroupExpense, editBlockedReason, groupExpensePath } from '../utils/groupExpenseDetail';
import { isAdminRole } from '../utils/groupDisplay';

export interface GroupExpenseDetailScreenProps {
  groupId?: string;
  expenseId?: string;
}

export function GroupExpenseDetailScreen({ groupId, expenseId }: GroupExpenseDetailScreenProps) {
  const theme = useTheme();
  const { user } = useAuth();
  const groupState = useGroupDetail(groupId, { reloadOnFocus: true });
  const expenseState = useGroupExpense(groupId, expenseId);
  const { group } = groupState;
  const { expense } = expenseState;
  const backHref = (groupId ? { pathname: '/groups/[id]', params: { id: groupId } } : '/(tabs)/groups') as Href;
  const memberIds = useMemo(() => group?.members.map((m) => m.userId) ?? [], [group]);

  if ((groupState.isLoading && !group) || (expenseState.isLoading && !expense)) {
    return (
      <ScreenContainer>
        <ScreenHeader title="Expense" fallbackHref={backHref} />
        <GroupStateView kind="loading" title="Loading expense" />
      </ScreenContainer>
    );
  }

  if (!group || !expense) {
    const error = expenseState.error ?? groupState.error;
    const notFound = error?.code === 'NOT_FOUND' || error?.code === 'GROUP_NOT_FOUND';
    return (
      <ScreenContainer>
        <ScreenHeader title="Expense" fallbackHref={backHref} />
        <GroupStateView
          kind="error"
          title={notFound ? 'Expense not found' : 'Could not load this expense'}
          message={notFound ? 'It may have been deleted, or you are not in this group.' : error?.message}
          actionLabel={notFound ? undefined : 'Try again'}
          onAction={
            notFound
              ? undefined
              : () => {
                  void groupState.retry();
                  void expenseState.retry();
                }
          }
          secondaryLabel="Back to the group"
          onSecondary={() => router.replace(backHref)}
        />
      </ScreenContainer>
    );
  }

  const archived = isArchivedGroup(group);
  const canEdit = canManageGroupExpense({
    archived,
    isAdmin: isAdminRole(group.currentUserRole),
    isGroupOwner: group.createdBy === user?.id,
    currentUserId: user?.id,
    expenseUserId: expense.userId,
    creatorId: expenseState.creatorId,
  });

  const openEdit = () =>
    router.push(groupExpensePath(group.id, expense.id, 'edit') as Href);

  const remove = async (): Promise<string | null> => {
    const error = await expenseState.remove();
    if (error) return groupExpenseErrorMessage(error.code, error.message);
    if (router.canGoBack()) router.back();
    else router.replace(backHref);
    return null;
  };

  return (
    <ScreenContainer scrollable>
      <ScreenHeader title={expense.description || 'Expense'} subtitle={group.name} fallbackHref={backHref} />
      <View style={{ gap: theme.spacing.lg, marginTop: theme.spacing.sm }}>
        {archived ? <ArchivedGroupBanner archivedAt={group.archivedAt} /> : null}
        <GroupExpenseSummaryCard expense={expense} members={group.members} currentUserId={user?.id} />
        {archived ? null : (
          <GroupExpenseActions
            canEdit={canEdit}
            editUnavailableReason={editBlockedReason(expense, memberIds)}
            isDeleting={expenseState.isDeleting}
            onEdit={openEdit}
            onDelete={remove}
          />
        )}
      </View>
    </ScreenContainer>
  );
}
