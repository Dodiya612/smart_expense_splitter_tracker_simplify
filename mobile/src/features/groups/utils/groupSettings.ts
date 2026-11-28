/**
 * Group settings rules (T-59 / US-21). Pure; unit-tested.
 *
 * Mirrors the backend GroupPolicy: the owner (createdBy) is always an admin and is
 * never demoted, at least one admin always remains, and only admins change settings.
 * The backend is the authority; these helpers only decide what the screen offers.
 */

import type { GroupDetail, GroupMember, GroupUpdateInput } from '../types';
import { isAdminRole } from './groupDisplay';
import { GROUP_DESCRIPTION_MAX_LENGTH, GROUP_NAME_MAX_LENGTH } from './validation';

export interface GroupDetailsFormValues {
  name: string;
  description: string;
}

export type GroupDetailsFormErrors = Partial<Record<keyof GroupDetailsFormValues, string>>;

export function validateGroupDetails(values: GroupDetailsFormValues): GroupDetailsFormErrors {
  const errors: GroupDetailsFormErrors = {};
  const name = values.name.trim();
  if (name.length === 0) {
    errors.name = 'Enter a group name.';
  } else if (name.length > GROUP_NAME_MAX_LENGTH) {
    errors.name = `Keep the name under ${GROUP_NAME_MAX_LENGTH} characters.`;
  }
  if (values.description.trim().length > GROUP_DESCRIPTION_MAX_LENGTH) {
    errors.description = `Keep the description under ${GROUP_DESCRIPTION_MAX_LENGTH} characters.`;
  }
  return errors;
}

/**
 * Only the fields that changed, or null when nothing changed. An emptied
 * description is sent as "" so the backend clears it.
 */
export function toGroupUpdate(values: GroupDetailsFormValues, group: GroupDetail): GroupUpdateInput | null {
  const update: GroupUpdateInput = {};
  const name = values.name.trim();
  const description = values.description.trim();
  if (name !== group.name) update.name = name;
  if (description !== (group.description ?? '')) update.description = description;
  return Object.keys(update).length > 0 ? update : null;
}

export function isGroupOwner(group: GroupDetail, userId: string | undefined): boolean {
  return !!userId && group.createdBy === userId;
}

export function canManageGroup(group: GroupDetail): boolean {
  return isAdminRole(group.currentUserRole);
}

export type RoleAction =
  | { kind: 'promote'; label: string }
  | { kind: 'demote'; label: string }
  | { kind: 'none'; note: string };

/** What an admin can do with one member's role. */
export function roleActionFor(member: GroupMember, group: GroupDetail): RoleAction {
  if (member.userId === group.createdBy) return { kind: 'none', note: 'Owner' };
  if (!isAdminRole(member.role)) return { kind: 'promote', label: 'Make co-admin' };
  const admins = group.members.filter((m) => isAdminRole(m.role)).length;
  if (admins <= 1) return { kind: 'none', note: 'Only admin' };
  return { kind: 'demote', label: 'Remove co-admin' };
}

export function roleLabel(member: GroupMember, group: GroupDetail): string {
  if (member.userId === group.createdBy) return 'Owner';
  return isAdminRole(member.role) ? 'Co-admin' : 'Member';
}

/** Delete was refused because the group still has money or history in it. */
export type DeleteBlock = 'unsettled' | 'history';

export function deleteBlockFor(code: string): DeleteBlock | null {
  if (code === 'GROUP_HAS_UNSETTLED_BALANCES') return 'unsettled';
  if (code === 'GROUP_HAS_HISTORY') return 'history';
  return null;
}

export function deleteBlockText(block: DeleteBlock, groupName: string): { title: string; message: string } {
  const archive = 'You can archive it instead: it disappears from everyone\'s group list and its history is kept.';
  return block === 'unsettled'
    ? {
        title: "Balances aren't settled",
        message: `"${groupName}" still has money owed between members, so it can't be deleted. ${archive}`,
      }
    : {
        title: 'This group has history',
        message: `"${groupName}" has expenses or settlements, so it can't be deleted. ${archive}`,
      };
}

/** Plain messages for group settings errors from the backend. */
export function groupSettingsErrorMessage(code: string, fallback: string): string {
  switch (code) {
    case 'INSUFFICIENT_PERMISSIONS':
      return 'Only group admins can change these settings.';
    case 'CANNOT_DEMOTE_OWNER':
      return 'The group owner is always an admin.';
    case 'LAST_ADMIN':
      return 'A group needs at least one admin. Make someone else a co-admin first.';
    case 'MEMBER_NOT_FOUND':
      return 'That person is no longer in this group. Pull down to refresh.';
    case 'GROUP_NOT_FOUND':
    case 'NOT_FOUND':
      return 'This group no longer exists, or you are not a member.';
    default:
      return fallback;
  }
}
