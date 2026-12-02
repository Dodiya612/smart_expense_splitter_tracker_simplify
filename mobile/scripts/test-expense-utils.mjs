import test from 'node:test';
import assert from 'node:assert';
import { matchesHistoryFilters, shouldSkipFetch } from '../src/features/expenses/utils/historyFilters.ts';
import { createNewExpenseSaver, REPEAT_ALREADY_SET_UP } from '../src/features/expenses/utils/saveNewExpense.ts';
import { ApiError } from '../src/services/api/types.ts';

// History filters (US-13, US-15) and saving an expense that may repeat (US-14, US-34).
// test-expense-history.mjs and test-expense-submission.mjs cover the main paths.

// ── Filters ──────────────────────────────────────────────────────────────────

const LUNCH = Object.freeze({
  categoryId: 'food',
  notes: 'Team lunch',
  description: 'Paneer thali',
  merchant: 'Café Udupi',
});
const BARE = Object.freeze({ categoryId: 'food', notes: undefined, description: null, merchant: '' });

test('no filter, or a blank one, keeps every expense', () => {
  for (const filters of [{}, { categoryId: null }, { categoryId: '', query: '' }, { query: '  \t ' }]) {
    assert.strictEqual(matchesHistoryFilters(LUNCH, filters), true);
    assert.strictEqual(matchesHistoryFilters(BARE, filters), true);
  }
});

test('the search looks in notes, description and shop, in capitals or small letters', () => {
  for (const query of ['LUNCH', 'paneer', 'café u', '  thali  ']) {
    assert.strictEqual(matchesHistoryFilters(LUNCH, { query }), true, query);
  }
  for (const query of ['dinner', 'food', 'lunch paneer', '.*']) {
    assert.strictEqual(matchesHistoryFilters(LUNCH, { query }), false, query);
  }
});

test('an expense without any text never matches a search', () => {
  for (const query of ['a', 'null', 'undefined']) {
    assert.strictEqual(matchesHistoryFilters(BARE, { query }), false, query);
  }
});

test('category and search must both match', () => {
  assert.strictEqual(matchesHistoryFilters(LUNCH, { categoryId: 'food', query: 'lunch' }), true);
  assert.strictEqual(matchesHistoryFilters(LUNCH, { categoryId: 'food', query: 'taxi' }), false);
  assert.strictEqual(matchesHistoryFilters(LUNCH, { categoryId: 'travel', query: 'lunch' }), false);
});

test('which requests are dropped, for every combination', () => {
  const cases = [
    // kind, in flight, has more, dropped
    ['first', false, false, false],
    ['first', false, true, false],
    ['first', true, false, false],
    ['first', true, true, false],
    ['reload', false, false, false],
    ['reload', false, true, false],
    ['reload', true, false, true],
    ['reload', true, true, true],
    ['next-page', false, false, true],
    ['next-page', false, true, false],
    ['next-page', true, false, true],
    ['next-page', true, true, true],
  ];
  for (const [kind, inFlight, hasMore, dropped] of cases) {
    assert.strictEqual(shouldSkipFetch(kind, inFlight, hasMore), dropped, `${kind} ${inFlight} ${hasMore}`);
  }
});

// ── Saving ───────────────────────────────────────────────────────────────────

const FORM = Object.freeze({
  amountRaw: '0.01',
  categoryId: 'food',
  date: '2026-02-28',
  paymentMode: 'upi',
  notes: '',
  isRecurring: false,
});
const REPEATING = Object.freeze({ ...FORM, isRecurring: true, frequency: 'monthly' });

/** Records every step. `fail` maps a step name to the errors it throws, in turn. */
function recordingSaver(fail = {}) {
  const calls = [];
  const step = (name, result) => async (...args) => {
    calls.push([name, ...args]);
    const err = fail[name]?.shift();
    if (err) throw err;
    return result(...args);
  };
  const saver = createNewExpenseSaver({
    create: step('create', (values, key) => ({ id: key, version: 1, amountRaw: values.amountRaw })),
    update: step('update', (saved, values) => ({ ...saved, version: saved.version + 1, amountRaw: values.amountRaw })),
    createRepeat: step('repeat', () => undefined),
    repeatError: (err) => new ApiError('RECURRING_SETUP_FAILED', `repeat: ${err.message}`, true),
  });
  return { saver, calls, names: () => calls.map(([name]) => name) };
}

test('a one-time expense is created once, with its values and key, and no repeat', async () => {
  const { saver, calls } = recordingSaver();
  assert.deepStrictEqual(await saver.save(FORM, 'k1'), { id: 'k1', version: 1, amountRaw: '0.01' });
  assert.deepStrictEqual(calls, [['create', FORM, 'k1']]);
});

test('a repeating expense is returned as repeating', async () => {
  const { saver, calls } = recordingSaver();
  assert.deepStrictEqual(await saver.save(REPEATING, 'k1'), {
    id: 'k1', version: 1, amountRaw: '0.01', isRecurring: true,
  });
  assert.deepStrictEqual(calls, [['create', REPEATING, 'k1'], ['repeat', REPEATING, 'k1']]);
});

test('the reason the repeat failed is passed on to the form', async () => {
  const { saver } = recordingSaver({ repeat: [new TypeError('boom')] });
  await assert.rejects(saver.save(REPEATING, 'k1'), { code: 'RECURRING_SETUP_FAILED', message: 'repeat: boom' });
});

test('when changing the saved expense fails, the next try changes it again before the repeat', async () => {
  const { saver, calls, names } = recordingSaver({
    repeat: [new Error('dropped')],
    update: [new ApiError('NETWORK_ERROR', 'offline', true)],
  });
  const edited = { ...REPEATING, amountRaw: '99999999.99' };
  await assert.rejects(saver.save(REPEATING, 'k1'), { code: 'RECURRING_SETUP_FAILED' });
  await assert.rejects(saver.save(edited, 'k2'), { code: 'NETWORK_ERROR' });
  assert.deepStrictEqual(names(), ['create', 'repeat', 'update']); // no repeat for values that were not saved

  const saved = await saver.save(edited, 'k2');
  assert.deepStrictEqual(saved, { id: 'k1', version: 2, amountRaw: '99999999.99', isRecurring: true });
  assert.deepStrictEqual(names(), ['create', 'repeat', 'update', 'update', 'repeat']);
  assert.deepStrictEqual(calls[3].slice(1), [{ id: 'k1', version: 1, amountRaw: '0.01' }, edited, 'k2']);
  assert.strictEqual(calls[4][2], 'k1'); // the repeat always uses the first key
});

test('extra spaces are not an edit of the saved expense', async () => {
  const { saver, names } = recordingSaver({ repeat: [new Error('dropped')] });
  await assert.rejects(saver.save(REPEATING, 'k1'), { code: 'RECURRING_SETUP_FAILED' });
  await saver.save({ ...REPEATING, amountRaw: ' 0.01 ', notes: '  ' }, 'k1');
  assert.deepStrictEqual(names(), ['create', 'repeat', 'repeat']);
});

test('only a key conflict from the server means the repeat already exists', async () => {
  const conflict = recordingSaver({ repeat: [new ApiError('IDEMPOTENCY_CONFLICT', 'used', false)] });
  await assert.rejects(conflict.saver.save(REPEATING, 'k1'), {
    code: 'RECURRING_ALREADY_SET_UP', message: REPEAT_ALREADY_SET_UP, isRetryable: false,
  });
  const lookalike = Object.assign(new Error('used'), { code: 'IDEMPOTENCY_CONFLICT' });
  const other = recordingSaver({ repeat: [lookalike] });
  await assert.rejects(other.saver.save(REPEATING, 'k1'), { code: 'RECURRING_SETUP_FAILED' });
});

test('after a reset, the same values are a new expense', async () => {
  const { saver, calls } = recordingSaver({ repeat: [new Error('dropped')] });
  await assert.rejects(saver.save(REPEATING, 'k1'), { code: 'RECURRING_SETUP_FAILED' });
  saver.reset();
  assert.strictEqual((await saver.save(REPEATING, 'k2')).id, 'k2');
  assert.deepStrictEqual(calls.map(([name, , key]) => `${name} ${key}`), [
    'create k1', 'repeat k1', 'create k2', 'repeat k2',
  ]);
});
