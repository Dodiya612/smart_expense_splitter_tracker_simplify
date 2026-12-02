import React from 'react';
import type { GroupDetail } from '../types';
import { groupActions, isArchivedGroup } from '../utils/archivedGroups';
import { GroupExpenseHistory } from './GroupExpenseHistory';
import { LeaveGroupSection } from './LeaveGroupSection';

export interface GroupDetailFooterProps {
  group: GroupDetail;
  currentUserId?: string;
}

/** Bottom of the group screen: the group's expenses, then "Leave group" on a live group. */
export function GroupDetailFooter({ group, currentUserId }: GroupDetailFooterProps) {
  const actions = groupActions(isArchivedGroup(group));
  return (
    <>
      <GroupExpenseHistory groupId={group.id} members={group.members} currentUserId={currentUserId} />
      {actions.leave ? <LeaveGroupSection group={group} currentUserId={currentUserId} /> : null}
    </>
  );
}
