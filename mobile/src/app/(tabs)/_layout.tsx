import React from 'react';
import { Href, Redirect, Tabs } from 'expo-router';
import { AppTabBar } from '@/components/navigation/AppTabBar';
import { useAuth } from '@/features/auth/context/AuthContext';

export default function TabsLayout() {
  const { isAuthenticated, isLoading } = useAuth();

  // Signed out (Sign out, or a revoked or expired session): never show the tabs,
  // also when the browser's Back button returns to a tab URL.
  if (!isLoading && !isAuthenticated) {
    return <Redirect href={'/login' as Href} />;
  }

  return (
    <Tabs
      tabBar={(props) => <AppTabBar {...props} />}
      screenOptions={{
        headerShown: false,
      }}>
      <Tabs.Screen name="home" options={{ title: 'Home' }} />
      <Tabs.Screen name="groups" options={{ title: 'Groups' }} />
      <Tabs.Screen name="activity" options={{ title: 'Activity' }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile' }} />
      <Tabs.Screen name="expenses" options={{ href: null }} />
    </Tabs>
  );
}
