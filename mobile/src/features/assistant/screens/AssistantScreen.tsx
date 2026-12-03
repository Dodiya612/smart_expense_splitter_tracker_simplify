/**
 * AI assistant chat (T-58 / US-24): ask about your spending in plain words.
 *
 * - Question box at the bottom; Send button or the keyboard's Send key.
 * - Each answer shows the period it covers, its money figures and its counts,
 *   all computed by the server (T-57); nothing is calculated here.
 * - Suggested questions before the first question and after any answer that
 *   includes them (fallback answers always do). Tapping one asks it.
 * - States: empty (intro + suggestions), sending (typing indicator), error
 *   with Try again, and answers. New answers are announced to screen readers.
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { Href, router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useTheme } from '@/theme';
import { formatPaise } from '@/utils/money';
import { ChatBubble } from '../components/ChatBubble';
import { SuggestedQuestions } from '../components/SuggestedQuestions';
import { useAssistantChat } from '../hooks/useAssistantChat';
import type { ChatMessage } from '../types';
import { QUESTION_MAX, STARTER_SUGGESTIONS, answerAnnouncement } from '../utils/assistant';

export function AssistantScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { messages, isSending, error, inputError, send, retry, clear, clearInputError } = useAssistantChat();
  const [draft, setDraft] = useState('');
  const listRef = useRef<FlatList<ChatMessage>>(null);
  const inputRef = useRef<TextInput>(null);
  const announced = useRef<string | null>(null);

  // Read each new answer aloud once (iOS has no live regions).
  const last = messages[messages.length - 1];
  useEffect(() => {
    if (last?.role === 'assistant' && announced.current !== last.id) {
      announced.current = last.id;
      AccessibilityInfo.announceForAccessibility(answerAnnouncement(last.reply, formatPaise));
    }
  }, [last]);

  const ask = (text: string) => {
    if (send(text)) setDraft('');
  };

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/home' as Href);
  };

  const latestSuggestions = last?.role === 'assistant' ? last.reply.suggestions : [];
  const canSend = draft.trim().length > 0 && !isSending;

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: theme.colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {/* ── Header ─────────────────────────────────────────────── */}
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + theme.spacing.sm,
            paddingHorizontal: theme.spacing.md,
            paddingBottom: theme.spacing.sm,
            gap: theme.spacing.sm,
            borderBottomColor: theme.colors.border,
            backgroundColor: theme.colors.background,
          },
        ]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={goBack}
          style={({ pressed }) => [
            styles.center,
            { minWidth: theme.minTouchTarget, minHeight: theme.minTouchTarget },
            pressed && styles.pressed,
          ]}>
          <Ionicons name="chevron-back" size={24} color={theme.colors.textPrimary} />
        </Pressable>
        <View style={styles.flex}>
          <AppText variant="heading" accessibilityRole="header">
            Ask about your spending
          </AppText>
          <AppText variant="caption" color="textSecondary">
            Answers use only your own expenses.
          </AppText>
        </View>
        {messages.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear chat"
            accessibilityHint="Removes all questions and answers from this screen"
            onPress={() => {
              clear();
              inputRef.current?.focus();
            }}
            style={({ pressed }) => [
              styles.center,
              { minWidth: theme.minTouchTarget, minHeight: theme.minTouchTarget },
              pressed && styles.pressed,
            ]}>
            <Ionicons name="trash-outline" size={22} color={theme.colors.textPrimary} />
          </Pressable>
        ) : null}
      </View>

      {/* ── Conversation ───────────────────────────────────────── */}
      <FlatList
        ref={listRef}
        style={styles.flex}
        data={messages}
        keyExtractor={(m) => m.id}
        renderItem={({ item }) => <ChatBubble message={item} />}
        contentContainerStyle={{
          padding: theme.spacing.lg,
          gap: theme.spacing.md,
          flexGrow: 1,
        }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
        ListEmptyComponent={
          <View style={{ gap: theme.spacing.lg }}>
            <View style={{ gap: theme.spacing.xs }}>
              <AppText variant="bodyStrong">Ask a question about your expenses</AppText>
              <AppText variant="small" color="textSecondary">
                For example your spending by category, your top merchants, your budgets, what you owe in
                groups or what recurring expenses are due. Weeks run Monday to Sunday.
              </AppText>
            </View>
            <SuggestedQuestions
              title="Try asking"
              questions={STARTER_SUGGESTIONS}
              onAsk={ask}
              disabled={isSending}
            />
          </View>
        }
        ListFooterComponent={
          <View style={{ gap: theme.spacing.md, marginTop: messages.length > 0 ? theme.spacing.md : 0 }}>
            {isSending ? (
              <View
                style={[styles.row, { gap: theme.spacing.sm }]}
                accessible
                accessibilityLabel="The assistant is answering"
                accessibilityLiveRegion="polite">
                <ActivityIndicator color={theme.colors.primary} />
                <AppText variant="small" color="textSecondary">
                  Working out your answer…
                </AppText>
              </View>
            ) : null}

            {error && !isSending ? (
              <View
                accessibilityRole="alert"
                accessibilityLiveRegion="assertive"
                style={[
                  styles.banner,
                  {
                    backgroundColor: theme.colors.negative.soft,
                    borderColor: theme.colors.negative.text,
                    borderRadius: theme.radii.md,
                    padding: theme.spacing.md,
                    gap: theme.spacing.sm,
                  },
                ]}>
                <AppText variant="small" color="negative">
                  {`[!] ${error}`}
                </AppText>
                <Button label="Try again" variant="outline" onPress={retry} />
              </View>
            ) : null}

            {!isSending && latestSuggestions.length > 0 ? (
              <SuggestedQuestions title="You could ask" questions={latestSuggestions} onAsk={ask} />
            ) : null}
          </View>
        }
      />

      {/* ── Question box ───────────────────────────────────────── */}
      <View
        style={[
          styles.composer,
          {
            borderTopColor: theme.colors.border,
            backgroundColor: theme.colors.background,
            paddingHorizontal: theme.spacing.md,
            paddingTop: theme.spacing.sm,
            paddingBottom: Math.max(insets.bottom, theme.spacing.sm),
            gap: theme.spacing.xs,
          },
        ]}>
        <View style={[styles.row, { gap: theme.spacing.sm }]}>
          <TextInput
            ref={inputRef}
            value={draft}
            onChangeText={(text) => {
              setDraft(text);
              if (inputError) clearInputError();
            }}
            placeholder="Ask about your spending"
            placeholderTextColor={theme.colors.textSecondary}
            maxLength={QUESTION_MAX}
            returnKeyType="send"
            enablesReturnKeyAutomatically
            submitBehavior="submit"
            onSubmitEditing={() => ask(draft)}
            accessibilityLabel="Your question"
            accessibilityHint="Type a question about your expenses, then press Send"
            style={[
              theme.typography.body,
              styles.input,
              {
                color: theme.colors.textPrimary,
                minHeight: theme.minTouchTarget,
                borderColor: inputError ? theme.colors.negative.text : theme.colors.borderStrong,
                borderRadius: theme.radii.md,
                paddingHorizontal: theme.spacing.md,
                backgroundColor: theme.colors.surface,
              },
            ]}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send question"
            accessibilityState={{ disabled: !canSend }}
            disabled={!canSend}
            onPress={() => ask(draft)}
            style={({ pressed }) => [
              styles.center,
              {
                width: theme.minTouchTarget,
                height: theme.minTouchTarget,
                borderRadius: theme.radii.pill,
                backgroundColor: canSend ? theme.colors.primary : theme.colors.surfaceMuted,
                opacity: pressed ? 0.7 : 1,
              },
            ]}>
            <Ionicons
              name="arrow-up"
              size={22}
              color={canSend ? theme.colors.textOnPrimary : theme.colors.textSecondary}
            />
          </Pressable>
        </View>
        {inputError ? (
          <AppText variant="caption" color="negative" accessibilityRole="alert" accessibilityLiveRegion="polite">
            {`[!] ${inputError}`}
          </AppText>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
  },
  flex: {
    flex: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.6,
  },
  banner: {
    width: '100%',
    borderWidth: 1,
  },
  composer: {
    borderTopWidth: 1,
  },
  input: {
    flex: 1,
    borderWidth: 1,
  },
});
