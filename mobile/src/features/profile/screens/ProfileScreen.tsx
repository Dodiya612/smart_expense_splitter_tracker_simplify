/**
 * Profile tab (audit B6): who is signed in, links to account and money settings,
 * and Sign out.
 */

import React from 'react';
import { View } from 'react-native';
import { AppCard } from '@/components/ui/AppCard';
import { AppText } from '@/components/ui/AppText';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { useTheme } from '@/theme';
import { ProfileHeaderCard } from '../components/ProfileHeaderCard';
import { ProfileMenuRow } from '../components/ProfileMenuRow';
import { SignOutSection } from '../components/SignOutSection';
import { useProfile } from '../hooks/useProfile';
import { PROFILE_MENU } from '../utils/profileMenu';

export function ProfileScreen() {
  const theme = useTheme();
  const { user, isRefreshing, error, retry } = useProfile();
  // The tab bar floats over the content: leave room for it (two touch-target heights).
  const tabBarClearance = theme.minTouchTarget * 2 + theme.spacing.lg;

  return (
    <ScreenContainer
      scrollable
      contentContainerStyle={{ paddingTop: theme.spacing.lg, paddingBottom: tabBarClearance, gap: theme.spacing.lg }}>
      <AppText variant="title" accessibilityRole="header">
        Profile
      </AppText>
      <ProfileHeaderCard user={user} isRefreshing={isRefreshing} error={error} onRetry={() => void retry()} />
      <AppCard style={{ paddingVertical: theme.spacing.xs }}>
        {PROFILE_MENU.map((item, index) => (
          <ProfileMenuRow key={item.key} item={item} isLast={index === PROFILE_MENU.length - 1} />
        ))}
      </AppCard>
      <View style={{ marginTop: theme.spacing.sm }}>
        <SignOutSection />
      </View>
    </ScreenContainer>
  );
}
