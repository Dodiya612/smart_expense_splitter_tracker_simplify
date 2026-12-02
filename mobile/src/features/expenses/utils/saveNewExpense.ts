/**
 * Saving a new expense that may also repeat (T-45 / US-14, US-34). No React here, so it
 * is unit tested (scripts/test-expense-submission.mjs).
 *
 * The expense and its repeat are two requests. If the expense saves but the repeat fails,
 * the form stays open. From then on the saved expense is remembered: later attempts change
 * that expense if the user edited the form, and only create the repeat. They never create
 * a second expense.
 */

import { ApiError } from '@/services/api/types';
import type { Expense, ExpenseFormValues } from '../types';
import { submissionSignature } from './submission';

export const REPEAT_ALREADY_SET_UP =
  'Your expense was saved, and its repeat was already set up with the earlier details. Check it under Expenses → Recurring.';

export interface NewExpenseSteps {
  create: (values: ExpenseFormValues, idempotencyKey: string) => Promise<Expense>;
  /** Change the expense that is already saved to these values. */
  update: (saved: Expense, values: ExpenseFormValues, idempotencyKey: string) => Promise<Expense>;
  createRepeat: (values: ExpenseFormValues, expenseKey: string) => Promise<unknown>;
  /** The error to show when the expense is saved but its repeat is not. */
  repeatError: (err: unknown) => ApiError;
}

export interface NewExpenseSaver {
  save: (values: ExpenseFormValues, idempotencyKey: string) => Promise<Expense>;
  /** Call after everything is saved, so the next submission is a new expense. */
  reset: () => void;
}

/** The expense's own values: changing only the repeat does not change the expense. */
function expenseSignature(values: ExpenseFormValues): string {
  return submissionSignature({ ...values, isRecurring: false });
}

export function createNewExpenseSaver(steps: NewExpenseSteps): NewExpenseSaver {
  let saved: { expense: Expense; key: string; signature: string } | null = null;

  return {
    async save(values, idempotencyKey) {
      const signature = expenseSignature(values);
      if (!saved) {
        saved = { expense: await steps.create(values, idempotencyKey), key: idempotencyKey, signature };
      } else if (saved.signature !== signature) {
        saved = { ...saved, expense: await steps.update(saved.expense, values, idempotencyKey), signature };
      }
      if (!values.isRecurring) return saved.expense;
      try {
        // Always the first key: if an earlier attempt did reach the server, a second repeat is refused.
        await steps.createRepeat(values, saved.key);
      } catch (err) {
        if (err instanceof ApiError && err.code === 'IDEMPOTENCY_CONFLICT') {
          throw new ApiError('RECURRING_ALREADY_SET_UP', REPEAT_ALREADY_SET_UP, false);
        }
        throw steps.repeatError(err);
      }
      return { ...saved.expense, isRecurring: true };
    },
    reset() {
      saved = null;
    },
  };
}
