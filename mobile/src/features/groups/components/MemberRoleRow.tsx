import React from 'react';
import { View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useTheme } from '@/theme';
import type { GroupDetail, GroupMember } from '../types';
import { roleActionFor, roleLabel } from '../utils/groupSettings';
import { MemberListItem } from './MemberListItem';

export interface MemberRoleRowProps {
  member: GroupMember;
  group: GroupDetail;
  isCurrentUser: boolean;
  /** Shows Make / Remove co-admin; false for members, who only see the role. */
  canManage: boolean;
  isBusy: boolean;
  disabled: boolean;
  onChangeRole: (member: GroupMember, role: 'admin' | 'member') => void;
}

/** One member on the group settings screen, with the role and (for admins) the role action. */
export function MemberRoleRow(props: MemberRoleRowProps) {
  const { member, group, isCurrentUser, canManage, isBusy, disabled, onChangeRole } = props;
  const theme = useTheme();
  const action = roleActionFor(member, group);

  return (
    <View style={{ gap: theme.spacing.xs, paddingBottom: theme.spacing.sm }}>
      <MemberListItem member={member} isCurrentUser={isCurrentUser} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
        <AppText variant="caption" color="textSecondary" style={{ flex: 1 }}>
          {action.kind === 'none' && canManage && action.note !== 'Owner'
            ? `${roleLabel(member, group)} · ${action.note}`
            : roleLabel(member, group)}
        </AppText>
        {canManage && action.kind !== 'none' ? (
          <Button
            label={action.label}
            variant="outline"
            loading={isBusy}
            disabled={disabled}
            accessibilityLabel={`${action.label}: ${member.name}`}
            onPress={() => onChangeRole(member, action.kind === 'promote' ? 'admin' : 'member')}
          />
        ) : null}
      </View>
    </View>
  );
}
