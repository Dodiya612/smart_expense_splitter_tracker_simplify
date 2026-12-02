/**
 * US-07 / US-09 – Form state and submission logic for add/edit expense.
 *
 * Handles:
 *  - Controlled form state for all fields.
 *  - Shared validation (validateExpenseForm).
 *  - Idempotency key generation so retries never double-save.
 *  - Optimistic-locking conflict detection (US-09).
 *  - `onSuccess` callback receives the saved Expense so the list can update
 *    immediately (instant appearance requirement, US-07).
 *  - T-45 / US-14: with "Repeat this expense" on, the expense is saved and then a
 *    recurring rule is created from the next date. Neither is ever stored twice, also
 *    when the form is edited after the rule failed (utils/saveNewExpense.ts).
 *  - T-54 / US-16: a scanned bill (`billDraft`) fills the form. Nothing is saved
 *    until the user confirms; the save then links the bill (receiptId) and merchant.
 */

import { useCallback, useRef, useState } from 'react';
import { ApiError } from '@/services/api/types';
import type { BillDraft } from '@/features/bills/types';
import { draftToFormValues } from '@/features/bills/utils/billDraft';
import { createRecurringRule } from '@/features/recurring/services/recurringApi';
import {
  REPEAT_NOT_SET_UP,
  kolkataToday,
  ruleFromExpenseForm,
  ruleIdempotencyKey,
} from '@/features/recurring/utils/recurring';
import { createExpense, newIdempotencyKey, updateExpense } from '../services/expenseApi';
import type { Expense, ExpenseFormErrors, ExpenseFormValues, PaymentMode } from '../types';
import { createNewExpenseSaver } from '../utils/saveNewExpense';
import { createSubmissionKeyTracker, runSubmission } from '../utils/submission';
import { amountToPaise, validateExpenseForm } from '../utils/validation';

export interface UseExpenseFormOptions {
  /** When provided the form operates in edit mode (US-09). */
  existingExpense?: Expense;
  /** A scanned bill to review (add mode only, T-54). */
  billDraft?: BillDraft;
  onSuccess: (saved: Expense) => void;
  onCancel: () => void;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function expenseToFormValues(e: Expense): ExpenseFormValues {
  return {
    amountRaw: (e.amountPaise / 100).toFixed(2),
    categoryId: e.categoryId,
    date: e.date,
    paymentMode: e.paymentMode as PaymentMode,
    notes: e.notes,
    isRecurring: e.isRecurring,
    frequency: 'monthly',
  };
}

const EMPTY_FORM: ExpenseFormValues = {
  amountRaw: '',
  categoryId: '',
  date: todayIso(),
  paymentMode: 'upi',
  notes: '',
  isRecurring: false,
  frequency: 'monthly',
};

/** The values both a create and an update send. */
function expenseFields(submitted: ExpenseFormValues, idempotencyKey: string) {
  return {
    amountPaise: amountToPaise(submitted.amountRaw),
    categoryId: submitted.categoryId,
    date: submitted.date,
    paymentMode: submitted.paymentMode,
    notes: submitted.notes.trim(),
    isRecurring: submitted.isRecurring,
    idempotencyKey,
  };
}

/** A failed rule create after the expense saved: keep the form and offer Try again. */
function repeatSetupError(err: unknown): ApiError {
  const detail = err instanceof ApiError && err.code !== 'NETWORK_ERROR' ? ` (${err.message})` : '';
  return new ApiError('RECURRING_SETUP_FAILED', `${REPEAT_NOT_SET_UP}${detail}`, true);
}

export interface UseExpenseFormReturn {
  values: ExpenseFormValues;
  fieldErrors: ExpenseFormErrors;
  isLoading: boolean;
  /** Non-field error (network, conflict, etc.) */
  submitError: ApiError | null;
  /** True when the server returned VERSION_CONFLICT */
  hasConflict: boolean;
  isEditMode: boolean;
  /** The bill being reviewed, when the form was opened from a scan (T-54). */
  billDraft?: BillDraft;

  handleFieldChange: <K extends keyof ExpenseFormValues>(
    field: K,
    value: ExpenseFormValues[K]
  ) => void;
  handleSubmit: () => Promise<void>;
  handleRetry: () => Promise<void>;
  handleCancel: () => void;
  clearConflict: () => void;
}

export function useExpenseForm({
  existingExpense,
  billDraft: draftOption,
  onSuccess,
  onCancel,
}: UseExpenseFormOptions): UseExpenseFormReturn {
  const isEditMode = Boolean(existingExpense);
  const billDraft = isEditMode ? undefined : draftOption;

  const [values, setValues] = useState<ExpenseFormValues>(() => {
    if (existingExpense) return expenseToFormValues(existingExpense);
    if (billDraft) return draftToFormValues(billDraft, kolkataToday());
    return EMPTY_FORM;
  });
  const [fieldErrors, setFieldErrors] = useState<ExpenseFormErrors>({});
  const [isLoading, setIsLoading] = useState(false);
  const [submitError, setSubmitError] = useState<ApiError | null>(null);
  const [hasConflict, setHasConflict] = useState(false);

  // Same submission (retry) → same idempotency key; changed values → new key (US-07, US-34).
  const keyTrackerRef = useRef(createSubmissionKeyTracker(newIdempotencyKey));

  // Remembers a saved expense whose repeat failed, so it is never added twice.
  const [newExpenseSaver] = useState(() =>
    createNewExpenseSaver({
      create: (submitted, key) =>
        createExpense({
          ...expenseFields(submitted, key),
          ...(billDraft
            ? { receiptId: billDraft.receiptId, merchant: billDraft.merchant ?? undefined }
            : {}),
        }),
      update: (saved, submitted, key) =>
        updateExpense(saved.id, { ...expenseFields(submitted, key), version: saved.version }),
      createRepeat: (submitted, expenseKey) =>
        createRecurringRule(
          ruleFromExpenseForm(submitted, kolkataToday()),
          ruleIdempotencyKey(expenseKey)
        ),
      repeatError: repeatSetupError,
    })
  );

  const handleFieldChange = useCallback(
    <K extends keyof ExpenseFormValues>(field: K, value: ExpenseFormValues[K]) => {
      setValues((prev) => ({ ...prev, [field]: value }));
      // Clear the field error as soon as the user edits it.
      if (fieldErrors[field]) {
        setFieldErrors((prev) => ({ ...prev, [field]: undefined }));
      }
      // Clear non-field errors when the user makes any change.
      if (submitError) setSubmitError(null);
      if (hasConflict) setHasConflict(false);
    },
    [fieldErrors, submitError, hasConflict]
  );

  const doSubmit = useCallback(
    async (formValues: ExpenseFormValues): Promise<void> => {
      setIsLoading(true);
      setSubmitError(null);

      // Values are only read here: a failed save keeps the form exactly as typed.
      const outcome = await runSubmission(
        formValues,
        keyTrackerRef.current,
        async (submitted, idempotencyKey): Promise<Expense> => {
          if (isEditMode && existingExpense) {
            return updateExpense(existingExpense.id, {
              ...expenseFields(submitted, idempotencyKey),
              version: existingExpense.version,
            });
          }
          return newExpenseSaver.save(submitted, idempotencyKey);
        }
      );
      setIsLoading(false);

      if (outcome.ok) {
        // The next "add" is a new submission with a fresh key.
        if (!isEditMode) {
          keyTrackerRef.current.reset();
          newExpenseSaver.reset();
        }
        onSuccess(outcome.saved);
      } else if (outcome.error.code === 'VERSION_CONFLICT') {
        setHasConflict(true);
      } else {
        setSubmitError(outcome.error);
      }
    },
    [existingExpense, isEditMode, newExpenseSaver, onSuccess]
  );

  const handleSubmit = useCallback(async () => {
    const errors = validateExpenseForm(values);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    await doSubmit(values);
  }, [values, doSubmit]);

  // Retry uses the same idempotency key (US-07: retry never saves twice).
  const handleRetry = useCallback(async () => {
    await doSubmit(values);
  }, [values, doSubmit]);

  const handleCancel = useCallback(() => {
    onCancel();
  }, [onCancel]);

  const clearConflict = useCallback(() => {
    setHasConflict(false);
  }, []);

  return {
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
  };
}
