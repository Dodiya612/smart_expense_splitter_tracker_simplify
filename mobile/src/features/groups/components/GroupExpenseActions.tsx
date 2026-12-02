import React, { useState } from 'react';
import { View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useTheme } from '@/theme';

export interface GroupExpenseActionsProps {
  canEdit: boolean;
  /** Why Edit is unavailable when the form can't show this expense, else null. */
  editUnavailableReason: string | null;
  isDeleting: boolean;
  onEdit: () => void;
  /** Resolves to an error message, or null once deleted. */
  onDelete: () => Promise<string | null>;
}

/** Edit and Delete for the member who added the expense, its payer or a group admin. */
export function GroupExpenseActions({ canEdit, editUnavailableReason, isDeleting, onEdit, onDelete }: GroupExpenseActionsProps) {
  const theme = useTheme();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canEdit) {
    return (
      <AppText variant="small" color="textSecondary">
        Only the person who added this expense, the payer or a group admin can change it.
      </AppText>
    );
  }

  const confirmDelete = async () => {
    const problem = await onDelete();
    setConfirming(false);
    setError(problem);
  };

  return (
    <View style={{ gap: theme.spacing.sm }}>
      {error ? (
        <AppText variant="small" color="negative" accessibilityRole="alert">
          {`[!] ${error}`}
        </AppText>
      ) : null}
      <Button
        label="Edit expense"
        fullWidth
        disabled={editUnavailableReason !== null || isDeleting}
        accessibilityHint={editUnavailableReason ?? 'Opens the form to change this expense'}
        onPress={onEdit}
      />
      {editUnavailableReason ? (
        <AppText variant="caption" color="textSecondary">
          {editUnavailableReason}
        </AppText>
      ) : null}
      <Button
        label="Delete expense"
        variant="destructive"
        fullWidth
        loading={isDeleting}
        disabled={isDeleting}
        accessibilityHint="Asks for confirmation before deleting"
        onPress={() => {
          setError(null);
          setConfirming(true);
        }}
      />
      <ConfirmDialog
        visible={confirming}
        title="Delete this expense?"
        message="Everyone's balances in this group are recalculated without it. The change is kept in the group history."
        confirmLabel="Delete expense"
        isLoading={isDeleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setConfirming(false)}
      />
    </View>
  );
}
