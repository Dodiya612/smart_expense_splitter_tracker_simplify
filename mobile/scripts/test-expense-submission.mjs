import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createSubmissionKeyTracker,
  runSubmission,
  SAVE_FAILED_MESSAGE,
  submissionSignature,
} from '../src/features/expenses/utils/submission.ts';
import { createNewExpenseSaver, REPEAT_ALREADY_SET_UP } from '../src/features/expenses/utils/saveNewExpense.ts';
import { createExpense, CREATE_TIMEOUT_MS } from '../src/features/expenses/services/expenseApi.ts';
import { CATEGORIES } from '../src/features/expenses/types.ts';
import { SERVER_CATEGORY_IDS } from '../src/features/expenses/utils/categoryIds.ts';
import { GROUP_EXPENSE_CATEGORIES } from '../src/features/groups/utils/groupCategories.ts';
import { DEFAULT_BUDGET_CATEGORIES } from '../src/features/budgets/utils/categories.ts';
import { API_TIMEOUT_MS } from '../src/constants/apiConfig.ts';
import { fastApiClient } from '../src/services/api/fastApiClient.ts';
import { ApiError } from '../src/services/api/types.ts';

// US-34 / T-38: a failed save keeps the form, Retry reuses the same
// Idempotency-Key, and only a new submission gets a new key.

function keyFactory() {
  let n = 0;
  return () => `key-${++n}`;
}

const FORM = Object.freeze({
  amountRaw: '250.00',
  categoryId: 'food',
  date: '2026-11-19',
  paymentMode: 'upi',
  notes: 'Lunch with team',
  isRecurring: false,
});

function droppedConnection() {
  return new ApiError(
    'NETWORK_ERROR',
    'Unable to connect to the server. Please check your internet connection and try again.',
    true
  );
}

test('T-38 / US-34: expense form save errors and idempotent retries', async (t) => {
  await t.test('retry of the same submission reuses the same key', async () => {
    const tracker = createSubmissionKeyTracker(keyFactory());
    const sentKeys = [];
    let attempt = 0;
    const save = async (_values, key) => {
      sentKeys.push(key);
      attempt += 1;
      if (attempt === 1) throw droppedConnection();
      return { id: 'saved-1' };
    };

    const first = await runSubmission(FORM, tracker, save);
    assert.strictEqual(first.ok, false);
    const retry = await runSubmission(FORM, tracker, save);
    assert.strictEqual(retry.ok, true);
    assert.deepStrictEqual(sentKeys, ['key-1', 'key-1']);
  });

  await t.test('changing a value after a failure is a new submission with a new key', async () => {
    const tracker = createSubmissionKeyTracker(keyFactory());
    const failing = async () => {
      throw droppedConnection();
    };
    const first = await runSubmission(FORM, tracker, failing);
    const edited = { ...FORM, amountRaw: '275.00' };
    const second = await runSubmission(edited, tracker, failing);
    assert.strictEqual(first.idempotencyKey, 'key-1');
    assert.strictEqual(second.idempotencyKey, 'key-2');
    // Going back to the first values is again a different submission.
    const third = await runSubmission(FORM, tracker, failing);
    assert.strictEqual(third.idempotencyKey, 'key-3');
  });

  await t.test('whitespace-only changes are still the same submission', async () => {
    const tracker = createSubmissionKeyTracker(keyFactory());
    const failing = async () => {
      throw droppedConnection();
    };
    const a = await runSubmission(FORM, tracker, failing);
    const b = await runSubmission({ ...FORM, notes: '  Lunch with team  ' }, tracker, failing);
    assert.strictEqual(a.idempotencyKey, b.idempotencyKey);
    assert.strictEqual(
      submissionSignature(FORM),
      submissionSignature({ ...FORM, amountRaw: ' 250.00 ' })
    );
  });

  await t.test('after a successful save the next submission gets a new key', async () => {
    const tracker = createSubmissionKeyTracker(keyFactory());
    const ok = async () => ({ id: 'x' });
    const first = await runSubmission(FORM, tracker, ok);
    tracker.reset(); // what useExpenseForm does after a successful add
    const second = await runSubmission(FORM, tracker, ok);
    assert.strictEqual(first.idempotencyKey, 'key-1');
    assert.strictEqual(second.idempotencyKey, 'key-2');
  });

  await t.test('a failed save keeps every value and returns a retryable error', async () => {
    const tracker = createSubmissionKeyTracker(keyFactory());
    const values = { ...FORM };
    const snapshot = JSON.stringify(values);
    const outcome = await runSubmission(values, tracker, async () => {
      throw droppedConnection();
    });
    assert.strictEqual(outcome.ok, false);
    assert.strictEqual(JSON.stringify(values), snapshot);
    assert.strictEqual(outcome.error.code, 'NETWORK_ERROR');
    assert.strictEqual(outcome.error.isRetryable, true);
    assert.ok(outcome.error.message.length > 0);
  });

  await t.test('a server error envelope is passed through unchanged', async () => {
    const tracker = createSubmissionKeyTracker(keyFactory());
    const serverError = new ApiError(
      'INTERNAL_SERVER_ERROR',
      'An unexpected server error occurred. Please try again later.',
      true
    );
    const outcome = await runSubmission(FORM, tracker, async () => {
      throw serverError;
    });
    assert.strictEqual(outcome.ok, false);
    assert.strictEqual(outcome.error, serverError);
  });

  await t.test('an unexpected error becomes a retryable "form kept" error', async () => {
    const tracker = createSubmissionKeyTracker(keyFactory());
    const outcome = await runSubmission(FORM, tracker, async () => {
      throw new TypeError('boom');
    });
    assert.strictEqual(outcome.ok, false);
    assert.ok(outcome.error instanceof ApiError);
    assert.strictEqual(outcome.error.code, 'UNKNOWN_ERROR');
    assert.strictEqual(outcome.error.isRetryable, true);
    assert.strictEqual(outcome.error.message, SAVE_FAILED_MESSAGE);
  });

  await t.test('a version conflict is not retryable and keeps its code', async () => {
    const tracker = createSubmissionKeyTracker(keyFactory());
    const outcome = await runSubmission(FORM, tracker, async () => {
      throw new ApiError('VERSION_CONFLICT', 'This expense changed', false);
    });
    assert.strictEqual(outcome.ok, false);
    assert.strictEqual(outcome.error.code, 'VERSION_CONFLICT');
    assert.strictEqual(outcome.error.isRetryable, false);
  });
});

// ── An expense whose repeat failed is never added twice (T-45 / US-14) ─────────

const REPEATING = Object.freeze({ ...FORM, isRecurring: true, frequency: 'monthly' });

/** A fake server that stores expenses and repeats; `repeatFails` errors are thrown in turn. */
function fakeServer(repeatFails = []) {
  const calls = [];
  const expenses = [];
  const saver = createNewExpenseSaver({
    create: async (values, key) => {
      calls.push(`create ${key}`);
      const expense = { id: `e${expenses.length + 1}`, version: 1, amountRaw: values.amountRaw };
      expenses.push(expense);
      return expense;
    },
    update: async (saved, values) => {
      calls.push(`update ${saved.id} v${saved.version}`);
      const expense = { ...saved, version: saved.version + 1, amountRaw: values.amountRaw };
      expenses[expenses.findIndex((e) => e.id === saved.id)] = expense;
      return expense;
    },
    createRepeat: async (values, key) => {
      calls.push(`repeat ${key} ${values.amountRaw}`);
      const err = repeatFails.shift();
      if (err) throw err;
    },
    repeatError: () => new ApiError('RECURRING_SETUP_FAILED', 'no repeat', true),
  });
  return { saver, calls, expenses };
}

test('editing the form after the repeat failed changes the saved expense, never adds a second', async () => {
  const { saver, calls, expenses } = fakeServer([droppedConnection(), droppedConnection()]);
  const tracker = createSubmissionKeyTracker(keyFactory());

  const first = await runSubmission(REPEATING, tracker, saver.save);
  assert.strictEqual(first.error.code, 'RECURRING_SETUP_FAILED');
  const edited = { ...REPEATING, amountRaw: '275.00' };
  assert.strictEqual((await runSubmission(edited, tracker, saver.save)).ok, false);
  const again = { ...REPEATING, amountRaw: '300.00' };
  const last = await runSubmission(again, tracker, saver.save);

  assert.strictEqual(last.ok, true);
  assert.strictEqual(last.saved.isRecurring, true);
  assert.deepStrictEqual(expenses.map((e) => e.amountRaw), ['300.00']);
  assert.deepStrictEqual(calls, [
    'create key-1', 'repeat key-1 250.00',
    'update e1 v1', 'repeat key-1 275.00',
    'update e1 v2', 'repeat key-1 300.00',
  ]);
});

test('Try again with the same values only sets up the repeat', async () => {
  const { saver, calls } = fakeServer([droppedConnection()]);
  const tracker = createSubmissionKeyTracker(keyFactory());
  await runSubmission(REPEATING, tracker, saver.save);
  assert.strictEqual((await runSubmission(REPEATING, tracker, saver.save)).ok, true);
  assert.deepStrictEqual(calls, ['create key-1', 'repeat key-1 250.00', 'repeat key-1 250.00']);
});

test('changing only the repeat, or turning it off, leaves the saved expense alone', async () => {
  const { saver, calls } = fakeServer([droppedConnection(), droppedConnection()]);
  const tracker = createSubmissionKeyTracker(keyFactory());
  await runSubmission(REPEATING, tracker, saver.save);
  await runSubmission({ ...REPEATING, frequency: 'weekly' }, tracker, saver.save);
  const off = await runSubmission({ ...REPEATING, isRecurring: false }, tracker, saver.save);
  assert.strictEqual(off.ok, true);
  assert.strictEqual(off.saved.id, 'e1');
  assert.deepStrictEqual(calls, ['create key-1', 'repeat key-1 250.00', 'repeat key-1 250.00']);
});

test('a repeat that did reach the server is not set up a second time', async () => {
  const conflict = new ApiError('IDEMPOTENCY_CONFLICT', 'key used', false);
  const { saver } = fakeServer([droppedConnection(), conflict]);
  const tracker = createSubmissionKeyTracker(keyFactory());
  await runSubmission(REPEATING, tracker, saver.save);
  const outcome = await runSubmission({ ...REPEATING, frequency: 'weekly' }, tracker, saver.save);
  assert.strictEqual(outcome.error.message, REPEAT_ALREADY_SET_UP);
  assert.strictEqual(outcome.error.isRetryable, false);
});

test('a failed create is not remembered, and after a full save the next one is new', async () => {
  let fail = true;
  const keys = [];
  const saver = createNewExpenseSaver({
    create: async (_values, key) => {
      keys.push(key);
      if (fail) throw droppedConnection();
      return { id: key, version: 1 };
    },
    update: async () => assert.fail('nothing is saved yet'),
    createRepeat: async () => assert.fail('no repeat asked for'),
    repeatError: () => assert.fail('no repeat asked for'),
  });
  await assert.rejects(saver.save(FORM, 'a'), { code: 'NETWORK_ERROR' });
  fail = false;
  assert.strictEqual((await saver.save({ ...FORM, amountRaw: '9.00' }, 'b')).id, 'b');
  saver.reset();
  assert.strictEqual((await saver.save(FORM, 'c')).id, 'c');
  assert.deepStrictEqual(keys, ['a', 'b', 'c']);
});

// ── Smaller save fixes ────────────────────────────────────────────────────────

test('saving an expense gets more time than the normal limit', async () => {
  assert.ok(CREATE_TIMEOUT_MS > API_TIMEOUT_MS);
  const original = fastApiClient.post;
  let sent;
  fastApiClient.post = async (...args) => {
    sent = args;
    throw droppedConnection();
  };
  try {
    await assert.rejects(
      createExpense({ ...FORM, amountPaise: 25000, idempotencyKey: 'k', receiptId: 'r1' }),
      { code: 'NETWORK_ERROR' }
    );
  } finally {
    fastApiClient.post = original;
  }
  assert.strictEqual(sent[0], '/api/v1/expenses');
  assert.strictEqual(sent[3], CREATE_TIMEOUT_MS);
});

test('the expense form, groups and budgets use the same category names', () => {
  const groups = new Map(GROUP_EXPENSE_CATEGORIES.map((c) => [c.id, c.label]));
  const budgets = new Map(DEFAULT_BUDGET_CATEGORIES.map((c) => [c.id, c.name]));
  assert.strictEqual(CATEGORIES.length, groups.size);
  for (const { id, label } of CATEGORIES) {
    assert.strictEqual(label, groups.get(SERVER_CATEGORY_IDS[id]), id);
    assert.strictEqual(label, budgets.get(SERVER_CATEGORY_IDS[id]), id);
  }
});

test('the saved expense stays out of the web address, and the undo bar clears the tab bar', () => {
  const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
  assert.doesNotMatch(read('../src/app/add-expense.tsx'), /savedExpense/);
  assert.match(read('../src/features/expenses/screens/ExpenseHistoryScreen.tsx'), /<UndoToast[^>]*\baboveTabBar\b/);
});
