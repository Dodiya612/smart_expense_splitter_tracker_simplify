/** Group settings route (T-59 / US-21): /groups/settings?groupId=<groupId>. */

import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { GroupSettingsScreen } from '@/features/groups/screens/GroupSettingsScreen';

export default function GroupSettingsRoute() {
  const { groupId } = useLocalSearchParams<{ groupId?: string }>();
  return <GroupSettingsScreen groupId={groupId} />;
}
