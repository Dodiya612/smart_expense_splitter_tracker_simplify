import React from 'react';
import { Href } from 'expo-router';
import { ScreenHeader } from '@/components/navigation/ScreenHeader';

export interface GroupScreenHeaderProps {
  title: string;
  subtitle?: string;
}

/** Back button plus title for the group stack screens (T-29); falls back to the Groups tab. */
export function GroupScreenHeader({ title, subtitle }: GroupScreenHeaderProps) {
  return <ScreenHeader title={title} subtitle={subtitle} fallbackHref={'/(tabs)/groups' as Href} />;
}
