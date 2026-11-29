import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Href, router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';

export interface ScreenHeaderProps {
  title: string;
  subtitle?: string;
  /**
   * Where Back goes when there is no history to return to (a page opened
   * directly by URL or after a browser refresh). Defaults to the Home tab.
   */
  fallbackHref?: Href;
  /** Optional element at the end of the row, e.g. a primary action. */
  trailing?: React.ReactNode;
}

/**
 * Back button plus title for every screen outside the tab bar, so no page is a
 * dead end. Back returns to the previous screen, or to `fallbackHref`.
 */
export function ScreenHeader({
  title,
  subtitle,
  fallbackHref = '/(tabs)/home' as Href,
  trailing,
}: ScreenHeaderProps) {
  const theme = useTheme();

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(fallbackHref);
  };

  return (
    <View style={[styles.row, { gap: theme.spacing.sm, paddingVertical: theme.spacing.sm }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Go back"
        onPress={goBack}
        hitSlop={theme.spacing.xs}
        style={({ pressed }) => [
          styles.back,
          { minWidth: theme.minTouchTarget, minHeight: theme.minTouchTarget },
          pressed && styles.pressed,
        ]}>
        <Ionicons name="chevron-back" size={24} color={theme.colors.textPrimary} />
      </Pressable>
      <View style={styles.text}>
        <AppText variant="heading" numberOfLines={1} accessibilityRole="header">
          {title}
        </AppText>
        {subtitle ? (
          <AppText variant="caption" color="textSecondary" numberOfLines={1}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  back: { alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1 },
  pressed: { opacity: 0.6 },
});
