/**
 * Group settings (T-59 / US-21): rename, description and co-admin roles.
 *
 * Loads the group with useGroupDetail, sends each change to the backend and then
 * reloads, so the screen always shows what the server saved. Only one change runs
 * at a time; errors become plain messages (see utils/groupSettings.ts).
 */

import { useCallback, useState } from 'react';
import { changeMemberRole, updateGroup } from '../services/groupsApi';
import type { GroupMember, GroupUpdateInput } from '../types';
import { groupSettingsErrorMessage } from '../utils/groupSettings';
import { useGroupDetail } from './useGroupDetail';
import { toApiError } from './useGroups';

/** 'details' while saving the form, or the userId whose role is changing. */
export type SettingsBusy = 'details' | { roleFor: string } | null;

export function useGroupSettings(groupId: string | undefined) {
  const detail = useGroupDetail(groupId);
  const [busy, setBusy] = useState<SettingsBusy>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { refresh } = detail;

  const run = useCallback(
    async (next: SettingsBusy, action: () => Promise<unknown>, fallback: string, done: string) => {
      setBusy(next);
      setActionError(null);
      setNotice(null);
      try {
        await action();
        await refresh();
        setNotice(done);
        return true;
      } catch (err) {
        const apiError = toApiError(err, 'GROUP_SETTINGS_FAILED', fallback);
        setActionError(groupSettingsErrorMessage(apiError.code, apiError.message));
        return false;
      } finally {
        setBusy(null);
      }
    },
    [refresh]
  );

  const saveDetails = useCallback(
    (update: GroupUpdateInput) => {
      if (!groupId) return Promise.resolve(false);
      return run('details', () => updateGroup(groupId, update), 'Could not save the group details.', 'Group details saved.');
    },
    [groupId, run]
  );

  const setRole = useCallback(
    (member: GroupMember, role: 'admin' | 'member') => {
      if (!groupId) return Promise.resolve(false);
      const done = role === 'admin' ? `${member.name} is now a co-admin.` : `${member.name} is now a member.`;
      return run(
        { roleFor: member.userId },
        () => changeMemberRole(groupId, member.userId, role),
        'Could not change the role. Please try again.',
        done
      );
    },
    [groupId, run]
  );

  return { ...detail, busy, actionError, notice, saveDetails, setRole };
}
