/**
 * Group settings (T-59 / US-21).
 * Admins (owner and co-admins): edit name and description, make or remove co-admins,
 * archive or delete. Members: the same details and roles, read only.
 */

import React from 'react';
import { FlatList, KeyboardAvoidingView, Platform, RefreshControl, StyleSheet, View } from 'react-native';
import { Href, router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { useAuth } from '@/features/auth/context/AuthContext';
import { useTheme } from '@/theme';
import { GroupDetailsForm } from '../components/GroupDetailsForm';
import { GroupDetailsReadOnly } from '../components/GroupDetailsReadOnly';
import { GroupLifecycleSection } from '../components/GroupLifecycleSection';
import { GroupScreenHeader } from '../components/GroupScreenHeader';
import { GroupStateView } from '../components/GroupStateView';
import { MemberRoleRow } from '../components/MemberRoleRow';
import { useGroupSettings } from '../hooks/useGroupSettings';
import { canManageGroup } from '../utils/groupSettings';

export interface GroupSettingsScreenProps {
  groupId?: string;
}

export function GroupSettingsScreen({ groupId }: GroupSettingsScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const settings = useGroupSettings(groupId);
  const { group } = settings;

  const shell = [
    styles.root,
    { backgroundColor: theme.colors.background, paddingTop: insets.top, paddingHorizontal: theme.spacing.lg },
  ];

  if (settings.isLoading && !group) {
    return (
      <View style={shell}>
        <GroupScreenHeader title="Group settings" />
        <GroupStateView kind="loading" title="Loading group settings" />
      </View>
    );
  }

  if (!group) {
    const notFound = settings.error?.code === 'NOT_FOUND' || settings.error?.code === 'GROUP_NOT_FOUND';
    return (
      <View style={shell}>
        <GroupScreenHeader title="Group settings" />
        <GroupStateView
          kind="error"
          title={notFound ? 'Group not found' : 'Could not load this group'}
          message={notFound ? 'It may have been archived or deleted, or you are not a member.' : settings.error?.message}
          actionLabel={notFound ? undefined : 'Try again'}
          onAction={notFound ? undefined : settings.retry}
          secondaryLabel="Back to groups"
          onSecondary={() => router.dismissTo('/(tabs)/groups' as Href)}
        />
      </View>
    );
  }

  const admin = canManageGroup(group);
  const busyRoleFor = settings.busy !== null && typeof settings.busy === 'object' ? settings.busy.roleFor : null;

  const header = (
    <View style={{ gap: theme.spacing.md, marginBottom: theme.spacing.sm }}>
      <GroupScreenHeader title="Group settings" subtitle={group.name} />
      {admin ? (
        <GroupDetailsForm
          key={`${group.name}|${group.description ?? ''}`}
          group={group}
          isSaving={settings.busy === 'details'}
          onSave={settings.saveDetails}
        />
      ) : (
        <GroupDetailsReadOnly group={group} />
      )}
      {settings.actionError ? (
        <AppText variant="small" color="negative" accessibilityRole="alert">
          {`[!] ${settings.actionError}`}
        </AppText>
      ) : null}
      {settings.notice ? (
        <AppText variant="small" color="positive" accessibilityLiveRegion="polite">
          {settings.notice}
        </AppText>
      ) : null}
      <AppText variant="bodyStrong" accessibilityRole="header" style={{ marginTop: theme.spacing.sm }}>
        {admin ? 'Members and roles' : `Members (${group.members.length})`}
      </AppText>
    </View>
  );

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <FlatList
        style={shell}
        contentContainerStyle={{ paddingBottom: insets.bottom + theme.spacing.xxxl }}
        data={group.members}
        keyExtractor={(m) => m.userId}
        renderItem={({ item }) => (
          <MemberRoleRow
            member={item}
            group={group}
            isCurrentUser={item.userId === user?.id}
            canManage={admin}
            isBusy={busyRoleFor === item.userId}
            disabled={settings.busy !== null}
            onChangeRole={settings.setRole}
          />
        )}
        ListHeaderComponent={header}
        ListFooterComponent={admin ? <GroupLifecycleSection group={group} /> : null}
        ListEmptyComponent={
          <AppText variant="small" color="textSecondary">
            No active members.
          </AppText>
        }
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={settings.isRefreshing} onRefresh={settings.refresh} tintColor={theme.colors.primary} />
        }
        accessibilityLabel="Group members and roles"
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
