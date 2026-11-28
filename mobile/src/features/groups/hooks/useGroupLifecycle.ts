/**
 * Archive or delete a group (T-59 / US-21).
 *
 * Both always need a confirm tap. Delete is refused by the backend while balances
 * are unsettled or the group has expenses or settlements; that answer opens a
 * second dialog that offers Archive instead.
 */

import { useCallback, useState } from 'react';
import { archiveGroup, deleteGroup } from '../services/groupsApi';
import { deleteBlockFor, groupSettingsErrorMessage, type DeleteBlock } from '../utils/groupSettings';
import { toApiError } from './useGroups';

export type LifecycleStep = 'idle' | 'confirmArchive' | 'confirmDelete' | 'blocked' | 'archiving' | 'deleting';

export function useGroupLifecycle(groupId: string) {
  const [step, setStep] = useState<LifecycleStep>('idle');
  const [block, setBlock] = useState<DeleteBlock | null>(null);
  const [error, setError] = useState<string | null>(null);

  const askArchive = useCallback(() => {
    setError(null);
    setStep('confirmArchive');
  }, []);

  const askDelete = useCallback(() => {
    setError(null);
    setStep('confirmDelete');
  }, []);

  const cancel = useCallback(() => {
    setStep('idle');
    setBlock(null);
  }, []);

  const confirmArchive = useCallback(async (): Promise<boolean> => {
    setStep('archiving');
    try {
      await archiveGroup(groupId);
      return true;
    } catch (err) {
      const apiError = toApiError(err, 'ARCHIVE_FAILED', 'Could not archive the group. Please try again.');
      setError(groupSettingsErrorMessage(apiError.code, apiError.message));
      setStep('idle');
      setBlock(null);
      return false;
    }
  }, [groupId]);

  const confirmDelete = useCallback(async (): Promise<boolean> => {
    setStep('deleting');
    try {
      await deleteGroup(groupId);
      return true;
    } catch (err) {
      const apiError = toApiError(err, 'DELETE_FAILED', 'Could not delete the group. Please try again.');
      const refused = deleteBlockFor(apiError.code);
      if (refused) {
        setBlock(refused);
        setStep('blocked');
      } else {
        setError(groupSettingsErrorMessage(apiError.code, apiError.message));
        setStep('idle');
      }
      return false;
    }
  }, [groupId]);

  return { step, block, error, askArchive, askDelete, cancel, confirmArchive, confirmDelete };
}
