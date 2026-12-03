/**
 * US-07 / US-09 / US-26 – Add / Edit expense form screen (T-19 + T-23b).
 *
 * Shared between add and edit modes.  Pass `expense` as a route param to open
 * in edit mode; omit it for the add flow.
 *
 * Fields (per product spec, "Add or edit expense" screen):
 *   • Amount (INR, converted to paise on submit)
 *   • Date (YYYY-MM-DD, today by default)
 *   • Category chip picker  ← SuggestionChip appears here (T-23b)
 *   • Payment mode chip picker
 *   • Notes / description (optional, 500 char max)  ← drives suggestion
 *   • Recurring toggle ("Repeat this expense") with daily / weekly / monthly /
 *     yearly choice, add mode only (T-45 / US-14)
 *   • "Scan a bill" (add mode). A scanned bill opens this form pre-filled, with
 *     the photo, warnings, line items and highlighted fields to check; the
 *     button reads "Confirm and save" (T-54 / US-16)
 *
 * Error states handled:
 *   • Field validation (inline)
 *   • Save failed: banner with Retry; form keeps all values (US-07)
 *   • Version conflict: "This expense changed – review" banner (US-09)
 *   • Cancel button always available
 */

import React, { useRef } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppInput } from '@/components/ui/AppInput';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useTheme } from '@/theme';
import { BillDraftPanel } from '@/features/bills/components/BillDraftPanel';
import type { BillDraft } from '@/features/bills/types';
import { fieldWarning } from '@/features/bills/utils/billDraft';
import type { Expense, PaymentMode, RepeatFrequency } from '../types';
import {
  CATEGORIES,
  PAYMENT_MODE_LABELS,
  PAYMENT_MODES,
} from '../types';
import { useExpenseForm } from '../hooks/useExpenseForm';
import { useCategorySuggestion } from '../hooks/useCategorySuggestion';
import { SuggestionChip } from '../components/SuggestionChip';
import { ChoiceChips } from '@/features/groups/components/ChoiceChips';
import {
  FREQUENCY_OPTIONS,
  firstRepeatDate,
  formatShortDate,
  kolkataToday,
} from '@/features/recurring/utils/recurring';

/** "Next one on 21 Dec 2026. You'll get a reminder the day before." */
function repeatHint(date: string, frequency: RepeatFrequency): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Pick a valid date to see when it repeats.';
  const next = firstRepeatDate(date, frequency, kolkataToday());
  return `Next one on ${formatShortDate(next)}. You'll get a reminder the day before. Manage it under Expenses → Recurring.`;
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface ExpenseFormScreenProps {
  /** Present when the screen is opened in edit mode. */
  existingExpense?: Expense;
  /** A scanned bill to review before saving (add mode, T-54). */
  billDraft?: BillDraft;
  onSuccess: (saved: Expense) => void;
  onCancel: () => void;
  /** Opens the bill scanner (add mode, T-54). */
  onScanBill?: () => void;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function ExpenseFormScreen({
  existingExpense,
  billDraft: draftProp,
  onSuccess,
  onCancel,
  onScanBill,
}: ExpenseFormScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const notesRef = useRef<TextInput>(null);

  const {
    values,
    fieldErrors,
    isLoading,
    submitError,
    hasConflict,
    isEditMode,
    billDraft,
    handleFieldChange,
    handleSubmit,
    handleRetry,
    handleCancel,
    clearConflict,
  } = useExpenseForm({ existingExpense, billDraft: draftProp, onSuccess, onCancel });

  // T-54: fields the bill reader was unsure about stay highlighted until confirmed.
  const amountCheck = fieldWarning(billDraft, 'amount');
  const dateCheck = fieldWarning(billDraft, 'date');
  const merchantCheck = fieldWarning(billDraft, 'merchant');

  // T-23b: debounced category suggestion driven by the Notes field (US-26).
  const {
    suggestion,
    isLoading: isSuggesting,
    accept: acceptSuggestion,
    override: overrideSuggestion,
    dismiss: dismissSuggestion,
  } = useCategorySuggestion({
    description: values.notes,
    currentCategoryId: values.categoryId,
  });

  /** Accept suggestion: fill categoryId and post feedback. */
  const handleAcceptSuggestion = () => {
    const categoryId = acceptSuggestion();
    if (categoryId) handleFieldChange('categoryId', categoryId);
  };

  /** User picked a category manually: drop the suggestion, even one still loading. */
  const handleCategorySelect = (categoryId: string) => {
    overrideSuggestion(categoryId);
    handleFieldChange('categoryId', categoryId);
  };

  const title = isEditMode ? 'Edit Expense' : billDraft ? 'Check your bill' : 'Add Expense';
  const submitLabel = isEditMode ? 'Save Changes' : billDraft ? 'Confirm and save' : 'Add Expense';

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: theme.colors.background },
      ]}
    >
      {/* ── Header ──────────────────────────────────────────────────── */}
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + theme.spacing.sm,
            paddingHorizontal: theme.spacing.lg,
            paddingBottom: theme.spacing.md,
            borderBottomColor: theme.colors.border,
            backgroundColor: theme.colors.background,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel"
          disabled={isLoading}
          onPress={handleCancel}
          style={({ pressed }) => [
            styles.cancelBtn,
            {
              minHeight: theme.minTouchTarget,
              minWidth: theme.minTouchTarget,
              borderRadius: theme.radii.pill,
              paddingHorizontal: theme.spacing.lg,
              backgroundColor: pressed ? theme.colors.actionSoftPressed : theme.colors.actionSoft,
            },
          ]}
        >
          <AppText variant="body" color="textPrimary">
            Cancel
          </AppText>
        </Pressable>

        <AppText variant="heading" color="textPrimary" style={styles.headerTitle}>
          {title}
        </AppText>

        {/* Right placeholder to keep title centred */}
        <View style={styles.headerRight} />
      </View>

      {/* ── Scrollable form body ─────────────────────────────────────── */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingHorizontal: theme.spacing.lg,
            paddingTop: theme.spacing.xl,
            paddingBottom: insets.bottom + theme.spacing.xxxl,
            gap: theme.spacing.lg,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      >
        {/* ── Version conflict banner (US-09) ─────────────────────── */}
        {hasConflict && (
          <ConflictBanner onDismiss={clearConflict} />
        )}

        {/* ── Submit error banner ──────────────────────────────────── */}
        {submitError && (
          <ErrorBanner
            message={submitError.message}
            isRetryable={submitError.isRetryable}
            onRetry={handleRetry}
          />
        )}

        {/* ── Scanned bill (T-54 / US-16) ─────────────────────────── */}
        {billDraft ? <BillDraftPanel draft={billDraft} /> : null}
        {!isEditMode && !billDraft && onScanBill ? (
          <Button
            label="Scan a bill"
            variant="secondary"
            fullWidth
            disabled={isLoading}
            onPress={onScanBill}
            accessibilityHint="Take or choose a photo of a bill to fill this form"
          />
        ) : null}

        {/* ── Amount ──────────────────────────────────────────────── */}
        <AppInput
          label="Amount (₹)"
          value={values.amountRaw}
          onChangeText={(text) => handleFieldChange('amountRaw', text)}
          placeholder="0.00"
          keyboardType="decimal-pad"
          returnKeyType="next"
          onSubmitEditing={() => notesRef.current?.focus()}
          error={fieldErrors.amountRaw}
          disabled={isLoading}
          accessibilityLabel="Amount in rupees"
          accessibilityHint="Enter the expense amount in rupees, for example 250 or 1234.50"
        />
        {amountCheck && !fieldErrors.amountRaw ? <CheckHint message={amountCheck} /> : null}

        {/* ── Date ────────────────────────────────────────────────── */}
        <AppInput
          label="Date"
          value={values.date}
          onChangeText={(text) => handleFieldChange('date', text)}
          placeholder="YYYY-MM-DD"
          keyboardType="numbers-and-punctuation"
          returnKeyType="next"
          maxLength={10}
          error={fieldErrors.date}
          disabled={isLoading}
          accessibilityLabel="Expense date"
          accessibilityHint="Enter the date in year-month-day format"
        />
        {dateCheck && !fieldErrors.date ? <CheckHint message={dateCheck} /> : null}

        {/* ── Category chips ───────────────────────────────────────── */}
        <View style={{ gap: theme.spacing.sm }}>
          <AppText variant="small" color={isLoading ? 'textSecondary' : 'textPrimary'}>
            Category
          </AppText>
          <View style={styles.chipRow}>
            {CATEGORIES.map((cat) => {
              const isSelected = values.categoryId === cat.id;
              return (
                <Pressable
                  key={cat.id}
                  accessibilityRole="radio"
                  accessibilityLabel={cat.label}
                  accessibilityState={{ selected: isSelected, disabled: isLoading }}
                  disabled={isLoading}
                  onPress={() => handleCategorySelect(cat.id)}
                  style={({ pressed }) => [
                    styles.chip,
                    {
                      borderRadius: theme.radii.pill,
                      paddingVertical: theme.spacing.xs,
                      paddingHorizontal: theme.spacing.md,
                      minHeight: theme.minTouchTarget,
                      backgroundColor: isSelected
                        ? theme.colors.primary
                        : theme.colors.surface,
                      borderWidth: 1,
                      borderColor: isSelected
                        ? theme.colors.primary
                        : theme.colors.border,
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    style={{
                      color: isSelected
                        ? theme.colors.textOnPrimary
                        : theme.colors.textPrimary,
                      fontFamily: isSelected
                        ? theme.fontFamily.semibold
                        : theme.fontFamily.regular,
                    }}
                  >
                    {cat.label}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
          {fieldErrors.categoryId ? (
            <AppText
              variant="caption"
              color="negative"
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
            >
              {`[!] ${fieldErrors.categoryId}`}
            </AppText>
          ) : null}
        </View>

        {/* ── Payment mode chips ───────────────────────────────────── */}
        <View style={{ gap: theme.spacing.sm }}>
          <AppText variant="small" color={isLoading ? 'textSecondary' : 'textPrimary'}>
            Payment Mode
          </AppText>
          <View style={styles.chipRow}>
            {PAYMENT_MODES.map((mode) => {
              const isSelected = values.paymentMode === mode;
              return (
                <Pressable
                  key={mode}
                  accessibilityRole="radio"
                  accessibilityLabel={PAYMENT_MODE_LABELS[mode]}
                  accessibilityState={{ selected: isSelected, disabled: isLoading }}
                  disabled={isLoading}
                  onPress={() =>
                    handleFieldChange('paymentMode', mode as PaymentMode)
                  }
                  style={({ pressed }) => [
                    styles.chip,
                    {
                      borderRadius: theme.radii.pill,
                      paddingVertical: theme.spacing.xs,
                      paddingHorizontal: theme.spacing.md,
                      minHeight: theme.minTouchTarget,
                      backgroundColor: isSelected
                        ? theme.colors.primary
                        : theme.colors.surface,
                      borderWidth: 1,
                      borderColor: isSelected
                        ? theme.colors.primary
                        : theme.colors.border,
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <AppText
                    variant="caption"
                    style={{
                      color: isSelected
                        ? theme.colors.textOnPrimary
                        : theme.colors.textPrimary,
                      fontFamily: isSelected
                        ? theme.fontFamily.semibold
                        : theme.fontFamily.regular,
                    }}
                  >
                    {PAYMENT_MODE_LABELS[mode]}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
          {fieldErrors.paymentMode ? (
            <AppText
              variant="caption"
              color="negative"
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
            >
              {`[!] ${fieldErrors.paymentMode}`}
            </AppText>
          ) : null}
        </View>

        {/* ── Notes ───────────────────────────────────────────────── */}
        <View style={{ gap: theme.spacing.sm }}>
          <AppInput
            ref={notesRef}
            label="Notes (optional)"
            value={values.notes}
            onChangeText={(text) => handleFieldChange('notes', text)}
            placeholder="What was this for?"
            returnKeyType="done"
            multiline
            numberOfLines={3}
            error={fieldErrors.notes}
            disabled={isLoading}
            inputStyle={styles.notesInput}
            accessibilityLabel="Expense notes"
            accessibilityHint="Optional description for this expense"
          />
          <AppText variant="caption" color="textSecondary" style={styles.charCount}>
            {values.notes.length}/500
          </AppText>
          {merchantCheck ? <CheckHint message={merchantCheck} /> : null}

          {/* T-23b: suggestion chip driven by the notes/description field */}
          <SuggestionChip
            suggestedCategoryId={suggestion?.categoryId ?? null}
            confidence={suggestion?.confidence}
            isLoading={isSuggesting}
            onAccept={handleAcceptSuggestion}
            onDismiss={dismissSuggestion}
            disabled={isLoading}
          />
        </View>

        {/* ── Recurring toggle (T-45 / US-14; add mode only) ──────────── */}
        {!isEditMode && (
          <View
            style={[
              styles.repeatBox,
              {
                backgroundColor: 'transparent',
                borderColor: theme.colors.border,
                borderRadius: theme.radii.md,
                padding: theme.spacing.md,
                gap: theme.spacing.md,
              },
            ]}
          >
            <View style={styles.toggleRow}>
              <View style={styles.toggleLabel}>
                <AppText variant="body" color="textPrimary">
                  Repeat this expense
                </AppText>
                <AppText variant="caption" color="textSecondary">
                  Added automatically on its next dates
                </AppText>
              </View>
              <Switch
                value={values.isRecurring}
                onValueChange={(val) => handleFieldChange('isRecurring', val)}
                disabled={isLoading}
                accessibilityLabel="Repeat this expense"
                accessibilityHint="Turn on to add this expense again daily, weekly, monthly or yearly"
                trackColor={{
                  false: theme.colors.border,
                  true: theme.colors.info.fill,
                }}
                thumbColor={
                  Platform.OS === 'android'
                    ? values.isRecurring
                      ? theme.colors.info.text
                      : theme.colors.textSecondary
                    : undefined
                }
              />
            </View>
            {values.isRecurring && (
              <>
                <ChoiceChips
                  label="How often"
                  options={FREQUENCY_OPTIONS}
                  selectedId={values.frequency}
                  onSelect={(id) => handleFieldChange('frequency', id as RepeatFrequency)}
                />
                <AppText variant="caption" color="info" accessibilityLiveRegion="polite">
                  {repeatHint(values.date, values.frequency)}
                </AppText>
              </>
            )}
          </View>
        )}

        {/* ── Submit button ────────────────────────────────────────── */}
        <Button
          label={submitLabel}
          variant="primary"
          fullWidth
          loading={isLoading}
          disabled={isLoading}
          onPress={handleSubmit}
          accessibilityLabel={
            isEditMode
              ? 'Save changes to this expense'
              : billDraft
                ? 'Confirm the details read from the bill and save this expense'
                : 'Add this expense to your records'
          }
        />
      </ScrollView>
    </View>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

/** "Please check" note under a field the bill reader was unsure about (T-54). */
function CheckHint({ message }: { message: string }) {
  const theme = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        backgroundColor: theme.colors.warning.soft,
        borderRadius: theme.radii.sm,
        paddingVertical: theme.spacing.xs,
        paddingHorizontal: theme.spacing.sm,
        marginTop: -theme.spacing.sm,
      }}>
      <AppText variant="caption" color="warning">
        {`[!] Please check: ${message}`}
      </AppText>
    </View>
  );
}

function ConflictBanner({ onDismiss }: { onDismiss: () => void }) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      style={[
        styles.banner,
        {
          backgroundColor: theme.colors.warning.soft,
          borderColor: theme.colors.warning.text,
          borderRadius: theme.radii.md,
          padding: theme.spacing.md,
          gap: theme.spacing.sm,
        },
      ]}
    >
      <AppText variant="small" color="warning">
        {'[!] This expense changed – review before saving.'}
      </AppText>
      <Button
        label="Dismiss"
        variant="outline"
        onPress={onDismiss}
        accessibilityLabel="Dismiss conflict warning"
      />
    </View>
  );
}

interface ErrorBannerProps {
  message: string;
  isRetryable?: boolean;
  onRetry?: () => void;
}

function ErrorBanner({ message, isRetryable, onRetry }: ErrorBannerProps) {
  const theme = useTheme();
  return (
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
      ]}
    >
      <AppText variant="small" color="negative">
        {`[!] ${message}`}
      </AppText>
      {isRetryable && onRetry && (
        <Button
          label="Try again"
          variant="outline"
          onPress={onRetry}
          accessibilityLabel="Retry saving this expense"
        />
      )}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
  },
  cancelBtn: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerRight: {
    // Mirror cancelBtn width so title stays centred
    width: 56,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  notesInput: {
    minHeight: 72,
    textAlignVertical: 'top',
    paddingTop: 10,
  },
  charCount: {
    alignSelf: 'flex-end',
  },
  repeatBox: {
    borderWidth: 1,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  toggleLabel: {
    flex: 1,
    gap: 2,
    marginRight: 12,
  },
  banner: {
    width: '100%',
    borderWidth: 1,
  },
  pressed: {
    opacity: 0.6,
  },
});
