import React from 'react';
import { View } from 'react-native';
import { Href, router } from 'expo-router';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useTheme } from '@/theme';
import { useGroupLifecycle } from '../hooks/useGroupLifecycle';
import type { GroupDetail } from '../types';
import { deleteBlockText } from '../utils/groupSettings';

export interface GroupLifecycleSectionProps {
  group: GroupDetail;
}

/** Archive and Delete at the bottom of the group settings screen (admins only, T-59 / US-21). */
export function GroupLifecycleSection({ group }: GroupLifecycleSectionProps) {
  const theme = useTheme();
  const life = useGroupLifecycle(group.id);
  const archiving = life.step === 'archiving';
  const deleting = life.step === 'deleting';
  const working = archiving || deleting;
  const blocked = life.block ? deleteBlockText(life.block, group.name) : null;

  const leaveScreen = () => router.dismissTo('/(tabs)/groups' as Href);
  const archive = async () => {
    if (await life.confirmArchive()) leaveScreen();
  };
  const remove = async () => {
    if (await life.confirmDelete()) leaveScreen();
  };

  return (
    <View style={{ gap: theme.spacing.sm, marginTop: theme.spacing.xl }}>
      <AppText variant="bodyStrong" accessibilityRole="header">
        Archive or delete
      </AppText>
      <AppText variant="small" color="textSecondary">
        Archiving moves the group to Archived groups for everyone and keeps its history. Only a group with no
        expenses or settlements can be deleted.
      </AppText>
      <Button label="Archive group" variant="outline" fullWidth disabled={working} onPress={life.askArchive} />
      <Button label="Delete group" variant="destructive" fullWidth disabled={working} onPress={life.askDelete} />
      {life.error ? (
        <AppText variant="small" color="negative" accessibilityRole="alert">
          {`[!] ${life.error}`}
        </AppText>
      ) : null}
      <ConfirmDialog
        visible={life.step === 'confirmArchive' || (archiving && life.block === null)}
        title={`Archive "${group.name}"?`}
        message="It moves to Archived groups for every member. They can still see its expenses, balances and settlements, but nothing can be added or changed."
        confirmLabel="Archive group"
        onConfirm={archive}
        onCancel={life.cancel}
        isLoading={archiving}
      />
      <ConfirmDialog
        visible={life.step === 'confirmDelete' || deleting}
        title={`Delete "${group.name}"?`}
        message="This removes the group and its members for good. It can't be undone."
        confirmLabel="Delete group"
        onConfirm={remove}
        onCancel={life.cancel}
        isLoading={deleting}
      />
      <ConfirmDialog
        visible={blocked !== null && (life.step === 'blocked' || archiving)}
        title={blocked?.title ?? ''}
        message={blocked?.message ?? ''}
        confirmLabel="Archive instead"
        cancelLabel="Keep group"
        onConfirm={archive}
        onCancel={life.cancel}
        isLoading={archiving}
      />
    </View>
  );
}
