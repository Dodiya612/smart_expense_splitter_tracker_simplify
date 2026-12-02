import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AppCard } from '@/components/ui/AppCard';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useTheme } from '@/theme';

export interface AuthNoticeCardProps {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  tone: 'positive' | 'warning';
  title: string;
  message: string;
  actionLabel: string;
  onAction: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}

/** Result card for the signed-out password screens (US-04): icon and text, never colour alone. */
export function AuthNoticeCard({
  icon,
  tone,
  title,
  message,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
}: AuthNoticeCardProps) {
  const theme = useTheme();
  return (
    <AppCard>
      <View style={[styles.content, { gap: theme.spacing.md }]} accessibilityLiveRegion="polite">
        <Ionicons name={icon} size={32} color={theme.colors[tone].text} />
        <AppText variant="heading" accessibilityRole="header" style={styles.centered}>
          {title}
        </AppText>
        <AppText variant="body" color="textSecondary" style={styles.centered}>
          {message}
        </AppText>
        <Button label={actionLabel} fullWidth onPress={onAction} />
        {secondaryLabel && onSecondary ? (
          <Button label={secondaryLabel} variant="outline" fullWidth onPress={onSecondary} />
        ) : null}
      </View>
    </AppCard>
  );
}

const styles = StyleSheet.create({
  content: { alignItems: 'center' },
  centered: { textAlign: 'center' },
});
