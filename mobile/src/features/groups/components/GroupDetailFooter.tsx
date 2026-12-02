import React from 'react';
import { Href, router } from 'expo-router';
import type { GroupDetail, GroupExpenseSummary } from '../types';
import { groupActions, isArchivedGroup } from '../utils/archivedGroups';
import { groupExpensePath } from '../utils/groupExpenseDetail';
import { GroupExpenseHistory } from './GroupExpenseHistory';
import { LeaveGroupSection } from './LeaveGroupSection';

export interface GroupDetailFooterProps {
  group: GroupDetail;
  currentUserId?: string;
}

/**
 * Bottom of the group screen: the group's expenses (rows open the expense on a live group),
 * then "Leave group" on a live group.
 */
export function GroupDetailFooter({ group, currentUserId }: GroupDetailFooterProps) {
  const archived = isArchivedGroup(group);
  const actions = groupActions(archived);
  const openExpense = (expense: GroupExpenseSummary) =>
    router.push(groupExpensePath(group.id, expense.id) as Href);
  return (
    <>
      <GroupExpenseHistory
        groupId={group.id}
        members={group.members}
        currentUserId={currentUserId}
        onOpen={archived ? undefined : openExpense}
      />
      {actions.leave ? <LeaveGroupSection group={group} currentUserId={currentUserId} /> : null}
    </>
  );
}
