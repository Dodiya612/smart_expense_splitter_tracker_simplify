/**
 * Home dashboard (US-10): spent this month, you're owed, you owe, budget highlight
 * and recent activity, all from the API through useDashboard. Every hook runs before
 * any branch, so the hook order never changes between renders.
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { WakingUpBanner } from '@/components/ui/WakingUpBanner';
import { useIsWideLayout } from '@/hooks/useIsWideLayout';
import { AssistantButton } from '@/features/assistant/components/AssistantButton';
import { NotificationBell } from '@/features/notifications/components/NotificationBell';
import { useTheme } from '@/theme';
import { BalancePreviewCard } from '../components/BalancePreviewCard';
import { BudgetPreviewCard } from '../components/BudgetPreviewCard';
import { DashboardEmptyState } from '../components/DashboardEmptyState';
import { DashboardErrorState } from '../components/DashboardErrorState';
import { DashboardSkeleton } from '../components/DashboardSkeleton';
import { RecentExpensesCard } from '../components/RecentExpensesCard';
import { ThisMonthHeader } from '../components/ThisMonthHeader';
import { useDashboard } from '../hooks/useDashboard';
import { isDashboardEmpty } from '../utils/dashboardSummary';

const FALLBACK_ERROR = 'Something went wrong while loading your figures.';

export function HomeScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const isWide = useIsWideLayout();
  const { data, isLoading, isWakingUp, error, refetch } = useDashboard();
  const retry = () => void refetch();

  const contentStyle = [
    styles.scrollContent,
    { paddingBottom: Math.max(insets.bottom, theme.spacing.md) + 88, gap: theme.spacing.lg },
  ];

  let body: React.ReactNode;
  if (!data && isLoading) {
    body = (
      <>
        {isWakingUp ? <WakingUpBanner visible /> : null}
        <DashboardSkeleton />
      </>
    );
  } else if (!data) {
    body = <DashboardErrorState message={error?.message || FALLBACK_ERROR} onRetry={retry} />;
  } else {
    body = (
      <>
        <ThisMonthHeader
          monthLabel={data.monthLabel}
          totalSpentPaise={data.totalSpentPaise}
          trailing={
            <View style={[styles.headerActions, { gap: theme.spacing.sm }]}>
              <AssistantButton />
              <NotificationBell />
            </View>
          }
        />
        {error ? <DashboardErrorState compact message={error.message || FALLBACK_ERROR} onRetry={retry} /> : null}
        <BudgetPreviewCard budget={data.budget} />
        <BalancePreviewCard balances={data.balances} />
        {isDashboardEmpty(data) ? <DashboardEmptyState /> : <RecentExpensesCard expenses={data.recentExpenses} />}
      </>
    );
  }

  return (
    <ScreenContainer scrollable contentContainerStyle={contentStyle}>
      <View
        style={[
          styles.container,
          { gap: theme.spacing.xxl },
          isWide && [styles.wide, { paddingHorizontal: theme.spacing.xl, paddingTop: theme.spacing.xl }],
        ]}>
        {body}
      </View>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  scrollContent: {
    paddingTop: 16,
  },
  container: {
    flex: 1,
    width: '100%',
  },
  wide: {
    maxWidth: 1040,
    alignSelf: 'center',
  },
});
