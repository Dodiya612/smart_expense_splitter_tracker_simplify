/**
 * One message in the assistant chat (T-58 / US-24).
 *
 * - Question: right-aligned, primary colour; "Not sent" when it failed.
 * - Answer: the text, the period it covers, the figures and up to five rows,
 *   all from the server. A screen reader reads the whole answer as one item.
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { useTheme } from '@/theme';
import { formatPaise } from '@/utils/money';
import type { ChatMessage } from '../types';
import { answerAnnouncement, periodText } from '../utils/assistant';

export interface ChatBubbleProps {
  message: ChatMessage;
}

export function ChatBubble({ message }: ChatBubbleProps) {
  const theme = useTheme();

  if (message.role === 'user') {
    const failed = message.status === 'failed';
    return (
      <View
        style={[styles.userRow, { gap: theme.spacing.xs }]}
        accessible
        accessibilityLabel={`You asked: ${message.text}${failed ? '. Not sent.' : ''}`}>
        <View
          style={[
            styles.bubble,
            {
              backgroundColor: theme.colors.primary,
              borderRadius: theme.radii.lg,
              paddingHorizontal: theme.spacing.md,
              paddingVertical: theme.spacing.sm,
            },
          ]}>
          <AppText variant="body" color="textOnPrimary">
            {message.text}
          </AppText>
        </View>
        {failed ? (
          <AppText variant="caption" color="negative">
            [!] Not sent
          </AppText>
        ) : null}
      </View>
    );
  }

  const { reply } = message;
  const period = periodText(reply.period);

  return (
    <View
      accessible
      accessibilityLabel={`Assistant: ${answerAnnouncement(reply, formatPaise)}`}
      style={[
        styles.bubble,
        styles.answer,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          borderRadius: theme.radii.lg,
          padding: theme.spacing.md,
          gap: theme.spacing.sm,
          ...theme.shadows.card,
        },
      ]}>
      <View style={[styles.row, { gap: theme.spacing.xs }]}>
        <Ionicons name="sparkles-outline" size={16} color={theme.colors.info.text} />
        <AppText variant="caption" color="textSecondary">
          Coinscious assistant
        </AppText>
      </View>

      <AppText variant="body">{reply.answer}</AppText>

      {period ? (
        <View style={[styles.row, { gap: theme.spacing.xs }]}>
          <Ionicons name="calendar-outline" size={14} color={theme.colors.textSecondary} />
          <AppText variant="caption" color="textSecondary">
            {period}
          </AppText>
        </View>
      ) : null}

      {reply.figures.length > 0 ? (
        <View style={[styles.figures, { gap: theme.spacing.sm }]}>
          {reply.figures.map((f) => (
            <View
              key={f.label}
              style={[
                styles.figure,
                {
                  backgroundColor: theme.colors.surfaceMuted,
                  borderRadius: theme.radii.md,
                  paddingHorizontal: theme.spacing.sm,
                  paddingVertical: theme.spacing.xs,
                },
              ]}>
              <AppText variant="caption" color="textSecondary">
                {f.label}
              </AppText>
              <AppText variant={f.kind === 'money' ? 'money' : 'bodyStrong'}>
                {f.kind === 'money' ? formatPaise(f.paise) : String(f.value)}
              </AppText>
            </View>
          ))}
        </View>
      ) : null}

      {reply.rows.length > 0 ? (
        <View>
          {reply.rows.map((r, i) => (
            <View
              key={`${i}-${r.label}`}
              style={[
                styles.listRow,
                { gap: theme.spacing.sm, paddingVertical: theme.spacing.xs, borderTopColor: theme.colors.border },
              ]}>
              <View style={styles.flex}>
                <AppText variant="small">{r.label}</AppText>
                {r.detail ? (
                  <AppText variant="caption" color="textSecondary">
                    {r.detail}
                  </AppText>
                ) : null}
              </View>
              <AppText variant="small">{formatPaise(r.paise)}</AppText>
            </View>
          ))}
        </View>
      ) : null}

      {!reply.grounded ? (
        <AppText variant="caption" color="textSecondary">
          Shown as a plain summary of your figures.
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  userRow: {
    alignItems: 'flex-end',
  },
  bubble: {
    maxWidth: '88%',
  },
  answer: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    maxWidth: '100%',
    width: '100%',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  figures: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  figure: {
    minWidth: 120,
    flexGrow: 1,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  flex: {
    flex: 1,
  },
});
