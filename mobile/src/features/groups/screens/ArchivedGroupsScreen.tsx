/**
 * Archived groups (B15 / US-21): groups an admin archived, read-only. Opening one shows
 * the normal group screen in read-only mode (no add, settle, invite, settings or leave).
 */

import React from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { Href, router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';
import { GroupListItem } from '../components/GroupListItem';
import { GroupScreenHeader } from '../components/GroupScreenHeader';
import { GroupStateView } from '../components/GroupStateView';
import { useGroups } from '../hooks/useGroups';
import type { GroupSummary } from '../types';

export function ArchivedGroupsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { groups, isLoading, isRefreshing, error, refresh, retry } = useGroups({ archived: true });

  const openGroup = (group: GroupSummary) =>
    router.push({ pathname: '/groups/[id]', params: { id: group.id } } as Href);

  const shell = [
    styles.root,
    { backgroundColor: theme.colors.background, paddingTop: insets.top, paddingHorizontal: theme.spacing.lg },
  ];
  const header = (
    <View style={{ gap: theme.spacing.sm, marginBottom: theme.spacing.md }}>
      <GroupScreenHeader title="Archived groups" subtitle="Read-only" />
      <AppText variant="small" color="textSecondary">
        Archived groups keep their expenses, balances and settlements. Nothing can be added or changed.
      </AppText>
    </View>
  );

  if (isLoading && !groups) {
    return (
      <View style={shell}>
        {header}
        <GroupStateView kind="loading" title="Loading archived groups" />
      </View>
    );
  }

  if (error && !groups) {
    return (
      <View style={shell}>
        {header}
        <GroupStateView
          kind="error"
          title="Could not load archived groups"
          message={error.message}
          actionLabel="Try again"
          onAction={retry}
        />
      </View>
    );
  }

  return (
    <FlatList
      style={shell}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + theme.spacing.xxxl, gap: theme.spacing.sm }]}
      data={groups ?? []}
      keyExtractor={(g) => g.id}
      renderItem={({ item }) => <GroupListItem group={item} onPress={openGroup} />}
      ListHeaderComponent={header}
      ListEmptyComponent={
        <GroupStateView kind="empty" title="No archived groups" message="Groups an admin archives will show here." />
      }
      refreshControl={
        <RefreshControl refreshing={isRefreshing} onRefresh={refresh} tintColor={theme.colors.primary} />
      }
      accessibilityLabel="Archived groups"
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { flexGrow: 1 },
});
